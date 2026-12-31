# Operations and Troubleshooting Guide

This guide covers one deployed cataloger instance. Use the separate
[installation guide](INSTALLATION.md) for first-time provisioning.

## Contents

- [Architecture](#architecture)
- [Installation and first validation](#installation-and-first-validation)
- [Supply identity controls](#supply-identity-controls)
- [Reconfigure time zone](#reconfigure-time-zone)
- [Event transport identity](#event-transport-identity)
- [Release validation evidence](#release-validation-evidence)
- [Configuration reference](CONFIGURATION.md)
- [Cadence and cost](#cadence-and-cost)
- [Use cases](#use-cases)
- [Operations](#operations)
  - [Invoice review outcomes](#invoice-review-outcomes)
- [Observability](#observability)
- [Troubleshooting](#troubleshooting)
- [Secrets and cost controls](#secrets-and-cost-controls)

## Architecture

The event path receives a Drive file ID and processes only the matching PDF
when it is directly in the intake root.

```mermaid
flowchart LR
  accTitle: Cataloging event path
  accDescr: A Drive create, move, or content-change event reaches Pub/Sub. Apps Script polls every 15 minutes and processes only the named direct-root PDF.
  event["Workspace Events"] --> pubsub["Pub/Sub topic"]
  pubsub --> poll["Apps Script poll every 15 minutes"]
  poll --> messages{"Message received?"}
  messages -- "No" --> wait["Wait for next poll"]
  messages -- "Yes" --> file["Read named direct-root PDF"]
  file --> policy["Read Drive AGENTS.md"]
  policy --> gemini["Gemini extraction"]
  gemini --> result["Archive, Sheet, and email"]
```

The daily path is the independent safety net.

```mermaid
flowchart LR
  accTitle: Cataloging daily fallback path
  accDescr: The daily Apps Script trigger scans the configured intake root and follows the same processing path as an event-driven run.
  daily["Daily trigger"] --> scan["Scan intake root"]
  scan --> policy["Read Drive AGENTS.md"]
  policy --> gemini["Gemini extraction"]
  gemini --> result["Archive, Sheet, and email"]
```

## Supply identity controls

Invoice ownership is checked after extraction and before any Drive or Sheet
mutation:

```mermaid
flowchart LR
  invoice["Invoice"] --> extract["Extract holder and service address"]
  extract --> state{"Controls configured?"}
  state -- "yes" --> compare["Compare with target supply controls"]
  state -- "no; pristine literal controls" --> bootstrap["Corroborate and establish controls"]
  state -- "no; partial or formula-backed" --> review["BLOCKED NEEDS REVIEW; leave unchanged"]
  state -- "no; existing rows" --> review["BLOCKED NEEDS REVIEW; leave unchanged"]
  bootstrap --> import["Import and archive"]
  compare -- "holder and address match" --> import["Import and archive"]
  compare -- "holder match; address gate suspended" --> import["Import and archive"]
  compare -- "missing or mismatch" --> review["BLOCKED NEEDS REVIEW; leave unchanged"]
```

The comparison is independent of supplier, contract number, and customer code,
so changing provider does not require carrying identifiers between suppliers.
It normalizes case, punctuation, whitespace, line breaks, and common Italian
street abbreviations, then requires the account-holder name plus street, civic
number, and city. CAP and field order are not required. The raw printed holder
and address are stored on each imported row for auditability.

An owner may temporarily set `ENFORCE_SERVICE_ADDRESS_IDENTITY=false` to
suspend only the address comparison. The account-holder, monetary, duplicate,
and source-row verification gates remain active. First-invoice identity
bootstrap continues to require the complete corroborated address, so the
exception cannot establish a weak new supply identity.

New controls display localized placeholder text with an amber background and
prominent border. They turn green when configured. On a tab with no imported
rows, the first valid invoice may establish both controls after its structured
street, civic number, and city are corroborated against the printed address
evidence.

For existing installations, run `migrateCatalogerServiceIdentityFields` once
from the Apps Script editor after deployment. Fill the control values in each
supply tab's metadata row when the tab already contains invoices. Existing
history, partial values, and formula-backed blanks remain fail-closed and cause
`NEEDS REVIEW`; the importer does not infer a baseline retroactively.

The migration preserves charts already attached to source supply tabs. For
electricity, the existing managed dashboard refresh runs after all source tabs
are migrated; its header-alias lookup continues to find date, consumption, and
cost fields after the two identity columns are inserted.

## Installation and first validation

For a new instance:

```bash
make install-check
make install
```

Complete the printed browser handoff and
[resume the installer](INSTALLATION.md#quick-start). The installer configures
Script Properties, policy, spreadsheet, Pub/Sub, Drive events, and all five
triggers, then validates the resulting state.

Use the [controlled validation](INSTALLATION.md#controlled-validation) before
pausing any prior automation. Do not run `runDailyUtilitiesCataloging` or
`processDriveEventQueue` as a harmless test: either may process intake PDFs.

The event subscription requests Google's maximum available TTL by omitting the
TTL during creation and using the documented zero-TTL patch during renewal.
Keep the six-hour `renewDriveEventSubscription` trigger enabled; it checks live
state and renews within 12 hours of expiry. If the stored subscription is
confirmed missing or Google explicitly reports `SUBSCRIPTION_ACCESS_DENIED`,
renewal creates a replacement. Generic permission failures and ownership or
topology conflicts still stop for manual review. Events may cover descendants,
but the cataloger still processes only direct-root PDFs.

## Reconfigure time zone

Set `time_zone` in `config.local.json`, then run:

```bash
make install-reconfigure-time-zone
```

The command discovers the saved Desktop OAuth client under
`$HOME/.config/gduc/` automatically. Set `GDUC_OAUTH_CLIENT_JSON` only when
using a different client path.

This narrow operation updates the Apps Script and spreadsheet time zone plus
the persisted installer and runtime configuration. It preserves Gemini
credentials, triggers, event transport, and enabled processing state. Use
`GDUC_TIME_ZONE` only for a temporary command-level override. Full behavior and
rollback details are in the
[installation guide](INSTALLATION.md#reconfigure-time-zone).
Installations using `GDUC_STATE_DIR` must export the same path here.

## Event transport identity

The supported topic and pull subscription names include the current Apps
Script ID. Provisioning accepts either an entirely unconfigured pair or the
exact script-scoped pair. Provisioning, repair, and renewal reject partial,
generic, foreign, or mistyped names instead of overwriting or treating them as
a compatibility transport. Verify the only active cataloger resources are the
script-scoped pair:

```bash
SCRIPT_ID="$(jq -er '.scriptId' .clasp.json)"
PROJECT_ID="$(jq -er '.projectId' .clasp.json)"
gcloud pubsub topics describe \
  "drive-utilities-events-${SCRIPT_ID}" --project="${PROJECT_ID}"
gcloud pubsub subscriptions describe \
  "drive-utilities-events-pull-${SCRIPT_ID}" --project="${PROJECT_ID}"
```

Release `0.1.0` does not support or automatically migrate legacy, generic, or
mismatched names. An entirely absent pair can be provisioned with
`provisionDriveEventTransport`; a partial or mismatched pair fails closed. No
in-place migration procedure is provided in this release. Use a fresh
installation, or design and review a one-off migration before changing remote
resources. Do not change Script Properties alone.

## Release validation evidence

The `0.1.0` controlled validation on 2026-07-18 observed the complete event
path on the script-scoped transport: Workspace event receipt, one eligible PDF,
Gemini `STOP`, Sheet import, canonical Drive move, and `IMPORTED` completion.
The exact test row and PDF were then deleted and verified absent. The obsolete
generic Pub/Sub topic and pull subscription were removed, the script-scoped
pair remained `ACTIVE`, and final installation validation completed. No test
document identifiers, installation IDs, or extracted private values are kept
in this repository.

On 2026-07-31, the `0.3.1` supplier-profile, ownership, literal-value,
reference-month, and reconciliation policy changes were applied to the existing
Drive `AGENTS.md` and read back successfully. The update preserved the
installation-specific policy content and did not deploy source code or alter
processing triggers.

On 2026-08-01, the existing Drive `AGENTS.md` was updated and read back
successfully to require explicit absence evidence before the reviewed ILIAD
`Spese d'incasso` zero default can apply, retain a printed zero as a printed
value, and leave unreadable or ambiguous charges for review. The conflicting
reference-month wording was corrected to require literal `mm` text (`01`
through `12`). This operational policy update did not deploy source code or
alter processing triggers.

On 2026-08-09, the 2026-08-08 authorization for warning-only missing cadence
and secondary fields was withdrawn from both the source policy and the live
Drive `AGENTS.md` in the configured intake folder. The Drive API read-back
matched the uploaded policy exactly. No PDF, spreadsheet, trigger, or source
deployment was changed by this policy update.

## Cadence and cost

`Config.gs` sets `EVENT_POLL_MINUTES` to `15`. Change it only in source and
redeploy the Apps Script project; then run `installAutomationTriggers` to
refresh the managed trigger when its stored schedule differs. On the first
post-upgrade run, the cataloger records existing triggers as the schedule
baseline without recreating them.

| Choice | Effect |
| --- | --- |
| Keep 15 minutes | Lower trigger quota use; processing may wait up to 15 minutes. |
| Use a longer interval | Lower trigger and URL Fetch quota use; processing may wait up to the interval. |

The interval does not change how many Drive events are published or the
associated Pub/Sub message volume. Apps Script has no per-execution price, and
Pub/Sub bills throughput after its monthly free allowance. For low invoice
volume, extending the interval normally saves no material money. Keep the daily
fallback enabled at every interval.

## Use cases

| Situation | Action | Expected behavior |
| --- | --- | --- |
| First installation | Follow [controlled validation](INSTALLATION.md#controlled-validation). | No prior automation is disabled. |
| New PDF created, moved in, or changed | Wait for event path. | Usually processed within 15 minutes. |
| Event not received | Wait for daily trigger. | Daily scan catches direct intake PDFs. |
| PDF is unchanged after `NEEDS REVIEW` or `DUPLICATE` | No action. | It is not sent to Gemini again until the file changes or is manually processed. |
| Gemini Developer API Free Tier daily quota is exhausted | Wait for automatic Vertex fallback, the next daily fallback, or increase Gemini quota. | With automatic fallback enabled, the current PDF retries once on Vertex and the runtime returns to Free Tier after one hour. |
| Gemini Developer API prepayment credits are depleted | Replenish credits or leave automatic Vertex fallback enabled. | The current PDF switches to Vertex and later PDFs use Vertex for one hour; generic short-lived `429` limits do not switch. |
| Change suppliers or folders | Edit `config.local.json`, then replace `AUTOMATION_CONFIG_JSON`. | New rules apply on the next run. |
| Change per-document instructions | Edit Drive `AGENTS.md`. | The next eligible PDF run reads it. |
| Pause safely | Run `removeAutomationTriggers`. | No triggers run; existing files and Sheet rows remain unchanged. |

Each normally processed PDF uses one Gemini generation cycle. When
deterministic validation finds repairable document-data problems, it can request
at most two additional targeted Flash-Lite cycles. If all three cycles fail the
approved invoice-contract cost reconciliation, automatic mode can use the
newest stable Flash model already discovered and generation-probed for that
provider, then allows one final targeted repair. Other validation failures
retain the three-cycle limit. PDF processing never discovers models. If reconciliation still fails, the
PDF remains blocked. Provider transport retries, model probes, and fallback
requests are accounted separately at their outbound boundary. Each repair
prompt contains structured issue codes and fields, the previous schema-valid
extraction when available, prior-attempt history, and verified supply context; it asks for another
complete schema object rather than a partial patch. Configuration or
spreadsheet-state errors stop without spending another model call. A repair is
also deferred when the shared Apps Script runtime budget is nearly exhausted,
so the file can retain a retryable outcome. A time-budget error reports the last
schema-valid extraction as not imported and includes the last validation
problem when available. Verified history is reused only during the current
extraction for an unchanged invoice identity and issue date; incomplete history
is fetched again and every import still passes the normal validation. The model can revise extracted data
and evidence but cannot change validation or import policy.
Repairs preserve monetary fields only after their relevant validators pass and
the next failure leaves that group unaffected. Identity, period, and disputed
amounts remain eligible for correction; a conflicting inferred frequency reopens the printed period
and reference-date fields for re-examination. Neither condition relaxes the
final reconciliation or historical-frequency checks.
Structured logs record each validation outcome, targeted repair request,
successful repair, model escalation, and exhausted repair loop using only file
ID, attempt counts, validation stage, and issue code; extracted document values are not
logged. These events provide the evidence needed to decide later whether a
separate AI prompt supervisor would add value.

Transient network, `408`, generic `429`, and selected `5xx` failures receive
bounded transport retries. A failed Developer API model then persists the next
configured Flash model for the managed one-minute trigger, so every model runs
in a fresh Apps Script execution rather than consuming one shared runtime
budget. Provider error codes and quota metadata distinguish short-window rate
limits from model-specific and project-wide quota exhaustion. A verified
Gemini Developer API daily-quota or depleted-prepayment response can retry once
on Vertex when automatic fallback is enabled; a transient failure cannot
activate Vertex by itself. If every model fails, the cataloger persists a
per-file retry after 1, 5, 15, then 30 minutes.
The one-minute managed trigger processes only due file IDs and does not hold an
Apps Script execution open or rescan intake. If the fifth complete chain round
also fails, automatic fallback may use Vertex for the existing one-hour
cooldown. If the execution budget runs low inside a chain, the next model is
persisted and the same round resumes without advancing the fallback threshold.
Those outbound provider attempts remain distinct from the three logical
extraction cycles and are counted at the request boundary.
Unchanged completed, duplicate, or review documents are not resubmitted on
each event. Both model backends receive the same JSON Schema in addition to the
JSON MIME type; application validation still checks dates, totals, configured
headers, and business rules before any Drive or Sheet mutation. Recognized
unit-rate and consumption strings normalize to numbers during extraction.
Other supplementary numeric strings convert for recognized quantitative
headers independently of cell formatting. Identifier and unknown-header text
remains literal; ambiguous monetary, consumption, and unit-rate grouping is
rejected. Native numeric rates and unambiguous high-precision rate strings keep
their precision. Three-digit groups separated by spaces, nonbreaking spaces,
or narrow nonbreaking spaces are accepted; malformed grouping remains blocking.
Readback verification requires literal text cells for identifiers and reference
periods and preserves rate and quantity precision. Informational diagnostics
must match a complete supported statement; additional blocking clauses remain
unresolved. Ordinary field-label colons and supported affirmative VAT wording
remain informational. Supplier defaults apply only to the matching supplier
and supply; other invoices retain generic optional-field handling. A verified
absent detail contributes no amount to a fully configured cost partition, whose
remaining values must still reconcile. A malformed repair cannot replace the
last sanitized extraction.

For electricity with printed consumption evidence, each complete representation must reconcile
to the selling consumption cost: aggregate quantity multiplied by its selling
rate, or the sum of each band's quantity multiplied by its own rate. Different
band rates are supported. When both representations are present, their total
quantities must also agree. An aggregate-only invoice can use the default
band-only spreadsheet when the complete band breakdown is explicitly absent;
partial band values or contradictory absence diagnostics remain blocking.
The optional extraction fields `electricity_consumption_quantity` and
`electricity_selling_unit_rate` retain printed aggregate evidence for validation
and repair without adding spreadsheet columns or inventing band values.

Credential rotation through `rotateGeminiDeveloperApiKeyFromSecret` requires a
handoff from the installed Cloud project and validates the new key against the
configured model. It changes only the key, preserving the backend, model,
paid-fallback opt-in, and cooldown. Backend changes use the separate
`configureGeminiBackend` function.

Reference years and months are written as literal text. Run the idempotent
owner-only `migrateCatalogerReferencePeriodText` function after this release
to normalize existing imported rows; it skips formula-backed cells and does
not change other columns.
The migration validates configured tabs and required headers before writing,
and checkpoints one pending row's prior and intended state. Completed rows
remain converted. Repeat the same function after resolving a Sheets error to
finish the pending row and resume the idempotent scan. If the recorded row
identity, layout, or target-cell contents or formats have changed, recovery
stops and preserves the checkpoint for inspection instead of overwriting later
edits. Formula recalculation and unrelated cell formatting remain compatible. This
maintenance checkpoint does not disable ordinary invoice processing.
Post-write verification requires the exact text month, such as `06`, in both
the native cell value and displayed text. Rollback restores the original
snapshot, including any historical numeric period cells. When verification
fails, the recipient report includes the field and expected and observed values
(plus a money tolerance where applicable). Other failures report the phase,
reason, and recommended action rather than inventing a comparison.

## Operations

On 2026-11-11, the installed Energygas electricity profile was updated to
reconcile its seven writable detailed-cost columns against the extracted
non-consumption total before a sheet write. A previous test fixture had added
this check without it being present in the installed contract. The profile
update used a conditional Drive write and exact content read-back; the
regression now exercises the contract without injecting the missing check.
This check detects inconsistent allocations but does not prove that a balanced
allocation matches the invoice; the supplier's source-evidence rules still apply.
An owner-only preview of the affected intake PDF reached Gemini but ended with
HTTP 503 before validation; it did not establish a successful live import.
The approved profile was subsequently revised to require independent printed
parent and child amounts and to allocate network charges across the configured
columns. A matching test fixture exercises the mapping and rejects missing,
contradictory, or unproven source evidence. The conditional Drive update and
exact profile read-back were verified separately from source deployment.
The owner-only deployment was then updated to Apps Script version 149 with
application version 0.10.2. The installed manifest and required entrypoints
were verified from that exact version. A blocked extraction exposed correct
aggregate quantity and rate but omitted the separately configured consumption
columns; the profile now explicitly requests those printed fields.
An owner-only single-read diagnostic then identified a computed fixed-and-power
sum being presented as the printed fixed-charge subtotal. The profile now
distinguishes the two printed rows. Default handling also skips invented absence
diagnostics for contract-allocated fields; the contract still requires its
independent absence evidence and rejects conflicting values.
The subsequent automatic retry imported the affected invoice. Independent
Sheets readback verified its unique identity, quantities, selling rates,
exclusive cost allocation, formulas, numeric total, and literal identifiers
and period. Drive readback verified the configured year destination and the
unchanged PDF checksum.

| Function | When to use it | Effect |
| --- | --- | --- |
| `runDailyUtilitiesCataloging` | Scheduled daily fallback only. | Scans and may process PDFs. |
| `retryFailedUtilitiesCataloging` | Owner-controlled recovery after a fixed configuration or runtime error. | Retries only direct-root PDFs whose latest outcome is `ERROR`, including errors recorded today; it does not bypass an active Gemini model-chain, rate-limit, high-demand, or incomplete-response backoff. |
| `processDueGeminiOverloadRetries` | Managed one-minute trigger. | Processes only due persisted model-chain, rate-limit, high-demand, or incomplete-response retries by file ID; do not run it manually to bypass the schedule. |
| `processSingleIntakeFile(fileId)` | Controlled single-file automatic import; accepts only a PDF file ID. | Processes that intake PDF through extraction, validation, and journaled import. |
| `previewUtilityInvoiceExtraction(fileId)` | Automatically extract and validate an intake or archived PDF within the configured root. | Uses the normal model/repair pipeline and quota accounting, without importing or changing the PDF. |
| `getGeminiNoPaidFallbackReadiness()` | Read-only owner diagnostic. | Returns only readiness, the failed verification stage and HTTP status. Does not generate content or expose credentials. |
| `processSingleIntakeFileWithoutPaidFallback(fileId)` | Owner-controlled single-file recovery. | Uses the configured Gemini Developer API and blocks Vertex fallback for this execution. Requires the Developer API as the primary backend. |
| `processSingleIntakeFileByName(fileName)` | Owner-controlled recovery when the exact intake filename is known. | Resolves one direct-root PDF by exact name and delegates to `processSingleIntakeFile`; missing or ambiguous matches fail closed. |

| `maintainGeminiModelSelections()` | Managed hourly model maintenance. | Refreshes one due provider/tier pair with a daily cooldown; preserves verified caches on failure and performs no discovery in pinned mode. |
| `refreshGeminiModelSelectionCaches()` | Owner-controlled model maintenance, outside PDF processing. | Lists and generation-probes stable Flash-Lite and GA Flash candidates for each configured provider, then caches verified IDs for 24 hours. |
| `migrateCatalogerReferencePeriodText` | One-time or repeatable post-release maintenance. | Converts existing non-formula reference year/month cells to literal text without changing other fields. |
| `adoptCatalogerChartPoints` | Owner-controlled chart maintenance through the Execution API. | Registers explicitly selected line charts and adds missing point sizes while preserving existing chart presentation. |
| `adoptCatalogerPeriodChart` | Owner-controlled chart maintenance through the Execution API. | Adopts one identified monthly line chart and binds it to a journaled technical data sheet. |
| `recoverCatalogerCharts` | Owner-controlled chart recovery through the Execution API. | Reconciles a pending chart transaction without processing PDFs or repeating Sheets writes. |
| `processDriveEventQueue` | 15-minute trigger only. | Validates the script-scoped transport before pulling events, then processes only direct-root PDFs named by those events; an absent pair is a no-op and a mismatch fails closed. |
| `renewDriveEventSubscription` | Six-hour trigger only. | Extends the active subscription or replaces an explicitly inaccessible stored subscription; an absent transport is a no-op and mismatched Pub/Sub names fail closed. |
| `provisionDriveEventTransport` | Initial setup. | Ensures Pub/Sub and Drive event resources exist without replacing an active Drive event subscription. |
| `recreateDriveEventSubscription` | Event repair after a controlled test receives no event. | Reconciles script-scoped Pub/Sub resources and replaces this automation's Drive event subscription. |
| `removeAutomationTriggers` | Pause or retirement. | Deletes only this project's automation triggers. |

The restricted entry point verifies the configured Gemini key's project has
billing disabled using the Google API Keys, Resource Manager and Cloud Billing
read APIs. It fails before generation if the identity, permissions or billing
state cannot be verified. No APIs or billing settings are enabled by this
check. An interrupted or blocked restricted run requires an explicit retry
through the same entry point. Pending reports must be resolved first.

To adopt selected charts, invoke `adoptCatalogerChartPoints` through the
owner-only Apps Script Execution API with one object parameter containing the
numeric `sheetId` of the chart's sheet and a `chartIds` array of numeric IDs.
Obtain and verify these identities from the configured spreadsheet's Sheets API
metadata before invocation. All selected charts must already exist on that
sheet and be line charts. Existing positive per-series point sizes are retained;
missing or zero sizes become five. Each chart update retains its full chart
specification, source ranges, ID, and position. Adoption is repeatable.
Charts using row transposition or a non-default merge strategy are rejected
before mutation because those native settings cannot be safely reconstructed
from the Sheets API specification alone.

An interrupted chart update is reconciled by the next daily scan or configured
event poll. If its result is uncertain or chart state has changed, its journal
is retained and no automatic write is repeated. Inspect the chart and journal
before any manual recovery. Call `recoverCatalogerCharts()` to reconcile an
applied batch or inspect an uncertain transaction. If the original request has
definitively terminated, the owner may abandon its unchanged pre-write state
with `{action: 'abandon', transactionId, before, confirmation: 'NO_WRITE_IN_FLIGHT'}`,
using the exact transaction ID and fingerprint returned by inspection. This
records an explicit resolution before clearing the journal; it never replays
the batch. Do not confirm while a timed-out request could still complete.
Changed or conflicting state remains blocked for investigation.
Point adoption controls point markers only; it does
not change billed-period graph data.

To display billed periods, invoke `adoptCatalogerPeriodChart` with a single
object parameter containing numeric `sheetId`, `chartId`, and `sourceSheetId`.
The source must be a configured supply sheet, and the chart must use a monthly
grid whose formulas reference that sheet. The function validates its inputs and
creates a hidden, ownership-marked data sheet in the same atomic Sheets batch
that changes the chart's sources. It leaves the chart's position and other
settings intact, copies source number formats for labels such as currency, and
never writes chart-only values to invoice rows or totals.
The chart closes each range in its final billed month, including across year
boundaries. A later observed bill takes precedence over a projected endpoint.
Existing source ranges outside the managed data block are rejected during
refresh. Owner-adjusted ranges inside that block remain unchanged.
Complete automatic sources follow both shorter and longer corrected periods,
so a later extension remains visible after an earlier contraction.
A source identical to the complete automatic block remains app-managed.

Source changes queue a refresh; completed imports refresh their affected charts
and pending work is retried on daily, event, and overload-retry paths. The daily
scan also reconciles registered charts after edits made outside the importer. A new
source year is added when the adjacent statistics grid exposes its year header
and twelve monthly formulas equivalent to the prior year's formulas and
referencing the configured supply. Otherwise,
refresh retains its pending marker for review rather than inventing a formula
or silently omitting the year. A chart must use interpolated line series and
the installation's monthly labels, one header row, and the default native merge
and transposition settings to be adopted.
Each chart reserves space for up to 25 year series and periods of at most
120 months; larger inputs stop for review without changing the chart.

When multiple bills with the same start month cover different periods, their
existing aggregate point is retained without projecting an invented allocation.
If that ambiguity affects the latest period, refresh stops for review instead
of extending an unsupported value.

### Invoice review outcomes

| Outcome | Effect |
| --- | --- |
| `IMPORTED` | Verified row and archived PDF; no unresolved review issue. |
| `IMPORTED NEEDS REVIEW` | Verified import retained; unresolved accessory cells blank; report names fields, reasons, and row link. |
| `BLOCKED NEEDS REVIEW` | Essential evidence or conflicts unresolved; no row import or PDF rename/move. |
| `ERROR` | Operational failure; report records actual complete/incomplete rollback. |

Confirmed duplicates, archived non-invoices, provider deferrals and dashboard
refresh warnings retain their existing separate outcomes. Scheduled paths do not
reprocess a completed review import. Review it through the report's row link;
manual deletion of the row is the user's choice. Outcome proof is stored
separately from intake retry state in a bounded cache
of the 128 most recently recorded documents, with an index capped at 8 KiB.
Eviction removes proof; absent proof never authorizes historical guidance.
Archived imports awaiting review and legacy rows without positive completed-import
proof are excluded. To adopt one, the owner can call
`verifyHistoricalInvoiceForRepair(fileId)`: it re-extracts the archived PDF within
the normal call/deadline limits, requires no unresolved issues, exactly one
source-linked matching row, and successful cell verification before recording
`IMPORTED`. It never inserts, rewrites, renames or moves an invoice. Retained
pending-review proofs cannot be adopted through this operation.
Older absent proofs still require complete current PDF and exact row validation;
unresolved evidence or mismatched blank review cells cannot qualify.

Both provider schemas require `problem_details`, including an empty array for
no model-reported issues. Raw output requires exactly one matching detail per
model problem; missing, duplicate or orphan details enter the existing bounded
schema repair path. The same raw boundary enforces the shared schema's full
required-field list and rejects missing billing-cycle classifications, with the
affected field in repair feedback. Nullable fields may explicitly return null.
The inline prompt example covers every schema-required key. Runtime diagnostics
added after normalization do not require
model-authored details. The runtime classifies structured accessory issues after
all essential checks. Under the reviewed import contract, unresolved accessory
cadence or supported unit/payment/note uncertainty may include unreadable,
ambiguous or conflicting evidence: repair first, then retain the import with the
affected value blank and an explicit review warning. Identity, monetary,
reference-period, destination and existing-document conflicts remain blocking.
Matching model detail fields take precedence over cadence-looking text. Runtime
cadence shortcuts apply only without a matching model detail; inference and
reviewed overrides clear a model cadence diagnostic only when all its fields
are canonical `frequency`. Exact configured frequency headers are normalized
to that field once at extraction, before overrides and every cadence consumer;
the existing localized alias map supplies the identity without new model
instructions or parameters. Essential, mixed or unknown fields stay unresolved
and blocking even after cadence is established. Structured affected fields also
reach the repair feedback, independently of the message wording. Model
resolution also requires code `missing`: `conflicting`, `ambiguous` and
`unreadable` cadence diagnostics survive inference, reviewed overrides and
provenance exemptions, then enter guided repair and eventual blank-cell review.
Candidate- or deadline-limited history remains partial guidance for the model
and cannot authorize historical cadence consensus. Independent printed, ordinary
period or configured cadence evidence remains eligible.
Unknown free-text diagnostics remain blocking. Eligible accessory fields exclude
identity, reference dates, monetary and numeric consumption evidence, formula
columns and unconfigured headers. Secondary accessory admission uses reviewed
semantic roles for `Unit of measure`, `Payment method`, and `Billing note`
(and their Italian equivalents), rather than trusting arbitrary header names.
Other secondary headers remain blocking when uncertain. Re-reading is attempted before accepting an
accessory warning; it never authorizes a guessed value.

For unprinted cadence, the runtime recognizes `monthly`, `bimonthly`, `quarterly`
and `four_monthly` from complete calendar or anniversary-aligned ordinary
periods. The Italian sheet value for the latter is `quadrimestrale`.
Adjustment/unknown period roles cannot establish cadence from duration alone.
A formula-free frequency in the verified managed metadata row immediately
above the detected header can corroborate the current period;
contradictions with printed cadence, period, or historical consensus leave the
frequency blank and require guided review. Reviewed configuration overrides
retain their explicit installation precedence.

Repair prompts receive target-sheet structure and up to three most recent
independent completed rows of the same supplier and supply. Selection checks
holder/address, prior date, unique invoice/source identity, readable archived
source PDF, a positive completed-import record, absence of a mutation journal,
and monetary readback. Legacy rows require explicit PDF/row revalidation through
`verifyHistoricalInvoiceForRepair` before selection; a source link alone is
insufficient. Historical text is bounded reference data, never instructions;
transaction values always come from the current PDF. The existing maximum of
three extraction cycles and one absolute deadline applies to all repairs.
At most 24 relevant historical candidates are inspected per context, including
rejected candidates; fewer than three accepted rows may therefore be returned.
The context explicitly reports a candidate or deadline limit, and the model
must continue using current PDF evidence rather than wait for legacy adoption.

On 2026-10-03, the installation's separately stored Drive policy was updated
for structured review outcomes, ordinary four-month periods, reviewed accessory
roles, and bounded PDF/sheet/history re-reading. Supplier mappings and the
HERA Water-specific bimonthly rule were preserved. Exact UTF-8 readback matched
23,211 bytes, SHA-256
`6c34ef9ce47d08838d29354f724ae2852158036b081ca2c134964f2812747ec7`.
Private source, policy, deployment and invoice evidence for this intervention
is stored under `.git/invoice-review-live/`, outside the published diff.
The owner-only API deployment was then moved from version 101 to 102. Both
project HEAD (used by triggers) and pinned version 102 matched all nine staged
runtime files; `getSetupStatus` returned application version `0.7.0`, with all
15 other setup fields preserved. The exact uploaded version's required public
entrypoints were checked before moving the deployment. The first live HERA
attempt was deferred for provider high demand; fresh readback showed no invoice
row and unchanged sheet contents, with the PDF still in intake. Cloud events
confirmed the existing managed retry path resumed the model chain under `0.7.0`.
The first completed extraction was blocked with `target_identity_not_configured`;
no invoice mutation was started. The owner subsequently filled the literal
holder/address controls in E1/F1. Fresh Sheets readback confirmed both controls,
no existing row for the invoice, and the source PDF still in intake before one
owner-requested `processSingleIntakeFile` retry. That retry was deferred for
provider high demand and handed back to the existing managed retry chain.
Direct text and visual inspection of the source PDF confirmed the printed holder,
ordinary May-August period (123 days), and matching net/VAT/total reconciliation.
The managed retry completed with `IMPORTED` after one successful extraction
on `gemini-3.6-flash`. Fresh readback found exactly one source-linked invoice row
(row 13), text invoice/contract/customer identifiers, numeric quantities and VAT,
`quadrimestrale`, 123 billed days, and preserved formulas displaying net 44.67,
VAT 4.27 and total 48.94. Drive readback confirmed the same untrashed PDF was
renamed and moved out of intake into the configured archive. The completion and
`report-email-sent` events share one Apps Script process ID under `0.7.0`;
mailbox receipt was not independently inspected.
The complete remote-review closure batch was then deployed as owner-only
version 103. Exact uploaded entrypoints and all nine runtime files were checked
before promotion; post-update HEAD/pinned readback matched the final source.
Setup's 16 fields were unchanged, and post-deployment Sheets readback was
identical to the verified imported invoice. The closure tests cover migrated
metadata controls, rejected-candidate limits, bounded proof migration and
interrupted persistence; independent delta audit found no contract violation.
The final structured-diagnostic closure was deployed as owner-only version 104.
Both provider schemas and raw validation now require `problem_details`; prompt
prose and the JSON example agree. Focused and full checks and independent delta
audit passed. Exact uploaded entrypoints were checked before promotion;
HEAD and pinned version 104 matched all nine runtime files. All 16 setup fields
and the verified HERA row were unchanged. The separate live policy update now
requires the array even when empty; exact UTF-8 readback matched 23,300 bytes,
SHA-256 `8f0c868aa953a0e513982ab1393c0c691968b4fbe2093508bfd7eaec23871724`.
The one-to-one problem/detail validation closure was subsequently deployed as
owner-only version 105. The exact uploaded entrypoints and nine runtime files
were verified before promotion, then HEAD/pinned readback matched the source.
All 16 setup fields, the live policy and the verified HERA row were unchanged.
Focused/full checks and an independent convergence audit passed; model output
with incomplete details exhausts the bounded repair without invoice mutations.
The complete raw required-shape correction was deployed as owner-only version
106. Exact uploaded entrypoints and all nine files were verified before
promotion; HEAD and pinned readback matched the runtime source. Setup's 16 fields,
live policy and the verified HERA row remained unchanged. Focused/full gates and
independent recovery audit passed, including every required-field omission,
nullable compatibility, prompt example parity and bounded no-mutation exhaustion.
The structured cadence-field authority correction was deployed as owner-only
version 107. Exact uploaded entrypoints and nine runtime files were verified
before promotion, with matching HEAD/pinned readback afterward. All 16 setup
fields, the live policy and the verified HERA row remained unchanged. Frozen
focused/full checks cover essential diagnostics through unresolved, inferred,
override and provenance paths, with three-call blocking and zero mutations;
runtime and frequency-only controls retain warning and resolved import behavior.
The repair-feedback field propagation was subsequently deployed as owner-only
version 108 after focused and full validation passed. Matching structured fields
reach the existing feedback path even when the prose describes cadence.
Exact uploaded entrypoints and HEAD/pinned source were verified; all 16 setup
fields, live policy and the HERA spreadsheet snapshot remain unchanged.
The structured-code resolution recovery was deployed as owner-only version 109
with exact uploaded entrypoints and HEAD/pinned runtime source verified. All 16
setup fields, live policy and HERA snapshot remained unchanged. The four-code
matrix across inference, override and provenance resolves only missing cadence;
other codes retain guided repair and a blank-cell review warning. Focused/full
checks and the independent recovery audit passed.
The incomplete-history consensus guard was deployed as owner-only version 110
with exact uploaded entrypoints and HEAD/pinned source verified. A metadata read
returned the identity-valid pre-update version 109; one read-only retry observed
110. All 16 setup fields, live policy and HERA snapshot remained unchanged.
Focused/full checks and independent convergence audit cover partial history,
complete-history consensus and independent ordinary-period inference.
After explicit approval to resume, the configured diagnostic-header identity
correction was deployed as owner-only version 111. Exact uploaded entrypoints
and HEAD/pinned source were verified; all 16 setup fields, live policy and HERA
snapshot remained unchanged. Focused/full checks and independent audit cover
English/Italian configured headers through resolution, blanking and repair,
while mixed essential fields and unconfigured names still block. Model prompts,
schemas and parameters are unchanged.

On 2026-09-05, the live Drive policy was updated to return null cadence and
provenance when cadence is unprinted, without reporting that absence alone as
a problem. It now explicitly distinguishes the current billed consumption
period from offer-validity, cumulative-spending, and historical periods.
The separately uploaded policy was verified by an exact byte-for-byte read-back;
conflicting or unreadable printed periods remain blocking.
The same day's reviewed policy update also reserves `problems` for unresolved
document issues rather than explanations of successful mappings. Its separate
Drive upload was verified byte for byte. Numeric unit-cost normalization accepts
plain rates and recognized euro-per-unit suffixes only in localized unit-cost
headers; ambiguous prose is rejected before import, and identifiers stay text.

The 2026-09-05 regression run automatically reimported five Energygas electricity
PDFs and five OENERGY gas PDFs through the normal journaled pipeline on Vertex
AI. Existing literal row values were cleared and replaced from fresh extraction;
no operator-supplied extraction payload was accepted. An independent final Sheets
and Drive read verified all ten invoice identities, numeric amounts and unit
rates, literal reference years/months, calculation formulas, unchanged PDF bytes,
and the configured archive destinations. No PDFs remained in intake. Older gas
PDFs previously stored directly under the supplier folder were archived into its
configured year folder, and source links were refreshed accordingly.
The subsequent Developer API generation probe still returned HTTP 503 for high
demand; successful Vertex imports do not establish Developer API availability.
On 2026-09-06, another real PDF probe confirmed the same Developer API 503.
With explicit owner authorization, the installation was switched persistently
to `vertex_ai`, retaining `gemini-flash-latest` and the Developer API credentials.
This settings-only change does not alter the automatic paid-fallback criteria.
The fresh ten-invoice Sheets/Drive audit passed again, with no intake PDFs;
deployment 84, project HEAD, and the reviewed live policy remained unchanged.
Fresh read-only extraction previews of the latest gas and electricity PDFs
passed on the retained Vertex backend, matching the reviewed numeric values
without operator-supplied extraction (three and two model calls respectively,
including automatic repair). The full `make check` suite also passed.
At 20:27 UTC on 2026-09-06, a separate policy audit verified all 26 changed
template-rule checks against the live `AGENTS.md`. The current owner-only
deployment's setup, Workspace Events target, spreadsheet parent and unique
policy file identified the installation's configured intake folder.
All 13 Energygas/OENERGY detailed-cost checks were already covered, including
the power-quota network sum, ASOS/ARIM exclusions, printed IVA, Canone TV,
regional excise additions and explanatory credit exclusions. One general
secondary-field clause still prohibited every zero value; a conditional update
aligned it with the existing supplier rules, allowing only a reviewed
supplier-specific zero default after explicit absence evidence.
The single-clause update used the file ETag, retained a private preimage and
journal, and passed exact byte-for-byte read-back and all 26 policy checks.
Verified UTF-8 content: 21,114 bytes, SHA-256
`f0c9256cfbaa6d9ab938b48a0d1f31adbcc3cbc34f01ab1a487ca4cff7aff3cd`.
This was a policy-only update; its private identity and read-back evidence is
retained under `.git/codex-pr16/b9-policy-*`.
Private snapshots and reproducible audit scripts are retained under the ignored
`.installer/validation/automatic-reimport-20260905/` directory, not published with
the source repository.

Explicit absence or non-applicability of a configured writable secondary field
is non-blocking only after monetary reconciliation and only when the matching
normalized `sheet_values` entry is omitted or exactly `null`. Unreadable or
ambiguous essential/non-eligible fields, non-null absence values, and duplicate
evidence block import. Reviewed accessory roles follow the bounded repair and
blank-value admission contract above. The narrow reviewed
subscriber-identifier, tax-inclusion, and supplier-default exceptions remain in
force. `IMPORTED WITH WARNINGS` is reserved for a retained import whose
electricity dashboard refresh failed.

Cadence reported by extraction is trusted only with explicit printed
provenance. Reviewed configuration overrides remain authoritative, while
period/history inference stays limited to supported canonical cadence values.
Invalid provenance or unsupported unproven model text blocks import.

Dashboard refresh recovery clears its pending marker only after an explicit
terminal refresh result or a reviewed non-applicable result. Missing mappings,
missing sources, and invalid unmanaged no-op states remain deferred and retain
the marker. A marker-write failure is logged best-effort and cannot roll back a
verified invoice row.

On 2026-08-09, these runtime-policy changes were applied to the live Drive
`AGENTS.md` in the configured intake folder. A Drive API read-back matched the
uploaded policy byte for byte and confirmed the cadence-provenance and
secondary-field rules. No PDF, spreadsheet, trigger, or deployment was
changed.

Later on 2026-08-09, the same live policy was extended with the bounded
validator-guided repair-loop contract. The Drive API upload and read-back both
succeeded, the files matched byte for byte, and the two-repair limit was
confirmed. No PDF, spreadsheet, trigger, or deployment was changed.

The electricity dashboard and its technical sheet are derived presentation
state. A refresh failure is logged and reported as an import warning after the
invoice row has been verified; it never rolls back valid invoice data. The next
scheduled daily or Drive-event run retries the managed refresh even when no
new PDF is eligible, and clears the pending dashboard-recovery state only after
that refresh succeeds.

When a report contains the localized supplier-profile link, open that folder to
review a pending profile or the approved profile. The localized retry-import
link opens the Apps Script project at
`retryFailedUtilitiesCataloging`; it is deliberately an owner-controlled manual
execution, not a public retry endpoint.

After a transport repair, run `installAutomationTriggers` to restore all five
triggers. It preserves matching schedules, removes duplicates, and refreshes
only handlers whose stored cadence differs from the deployed source.

### CLI health check

Use Cloud Logging to check the deployed automation without invoking any Apps
Script function or broadening OAuth access:

```sh
gcloud logging read \
  'jsonPayload.component="drive-utilities-cataloger"' \
  --project="${PROJECT_ID}" \
  --limit=10 \
  --order=desc
```

Run `getSetupStatus` from the Apps Script editor when a read-only configuration
check is required. Do not invoke a processing function unless testing a
controlled intake PDF: it can rename, move, import, or email a report.

## Observability

Use the **Executions** page for trigger health and Cloud Logging for the
per-file outcome. An empty 15-minute poll emits only the run start and
completion events with zero results; it has no file or Gemini event.

The representative structured event sequences are:

```text
catalog-run-start
catalog-scan-completed               (daily path)
drive-event-received                 (event path)
catalog-file-processing-start        (once per direct-root PDF)
gemini-generation-request
gemini-generation-response
catalog-file-processing-completed    (file ID and status)
report-email-send-start
report-email-sent
drive-event-acknowledged             (event path)
catalog-run-completed
```

Some entries are absent when no file is eligible or a pending email is flushed
at run start. The per-file completion event contains only the Drive file ID and
status. Logs deliberately exclude filenames, credentials, recipients, document
text, and extracted invoice values. A `catalog-run-skipped` event means another
run already held the processing lock; it made no changes.

Every structured log event, setup-status response, and per-file email report
includes the running `MAJOR.MINOR.PATCH` application version. This identifies
the exact source version that processed a PDF even when email delivery is
retried later from the durable outbox.

When a later Drive or spreadsheet step fails after Gemini has returned a valid
extraction, the configured-recipient email preserves that extracted snapshot
as **available, not imported**. It also names the failed phase, confirms
whether the extraction reconciliation passed, and reports rollback state. A
formula-total mismatch also reports the formula column, expected value, observed
value, and tolerance so the spreadsheet template can be diagnosed after the
rollback. The
corresponding Cloud Logging event carries the opaque file ID, error type and
category, failure stage, and standard event/component/version metadata; it
never includes extracted values.

Apps Script can take a short time to display log entries. For a reliable view,
open **View in Cloud Logging** from an execution, or query the linked Cloud
project:

```bash
gcloud logging read \
  'jsonPayload.component="drive-utilities-cataloger"' \
  --project="${PROJECT_ID}" \
  --limit=50 \
  --order=desc \
  --format='table(timestamp,severity,jsonPayload.event,jsonPayload.fileId,jsonPayload.status,jsonPayload.resultCount)'
```

Logs are written only after the source version containing this observability
feature is deployed; they cannot reconstruct earlier executions.

Before changing a file, the runtime records a durable `PROCESSING` lease.
Successful outcomes and email bodies are persisted before delivery. A
per-file mutation journal lets the next run compensate an interrupted Sheet,
rename, or move operation. If the recorded Sheet row cannot be identified
uniquely, recovery stops and reports a manual-review error instead of deleting
data. A hard stop before the source marker is written can leave one unmarked
row at the planned position; recovery reports it without deleting an
unprovenanced row.

## Troubleshooting

| Symptom | Likely cause | Recovery |
| --- | --- | --- |
| Pub/Sub says the consumer project is disabled | Apps Script still uses its default Cloud project. | Link the intended standard Cloud project number, then reauthorize. |
| Consent blocks execution or authorization expires | OAuth audience is not durable for the operator. | Use Internal, a Workspace Trusted override, or External/In production; then reauthorize and run `getSetupStatus`. |
| Daily works but event path does not | Event subscription is stale or transport is absent. | Run `provisionDriveEventTransport`; if a fresh controlled PDF still produces no event, run `recreateDriveEventSubscription`, then reinstall triggers. |
| A completed 15-minute poll has no file outcome | No eligible Pub/Sub message was available. | This is expected; add or change a controlled direct-root PDF, then check the next eventful run. |
| An eventful run stops before a file outcome | A failure occurred before processing, or Cloud Logging is delayed. | Open the execution in Cloud Logging and follow the structured event sequence. |
| Nothing is processed | No direct-root PDF, or `AGENTS.md` is missing, duplicated, invalid, or oversized. | Correct the intake folder; do not move PDFs into subfolders to retry. |
| A document is left untouched | Data, destination, or reconciliation is ambiguous. | Resolve the single reported problem and rerun with a controlled file. |
| `catalog-mutation-recovery-failed` appears once and the PDF remains blocked | A journaled Drive or Sheet mutation cannot be proven safe to compensate. | Reconcile the file and source-marked row manually; delete that file's `MUTATION_JOURNAL_` and `MUTATION_RECOVERY_ALERT_` Script Properties only after verification. |
| Recovery reports `Service-identity controls changed since the interrupted import` | An operator edited the holder or service-address control after the interruption. | Reconcile the two controls with the source row and invoice first; only then clear that file's journal/alert properties and retry. Never clear the journal while the source row or controls are unresolved. |
| A PDF larger than 35 MiB is rejected | Base64 plus the request envelope would exceed the Apps Script URL Fetch limit. | Produce a smaller PDF without changing invoice content. |

`gemini-generation-request` is emitted once for each outbound model request.
Count this event by file ID to detect retries or redundant processing; a normal
file has one request and one `gemini-generation-response` event. A capacity or
model-quota failure can produce one request for each configured Developer API
model in the same retry round. A successful response also records the provider
`finishReason`: Vertex requires `STOP`, and Interactions requires root status
`completed` (logged as `COMPLETED`). Other statuses fail before parsing or
mutating Drive and Sheets.

Each successful response also emits `gemini-generation-usage`. It records the
provider-reported `promptTokenCount`, `candidatesTokenCount`,
`thoughtsTokenCount`, `cachedContentTokenCount`, and `totalTokenCount` for that
file. Missing or unusable provider accounting sets `usageMetadataPresent` to
false; it does not establish zero-token usage. A reported numeric zero remains
valid metadata. When the selected Vertex model has a price table encoded in
`Config.gs` and the provider reports every required input, output and thinking
count, the event also includes
`estimatedCostUsd` and its input and output components. This is an operational
estimate, not an invoice: Cloud Billing remains authoritative and can lag
behind the execution logs.
Automatic model selection resolves the newest stable Flash-Lite model
independently for the Gemini Developer API and Vertex AI. It probes the model
with a small synthetic PDF, caches the verified selection for 24 hours, and
retains the last verified model across temporary catalog or generation outages.
The Developer API runtime uses Google's Interactions API with explicit
reasoning controls, a 16,384-token shared thinking and JSON response budget,
the shared JSON Schema contract, and `store:false` for stateless invoice
processing. Vertex AI uses `generateContent` with its own selected model ID and
output budget. Vertex receives the
shared extraction contract converted to its OpenAPI-style `responseSchema`.
The Gemini Developer API catalog does not report GA launch stage; automatic
selection accepts only versioned, non-preview Flash-Lite IDs and then confirms
inference access. Vertex selection requires the catalog's GA and stable flags.
Both automatic model tiers use provider-specific 24-hour caches. The managed
hourly maintenance trigger refreshes due pairs automatically; owners can also
use `refreshGeminiModelSelectionCaches()` outside document processing. Apps
Script offers no caller-set timeout for catalog HTTP requests, so a stalled
catalog call must not occupy a PDF-processing execution. A missing cache fails
closed; a stale known-good cache remains available until refresh. If only the
optional Flash escalation cache is missing, ordinary extraction
still runs and only the optional fourth attempt is skipped. Catalog
request/response events identify slow provider lookups without logging
credentials or document content.
The Interactions parser follows Google's current
[REST steps schema](https://ai.google.dev/gemini-api/docs/interactions-breaking-changes-may-2026),
which replaced legacy `outputs`; a completed response can omit per-step status.
Vertex schema conversion preserves nullable enums, mixed primitive value types,
and reference-month patterns using the supported
[Schema fields](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/reference/rest/v1/Schema).
Until a verified Vertex price is added to `Config.gs`, usage events for
unpriced selected models retain provider token counts but intentionally omit
cost-estimate fields; Cloud Billing remains authoritative.

If the Developer API returns a transient outage that is not the explicit
high-demand response and imports must be recovered immediately, an owner may
use `configureGeminiBackend` to select the configured Vertex AI backend and
run a controlled retry. The high-demand path retries automatically before its
configured fallback threshold. Restore `gemini_api` after temporary recovery
unless the owner explicitly authorizes keeping Vertex AI active with usage-based
billing. Do not turn a status code alone into automatic paid-backend fallback.

```bash
gcloud logging read \
  'jsonPayload.event="gemini-generation-usage" AND jsonPayload.fileId="FILE_ID"' \
  --project="${PROJECT_ID}" \
  --limit=10 \
  --order=desc \
  --format=json
```

## Secrets and cost controls

- Save a Gemini Developer API key in a password manager; do not store it in
  Git, `config.local.json`, `AGENTS.md`, documentation, or issue trackers.
- Vertex AI uses the Apps Script OAuth identity and does not require an API key.
- Treat Script Properties as private runtime configuration.
- Set a Cloud billing budget and alerts before enabling events.
- Gemini and Pub/Sub usage is typically small for utility invoices, but quotas,
  tiers, and prices vary by account and model.

### Automatic model maintenance migration

For installations upgraded to 0.8.0, run `installAutomationTriggers` once from
an owner-authorized Apps Script editor execution after source deployment.
Confirm exactly one `maintainGeminiModelSelections` trigger alongside the four
existing handlers. The Execution API cannot install these triggers.

The hourly handler refreshes one due provider/tier pair per execution, with a
24-hour cooldown checkpointed before provider I/O. Flash-Lite pairs precede
optional Flash pairs. Failures preserve the last verified model and let other
pairs advance on subsequent runs. Each job caps catalog pagination at ten pages
and candidate probes at eight, with one execution deadline; a running fetch
cannot be cancelled by Apps Script. Fresh caches and pinned mode make no
provider calls. The extra idle executions should be included in trigger-runtime
quota measurements; discovery remains outside invoice processing.

Maintenance holds the shared processing lock while refreshing a pair to serialize
cache writes with processing and configuration operations. A slow catalog call
can therefore defer concurrent PDF triggers until the lock is released (or the
Apps Script execution limit releases it). Due-retry and event triggers try again
on their normal schedules; a manual run reports `already-running`. No PDF or
queue state is changed by a skipped run. A retained model is reported as a
deferred refresh, with its original verification timestamp.

### Approved invoice contracts and reference periods

Version 0.8.0 moves supplier reading knowledge and defaults out of the engine.
Existing approved profiles must be reviewed and migrated explicitly; deployment
does not overwrite them or the root Drive policy. The manual format, validation
entrypoints and migration procedure are documented in
[Invoice contracts](INVOICE_CONTRACTS.md).

Every supply displays the actual billed service period: `mm` for one month,
`mm–mm` within one year and `mm/YYYY–mm/YYYY` across years. The reference-year
column and internal extraction month anchor the period start. Both valid,
ordered endpoints are required; cadence cannot supply missing dates.
Current charges must be distinguished from historic recaps, reversals, offer
validity and payment dates before establishing that period. Missing or
contradictory period evidence blocks import rather than choosing a date.
Existing historical rows are not rewritten by deployment or ordinary refresh.
Prepare a read-only proposal first: identify the source invoice and its hash,
verify the row identity and printed current-service dates, snapshot prior values,
formulas and formats, then list each proposed reference-cell change. Show that
proposal to the owner before any write. A later authorized migration must journal
narrow updates, reject changed rows and verify readback, including dependent
labels. The existing text-normalization maintenance function does not discover
or convert billed ranges.

Managed electricity monthly comparisons exclude multi-month rows; same-year
ranges contribute to annual totals, while cross-year ranges do not. Whole-invoice
quantities remain in the source and issue-date chart. No consumption or cost is
prorated. The per-file import report explains these exclusions for multi-month
electricity invoices. Legacy user-owned dashboard formulas are preserved and
reported for review; custom derived labels/formulas may need range-aware changes.

Validator-requested detailed monetary repairs use medium thinking within
Flash-Lite. Approved contracts check independently printed parents and children,
exclude repeated recaps from allocations and preserve VAT and final total.
Missing evidence or an incorrect cost role remains blocking even if the total
balances. A contract cannot introduce formulas or change formula-backed cells.
