#!/usr/bin/env python3
"""Bind a reviewed invoice transcription to locally extracted PDF text."""
import argparse
import datetime
from decimal import Decimal
import hashlib
import json
import re
import subprocess
import unicodedata
from pathlib import Path


def normalized(value):
    return unicodedata.normalize("NFC", " ".join(str(value).split()).casefold())


def numeric_tokens(quote, rate=False):
    # Do not accept the suffix of a space-grouped number as a separate value.
    # Layout extraction can use ordinary, nonbreaking or narrow spaces.
    if re.search(r"\d\s+\d{3}(?!\d)", quote):
        return []
    precision = r"\d{1,12}" if rate else r"\d{1,2}"
    pattern = rf"(?<![\w.,+−-])([+−-]?\d+(?:[.,]{precision})?)(?![\w.,])"
    values = []
    for token in re.findall(pattern, quote):
        # A three-digit suffix after a nonzero short integer may be grouping.
        if rate and re.fullmatch(r"[+−-]?[1-9]\d{0,2}[.,]\d{3}", token):
            continue
        values.append(Decimal(token.replace("−", "-").replace(",", ".")))
    return values


def is_rate_field(key):
    return key == "electricity_selling_unit_rate" or bool(re.fullmatch(
        r"sheet_values:(?:unit cost|costo unitario)(?: f[123])?", key, re.IGNORECASE))


def is_quantity_field(key):
    return key == "electricity_consumption_quantity" or bool(re.fullmatch(
        r"sheet_values:(?:consumption quantity(?: f[123])?|consumption f[123] quantity|"
        r"quantity consumption f[123]|quantità consumi(?: f[123])?)", key, re.IGNORECASE))


def numeric_quote_spans(quote, text):
    """Yield the exact occurrences that passed the numeric boundary checks."""
    if not quote:
        return
    for match in re.finditer("(?=" + re.escape(quote) + ")", text):
        before, after = text[:match.start()], text[match.start() + len(quote):]
        # Some combining marks have no precomposed form and are not matched by
        # Python's word character class.
        if (before and unicodedata.category(before[-1]).startswith("M")) or (
            after and unicodedata.category(after[0]).startswith("M")
        ):
            continue
        if (quote[0].isalpha() or quote[0] == "_") and re.search(r"[\w+−-]$", before):
            continue
        if (quote[-1].isalpha() or quote[-1] == "_") and re.match(r"[\w+−-]", after):
            continue
        if re.match(r"[+−\-]?\d", quote) and (
            re.search(r"[\w.,+−-]$", before) or re.search(r"\d\s+$", before)
        ):
            continue
        if re.search(r"\d$", quote) and (
            re.match(r"[\w.,+−-]", after) or re.match(r"\s+\d{3}(?!\d)", after)
        ):
            continue
        yield match.start(), match.start() + len(quote)


def has_safe_numeric_quote(quote, text):
    return any(numeric_quote_spans(quote, text))


# Recognize field labels explicitly. Punctuation alone may be part of a code.
IDENTIFIER_LABEL = re.compile(
    r"(?:^|\s)(?:(?:invoice|document|contract) (?:number|no\.?)|"
    r"(?:customer|client|customer/client) code|user id|numero (?:fattura|documento|"
    r"contratto|cliente|cliente/utente)|(?:fattura|documento|contratto) n[.°]?|"
    r"n fattura|codice (?:contratto|cliente)|id utente)(?: +| *[:=] *)$|"
    r"(?:^|\s)(?:code|id|codice|invoice|contract|fattura|contratto) *[:=] *$", re.IGNORECASE)


def identifier_matches(value, quote, text):
    """Match one complete field, keeping layout columns and identifier case."""
    if not isinstance(value, str) or not value.strip():
        return False
    value = unicodedata.normalize("NFC", value.strip())
    quote = unicodedata.normalize("NFC", quote.strip())
    text = unicodedata.normalize("NFC", text)
    # A single space may belong to an identifier. Use field delimiters or
    # column breaks from pdftotext -layout to distinguish adjacent data.
    if re.search(r"\s{2,}|[\t\r\n]", value):
        return False
    offsets = [m.start() for m in re.finditer("(?=" + re.escape(value) + ")", quote)]
    if not offsets:
        return False
    for match in re.finditer("(?=" + re.escape(quote) + ")", text):
        for offset in offsets:
            start = match.start() + offset
            end = start + len(value)
            left = text[:start]
            right = text[end:]
            left_ok = (not left or IDENTIFIER_LABEL.search(left) or
                       re.search(r"^ *$|\s{2,}$|[\t\r\n]$", left))
            right_ok = not right or re.match(r"\s{2,}|[\t\r\n]| *[;,.](?:\s|$)| *$", right)
            if left_ok and right_ok:
                return True
    return False


def verify_component_occurrences(components, text):
    """Find a non-overlapping assignment, allowing an earlier choice to move."""
    if len(components) > 100:
        raise ValueError("Too many printed components")
    choices = []
    remaining = 10000
    for quote in sorted(set(components)):
        spans = []
        for span in numeric_quote_spans(quote, text):
            remaining -= 1
            if remaining < 0:
                raise ValueError("Too many candidate occurrences; quote more context")
            spans.append(span)
        if len(spans) < components.count(quote):
            raise ValueError("Missing or reused printed component occurrence")
        choices.extend([spans] * components.count(quote))
    choices.sort(key=len)
    reserved = []

    def assign(index):
        nonlocal remaining
        if index == len(choices):
            return True
        for start, end in choices[index]:
            remaining -= 1
            if remaining < 0:
                raise ValueError("Ambiguous component occurrences; quote more context")
            if all(end <= left or start >= right for left, right in reserved):
                reserved.append((start, end))
                if assign(index + 1):
                    return True
                reserved.pop()
        return False

    if not assign(0):
        raise ValueError("Missing or reused printed component occurrence")


def date_matches(value, quote):
    try:
        date = datetime.date.fromisoformat(value)
    except (ValueError, TypeError):
        return False
    return any(date.strftime(fmt) in quote for fmt in
               ("%Y-%m-%d", "%d/%m/%Y", "%d.%m.%Y", "%d-%m-%Y"))


def evidence_values(extraction):
    structural = {"address_type", "reference_year", "reference_month", "problems",
                  "problem_details", "sheet_values", "source_components"}
    for key, value in extraction.items():
        if key not in structural and value is not None and value != "":
            yield key, value
    for component in extraction.get("source_components") or []:
        if component.get("source_evidence") != "printed":
            raise ValueError("Only printed source components are supported in recovery")
        yield "source_components:" + component["id"], component["amount"]
    for entry in extraction.get("sheet_values") or []:
        yield "sheet_values:" + entry["header"], entry["value"]


def verify_draft(draft, text, pdf_bytes):
    if draft.get("reviewed") is not True:
        raise ValueError("Explicit owner review is required")
    extraction = draft["extraction"]
    if extraction.get("document_type") != "Invoice":
        raise ValueError("Only invoices are supported")
    evidence = draft["evidence"]
    normalized_text = normalized(text)
    seen = set()
    profile_fields = draft.get("profile_fields", {})
    if not isinstance(profile_fields, dict) or any(
        key != "vat" or value != "tax_inclusive" or extraction.get(key) != 0
        for key, value in profile_fields.items()
    ):
        raise ValueError("Unsupported profile-derived field")
    absences = draft.get("profile_absences", [])
    if not isinstance(absences, list) or len(absences) > 20:
        raise ValueError("Invalid reviewed profile absences")
    for item in absences:
        labels = item.get("labels") if isinstance(item, dict) else None
        if not isinstance(labels, list) or not labels or any(
            not isinstance(label, str) or not label.strip() or normalized(label) in normalized_text
            for label in labels
        ):
            raise ValueError("A declared absent field appears in the PDF or lacks labels")
    components = []
    for key, value in evidence_values(extraction):
        if key in seen:
            raise ValueError("Duplicate evidence key")
        seen.add(key)
        quote = evidence.get(key)
        if not isinstance(quote, str) or not quote.strip() or len(quote) > 2000:
            raise ValueError("Missing or invalid evidence: " + key)
        if normalized(quote) not in normalized_text:
            raise ValueError("Quote not found in PDF text: " + key)
        # These classifications require the owner's semantic review of the quote.
        if key.startswith("source_components:"):
            if isinstance(value, bool) or not isinstance(value, (int, float)) or (
                Decimal(str(value)) not in numeric_tokens(quote)
            ):
                raise ValueError("Invalid printed component amount: " + key)
            components.append(normalized(quote))
            continue
        if key == "vat" and key not in profile_fields and not re.search(
            r"\b(?:iva|vat|tax)\b", quote, re.IGNORECASE
        ):
            raise ValueError("Printed VAT requires a tax-labelled quote")
        if key in profile_fields:
            if not re.search(r"\b(?:iva\s+inclus[ao]|vat\s+included|tax\s+included|inclusive\s+of\s+(?:vat|tax))\b",
                             quote, re.IGNORECASE):
                raise ValueError("Tax-inclusive label required")
            continue
        if key in {"document_type", "supply_type", "billing_cycle_kind",
                   "frequency_source_evidence"}:
            continue
        if key in {"identifier", "contract_number", "customer_code"}:
            matches = identifier_matches(value, quote, text)
        elif key in {"issue_date", "period_start", "period_end"}:
            matches = date_matches(value, quote)
        elif isinstance(value, bool):
            matches = False
        elif isinstance(value, (int, float)):
            matches = has_safe_numeric_quote(normalized(quote), normalized_text) and any(
                token == Decimal(str(value)) for token in
                numeric_tokens(quote, rate=is_rate_field(key) or is_quantity_field(key)))
        else:
            matches = isinstance(value, str) and normalized(value) in normalized(quote)
            # Sheets can normalize numeric strings into numbers. Preserve text
            # identifiers verbatim while rejecting clipped numeric evidence.
            if matches and key.startswith("sheet_values:"):
                matches = (has_safe_numeric_quote(normalized(quote), normalized_text) and
                           has_safe_numeric_quote(normalized(value), normalized(quote)))
        if not matches:
            raise ValueError("Value does not match quoted evidence: " + key)
    verify_component_occurrences(components, normalized_text)
    if not seen or not normalized_text:
        raise ValueError("No verifiable PDF text")
    return {"version": 1, "method": "local-pdf-text-v1", "reviewed": True,
            "sha256": hashlib.sha256(pdf_bytes).hexdigest(),
            "extraction": extraction, "evidence": evidence, "profile_fields": profile_fields,
            "profile_absences": absences}


def extract_pdf_text(pdf_bytes):
    result = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", "-", "-"],
                            input=pdf_bytes, check=True, capture_output=True)
    return result.stdout.decode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--draft", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    pdf_bytes = args.pdf.read_bytes()
    text = extract_pdf_text(pdf_bytes)
    manifest = verify_draft(json.loads(args.draft.read_text()), text, pdf_bytes)
    # Never overwrite an existing artifact or create a broadly readable transcript.
    import os
    fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as output:
        json.dump(manifest, output, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


if __name__ == "__main__":
    main()
