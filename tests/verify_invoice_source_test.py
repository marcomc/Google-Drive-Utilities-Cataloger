import importlib.util
from decimal import Decimal
import pathlib
import unittest
from unittest.mock import patch, Mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("verify", ROOT / "scripts/verify_invoice_source.py")
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


class SourceVerificationTest(unittest.TestCase):
    def draft(self, supplier="Example"):
        extraction = {
            "document_type": "Invoice", "supplier": supplier, "supply_type": "Water",
            "issue_date": "2026-12-31", "vat": 0, "total": 21.00,
            "source_components": [
                {"id": "base", "amount": 30.00, "source_evidence": "printed"},
                {"id": "discount", "amount": -5, "source_evidence": "printed"},
                {"id": "first", "amount": -2.00, "source_evidence": "printed"},
                {"id": "second", "amount": -2.00, "source_evidence": "printed"}],
            "sheet_values": [], "problems": [], "problem_details": []}
        evidence = {"document_type": "Invoice", "supplier": supplier,
                    "supply_type": "Water", "issue_date": "31/12/2026",
                    "vat": "IVA inclusa", "total": "Total 21.00",
                    "source_components:base": "Base 30.00",
                    "source_components:discount": "Discount -5.00",
                    "source_components:first": "Device -2.00",
                    "source_components:second": "Device -2.00"}
        return {"reviewed": True, "extraction": extraction, "evidence": evidence,
                "profile_fields": {"vat": "tax_inclusive"}}

    def text(self, supplier="Example"):
        return (f"Invoice {supplier} Water 31/12/2026 IVA inclusa Total 21.00 "
                "Base 30.00 Discount -5.00 Device -2.00 Device -2.00")

    def test_signed_and_supplier_independent(self):
        for supplier in ("Example", "Another supplier"):
            result = verify.verify_draft(self.draft(supplier), self.text(supplier), b"pdf")
            self.assertEqual(len(result["sha256"]), 64)
            self.assertEqual(result["extraction"]["source_components"][1]["amount"], -5)

    def test_rejects_missing_reused_or_wrong_sign_evidence(self):
        for text in (self.text().replace("Device -2.00", "Device -2.00", 1)
                     .rsplit(" Device", 1)[0], self.text().replace("-5.00", "4.00")):
            with self.assertRaises(ValueError):
                verify.verify_draft(self.draft(), text, b"pdf")
        draft = self.draft()
        draft["reviewed"] = False
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, self.text(), b"pdf")
        draft = self.draft()
        draft["evidence"]["vat"] = "Water"
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, self.text(), b"pdf")

    def test_rejects_unlabelled_vat_and_present_default(self):
        draft = self.draft()
        draft["profile_fields"] = {}
        draft["evidence"]["vat"] = "Total 21.00"
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, self.text(), b"pdf")
        draft = self.draft()
        draft["profile_absences"] = [{"header": "Fee", "labels": ["Fee"]}]
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, self.text() + " Fee 0", b"pdf")

    def test_canonical_identifiers_require_complete_printed_values(self):
        for key in ("identifier", "contract_number", "customer_code"):
            for printed, value in (
                ("AB 123", "AB"), ("AB 123", "123"), ("AB 123", "ab 123"),
                ("INV-12345", "INV-123"), ("00123456", "123"), ("00123456", "123456"),
                ("00123-AB", "00123"), ("A/00123/B", "00123"), ("A.00123", "00123"),
                ("A / 00123", "00123"), ("A+00123", "00123"), ("A–00123", "00123"),
                ("A:00123", "00123"), ("A=00123", "00123"), ("A;00123", "00123"),
                ("00123;ABC", "00123"), ("A[00123]", "00123"), ("A(00123)", "00123"),
                ("A: 00123", "00123"), ("00123)ABC", "00123"),
                ("A_00123", "00123"), ("00123", 123), ("q\u0301", "q"), ("AB", " "),
            ):
                for quote in ("Code: " + printed, str(value)):
                    with self.subTest(key=key, printed=printed, value=value, quote=quote):
                        draft = self.draft()
                        draft["extraction"][key] = value
                        draft["evidence"][key] = quote
                        with self.assertRaises(ValueError):
                            verify.verify_draft(draft, self.text() + " Code: " + printed, b"pdf")

    def test_canonical_identifiers_preserve_text_and_normalize_unicode(self):
        for key in ("identifier", "contract_number", "customer_code"):
            for printed, value in (("INV/01-001.A", "INV/01-001.A"), ("00123", "00123"),
                                   ("caffe\u0300-001", "caffè-001"), ("AB 123", "AB 123")):
                draft = self.draft()
                draft["extraction"][key] = value
                draft["evidence"][key] = "Code: " + value
                result = verify.verify_draft(draft, self.text() + " Code: " + printed + ", next", b"pdf")
                self.assertEqual(result["extraction"][key], value)

    def test_component_reservation_uses_only_valid_occurrences(self):
        draft = self.draft()
        for item in draft["extraction"]["source_components"][-2:]:
            item["amount"] = 2
        draft["evidence"]["source_components:first"] = "2.00"
        draft["evidence"]["source_components:second"] = "Device 2.00"
        text = self.text().split(" Device")[0]
        for _ in range(2):
            for invalid in ("12.00", "-2.00", "2.001"):
                with self.assertRaises(ValueError):
                    verify.verify_draft(draft, text + " Other " + invalid + " Device 2.00", b"pdf")
            verify.verify_draft(draft, text + " Other 12.00 Device 2.00 Other 2.00", b"pdf")
            draft["extraction"]["source_components"].reverse()

    def test_identifier_uses_layout_boundaries(self):
        for text in ("Invoice number 00123", "Codice cliente 00123",
                     "Code:00123", "Fattura n.: 00123", "Contract number=00123",
                     "Code: 00123   Amount: 32", "Code: 00123\nNext", "00123", "Code: 00123."):
            self.assertTrue(verify.identifier_matches("00123", "00123", text), text)
        self.assertFalse(verify.identifier_matches("00123", "00123", "Code: 00123-AB"))

    def test_overlapping_component_choices_allow_a_distinct_assignment(self):
        for quotes in (["Device 2.00", "2.00 EUR"], ["2.00 EUR", "Device 2.00"]):
            verify.verify_component_occurrences(quotes, "Device 2.00 EUR Device 2.00")
            with self.assertRaises(ValueError):
                verify.verify_component_occurrences(quotes, "Device 2.00 EUR")
        # Identical repeated values must fit the invoice contract limit.
        verify.verify_component_occurrences(["Item 2.00"] * 100, "Item 2.00 " * 100)
        with self.assertRaises(ValueError):
            verify.verify_component_occurrences(["Item 2.00"] * 101, "Item 2.00 " * 101)

    def test_pdf_text_uses_exact_hashed_bytes(self):
        with patch.object(verify.subprocess, "run", return_value=Mock(stdout=b"source")) as run:
            self.assertEqual(verify.extract_pdf_text(b"immutable-pdf"), "source")
            self.assertEqual(run.call_args.args[0][-2:], ["-", "-"])
            self.assertEqual(run.call_args.kwargs["input"], b"immutable-pdf")

    def test_rejects_reused_overlapping_component_quotes(self):
        draft = self.draft()
        draft["evidence"]["source_components:first"] = "Device -2.00"
        draft["evidence"]["source_components:second"] = "-2.00"
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, self.text().rsplit(" Device", 1)[0], b"pdf")

    def test_unit_rates_preserve_precision_without_accepting_grouping(self):
        self.assertIn(Decimal("0.123456"), verify.numeric_tokens("Rate 0.123456 EUR/kWh", rate=True))
        self.assertIn(Decimal("0.123456"), verify.numeric_tokens("Rate 0,123456 EUR/kWh", rate=True))
        self.assertEqual(verify.numeric_tokens("Rate 1.234", rate=True), [])
        self.assertEqual(verify.numeric_tokens("Amount 0.123456"), [])
        draft = self.draft()
        draft["extraction"]["electricity_selling_unit_rate"] = 0.1234569
        draft["evidence"]["electricity_selling_unit_rate"] = "Rate 0.123456"
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, self.text() + " Rate 0.123456", b"pdf")
        self.assertTrue(verify.is_rate_field("sheet_values:Costo unitario F2"))
        self.assertFalse(verify.is_rate_field("sheet_values:Total"))

    def test_rejects_ambiguous_numbers_and_dates(self):
        self.assertFalse(verify.date_matches("2026-12-31", "01/12/2026"))
        self.assertNotIn(5.0, verify.numeric_tokens("Discount -5.00"))
        self.assertEqual(verify.numeric_tokens("1.234,56"), [])

    def test_quantity_precision_and_space_grouping(self):
        draft = self.draft()
        draft["extraction"]["electricity_consumption_quantity"] = 0.123
        draft["evidence"]["electricity_consumption_quantity"] = "Quantity 0.123 kWh"
        verify.verify_draft(draft, self.text() + " Quantity 0.123 kWh", b"pdf")
        for header in ("Consumption quantity F2", "Quantità consumi F1", "Consumption F3 quantity"):
            self.assertTrue(verify.is_quantity_field("sheet_values:" + header))
        self.assertFalse(verify.is_quantity_field("sheet_values:Total"))
        for separator in (" ", "\u00a0", "\u202f", "\t", "\n"):
            self.assertEqual(verify.numeric_tokens("Total 1" + separator + "234,56 EUR"), [])
            self.assertEqual(verify.numeric_tokens("Rate 1" + separator + "234.56", rate=True), [])
        draft = self.draft()
        draft["extraction"]["total"] = 234.56
        draft["evidence"]["total"] = "Total 1 234,56"
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, self.text() + " Total 1 234,56", b"pdf")

    def test_rejects_clipped_numeric_quotes(self):
        for printed in ("1 234,56", "1234,56", "-234,56", "234,567"):
            draft = self.draft()
            draft["extraction"]["total"] = 234.56
            draft["evidence"]["total"] = "234,56"
            with self.assertRaises(ValueError):
                verify.verify_draft(draft, self.text() + " Total " + printed, b"pdf")
        self.assertTrue(verify.has_safe_numeric_quote("234,56", "total 234,56 eur"))
        self.assertFalse(verify.has_safe_numeric_quote("1", "total 1 234,56"))

    def test_sheet_strings_cannot_clip_numeric_evidence(self):
        for value, quote, printed in (
            ("0.123", "Rate 0.123456 EUR/kWh", "Rate 0.123456 EUR/kWh"),
            ("0.123", "0.123", "Rate 0.123456 EUR/kWh"),
            ("234.56", "234.56", "Total 1 234.56 EUR"),
        ):
            draft = self.draft()
            draft["extraction"]["sheet_values"] = [{"header": "Unit cost", "value": value}]
            draft["evidence"]["sheet_values:Unit cost"] = quote
            with self.assertRaises(ValueError):
                verify.verify_draft(draft, self.text() + " " + printed, b"pdf")
        draft = self.draft()
        draft["extraction"]["sheet_values"] = [{"header": "Customer code", "value": "00123"}]
        draft["evidence"]["sheet_values:Customer code"] = "Customer code 00123"
        result = verify.verify_draft(draft, self.text() + " Customer code 00123", b"pdf")
        self.assertEqual(result["extraction"]["sheet_values"][0]["value"], "00123")
        for suffix in ("-AB", "+AB"):
            draft["evidence"]["sheet_values:Customer code"] = "Customer code 00123" + suffix
            with self.assertRaises(ValueError):
                verify.verify_draft(draft, self.text() + " Customer code 00123" + suffix, b"pdf")
            draft["extraction"]["sheet_values"][0]["value"] = "00123" + suffix
            verify.verify_draft(draft, self.text() + " Customer code 00123" + suffix, b"pdf")
            draft["extraction"]["sheet_values"][0]["value"] = "00123"
        self.assertFalse(verify.has_safe_numeric_quote("00123-ab", "customer code 00123-abcd"))
        self.assertFalse(verify.has_safe_numeric_quote("caffè", "codice caffè123"))
        self.assertTrue(verify.has_safe_numeric_quote("caffè123", "codice caffè123"))
        draft["extraction"]["sheet_values"] = [{"header": "Customer code", "value": "caffè123"}]
        draft["evidence"]["sheet_values:Customer code"] = "Customer code caffè123"
        text = self.text() + " Customer code caffe\u0300123"
        verify.verify_draft(draft, text, b"pdf")
        draft["extraction"]["sheet_values"][0]["value"] = "caff"
        draft["evidence"]["sheet_values:Customer code"] = "caff"
        with self.assertRaises(ValueError):
            verify.verify_draft(draft, text, b"pdf")
        self.assertFalse(verify.has_safe_numeric_quote("q", "q\u0301123"))


if __name__ == "__main__":
    unittest.main()
