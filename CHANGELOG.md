# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Consolidate the repository's `AGENTS.md` into shorter, action-oriented
  instructions and clarify checks for source-verified recovery and deployment.

## [0.10.9] - 2027-01-01

### Fixed

- Reject truncated invoice, contract and customer identifiers and require a separate printed occurrence for each component during local PDF recovery. (#39)

## [0.10.8] - 2026-12-31

### Added

- Add owner-controlled source-verified invoice recovery without model calls,
  using approved contracts, normal reconciliation and journaled imports.

## [0.10.7] - 2026-12-31

### Added

- Expose a read-only, redacted readiness check for the single-file billing guard.

## [0.10.6] - 2026-12-31

### Added

- Provide an owner-controlled single-file import that disables paid Vertex
  fallback for that execution while preserving the installed configuration.
- Require a verified billing-disabled Gemini key project and retain the
  restriction across interrupted runs and recovery.

## [0.10.5] - 2026-12-31

### Fixed

- Allow approved invoice contracts to allocate gross cost and signed adjustments
  to separate sheet columns when their sum independently matches the printed
  total. Check supported sheet formulas against proposed values before writing.

## [0.10.4] - 2026-12-13

### Fixed

- Reuse verified invoice history within an extraction when its identity and
  issue date are unchanged, avoiding repeated remote reads during repair.
- Preserve the last schema-valid, non-imported extraction and validation
  problem in the error report when a repair runs out of execution time.

## [0.10.3] - 2026-11-18

### Fixed

- End managed billed-period chart segments in the final billed month, including
  when the billed period crosses a calendar year.
- Archive consumption reports without an issue date in the configured report
  folder using the end of their printed coverage interval in the filename.

## [0.10.2] - 2026-11-11

### Fixed

- Avoid conflicting extraction instructions for spreadsheet columns assigned
  by an approved invoice contract; derive them from independently transcribed
  source components while still requesting unrelated consumption quantities
  and rates, and retain validation of conflicting evidence.
- Prevent default handling from inventing missing-value diagnostics for fields
  that an approved invoice contract allocates from validated source evidence.
- Clarify that a consumption reconciliation failure concerns the extracted
  values and does not assert that the invoice lacks the printed details.
- Include the extracted snapshot in blocked review reports so mismatched
  values can be checked against the source document.

## [0.10.1] - 2026-11-05

### Fixed

- Prevent silent omission of named regression tests and report cataloging success only after the final test. (TEST-RUNNER-REGISTRATION)

## [0.10.0] - 2026-11-05

### Added

- Adopt selected monthly line charts for billed-period display. Keep the
  chart-only values in a separately owned technical sheet and extend periods to
  the next month, including across calendar years, without allocating costs.
  Preserve chart number formats, refresh after imports, keep automatic ranges
  aligned with corrected periods, and add verified years.
- Adopt selected existing line charts with visible reference points, retaining
  existing point sizes and chart presentation. Recover acknowledged updates
  without repeating them after an interrupted owner-controlled adoption.
  Provide owner-only reconciliation and explicit abandonment of verified
  pre-write transactions after the original request has terminated.

### Fixed

- Restore execution of service-identity regressions for configured province
  qualifiers and account-holder honorific prefixes.
- Reuse immutable installer and deployment source fixtures while preserving
  separate scenario state and every recovery and entrypoint-admission case.
- Remove eight duplicate JavaScript syntax checks from the test gate; retain
  execution of each file and the standalone configuration-validator syntax check.

## [0.9.0] - 2026-11-05

### Changed

- Review custom spreadsheet formulas that assume a single month value; they need adaptation to handle reference-period ranges. (#29)

### Added

- Display the actual billed service period as a single month or month range for
  every supply, with explicit endpoint years across calendar boundaries. Require
  both valid, ordered service dates and verify literal period text after writing.
- Keep multi-month electricity quantities out of monthly comparisons and
  cross-year quantities out of annual comparisons without inventing allocations;
  explain exclusions in import reports and preserve user-owned formulas.

## [0.8.0] - 2026-11-04 - supplier-independent invoice contracts and model discovery

### Added

- Read bounded, declarative invoice contracts from approved supplier profiles.
  Keep document-specific component IDs, additive checks, column bindings and
  explicit-absence defaults in profile data, with generic validation in code.

### Fixed

- Validate printed components against independent subtotals, preserve conflicting
  evidence and reject double counting before writing invoice costs. Check declared
  quantity/rate products against independently printed amounts. Apply validated
  allocations when retained absence diagnostics are non-blocking; keep
  conflicting evidence blocking. Use generic
  monetary repair codes and bounded reasoning escalation across suppliers.
- Use the first month of the actual billed service period as the reference month
  for every supply, including advance billing and periods spanning calendar years.
  Exclude historical, payment and next-invoice dates from the current period.
- Discover and generation-probe stable economical models independently for each
  backend. Refresh verified selections through bounded scheduled maintenance and
  retain the last verified model across temporary provider failures.
- Classify model reasoning by family and protocol instead of curated release
  lists. Pinned mode uses exactly the configured model ID.
- Carry one execution deadline through model/provider fallback and transient
  retries. Preserve provider token usage in readiness telemetry and omit cost
  estimates for models without a verified price table.

## [0.7.1] - 2026-10-07 - complete extraction after Gemini thinking

### Fixed

- Increase the shared Gemini extraction response ceiling from 8,192 to 16,384
  tokens so medium thinking leaves enough room for complete structured JSON on
  detailed invoices. Preserve explicit reasoning controls, strict terminal-status
  validation, and the existing bounded retry and paid-fallback eligibility rules.

## [0.7.0] - 2026-10-03 - guided invoice review and quadrimestral billing

### Added

- Import validated invoices with a review warning when only accessory evidence
  remains unresolved after bounded guided extraction repair. Keep identity,
  monetary, reference-period, destination, and duplicate conflicts blocking.
- Provide the existing Gemini repair loop with target-sheet structure, configured
  supply identity, and up to three recent independently verified imported rows.
  Historical values guide re-reading; current transaction values remain PDF-only.
- Retain imported review outcomes so scheduled paths do not reprocess warnings
  and historical guidance excludes imports still awaiting review.

### Fixed

- Recognize four-month billing periods and quadrimestral historical cadence,
  including the HERA May-August cycle, and localize its spreadsheet value.
- Distinguish blocked review from imported review in reports and runtime state;
  attribute validator-generated diagnostics to extraction validation.
- Check configured sheet cadence against current evidence rather than silently
  replacing a contradictory period or explicitly printed frequency.
- Read configured cadence from the verified metadata row in migrated layouts;
  bound rejected historical candidates and retained invoice outcome proof so
  large legacy catalogs do not exhaust execution time or Script Properties.
- Require structured problem details in both provider schemas so unresolved
  accessory diagnostics can participate in guided repair and warning imports.
  Validate exactly one matching detail per model problem before normalization.
- Reject omitted schema-required response fields before inference, including
  billing-cycle classifications, and identify the affected field for repair.
- Preserve model-reported essential uncertainty even when its message mentions
  cadence; resolving cadence cannot clear other structured affected fields.
  Carry those affected fields through the guided repair feedback. Only structured
  `missing` cadence issues may be resolved by independent cadence evidence;
  conflicting, ambiguous or unreadable cadence stays in guided review.
- Keep candidate-limited historical rows available for guided reading without
  using their partial cadence as deterministic consensus.
- Normalize configured frequency-header names to the canonical diagnostic field
  before admission, resolution and repair, without adding model instructions.

## [0.6.3] - 2026-09-19 - enhance Gemini overload and retry handling

### Fixed

- Classify Gemini Developer API capacity failures explicitly and continue through
  the configured Flash model chain before persisting a bounded retry.
- Treat incomplete Gemini extraction responses as retryable model-chain failures:
  try the next configured model before consuming a validator repair attempt, and
  persist the unchanged PDF for the existing 1, 5, 15, and 30-minute retry
  schedule when every configured model is incomplete.
- Keep incomplete responses from activating the paid Vertex fallback on their
  own, and fail closed without Drive or spreadsheet mutations when the retry
  schedule is exhausted.
- Classify transient HTTP failures and model-specific 429 quota responses from
  provider error codes and quota metadata, so exhausted transport retries move
  to the next configured model instead of ending the import prematurely.
- Persist bounded retries for chains made entirely of transient or short-window
  rate-limit failures, while reserving Vertex fallback for explicit overload or
  eligible quota conditions.
- Continue a retryable Developer API model chain through the managed trigger,
  one model per fresh Apps Script execution, so a later successful extraction
  retains enough runtime for deterministic validation and repair.
- Allow an owner-controlled temporary suspension of the invoice service-address
  identity gate, while retaining account-holder, monetary, duplicate, and
  source verification.

## [0.6.2] - 2026-09-08 - Gemini generation readiness probe

### Fixed

- Make `validateConfiguredGeminiAccess` perform a bounded stateless generation
  probe on every enabled Gemini backend after metadata and token validation, so
  an accessible model that cannot currently serve inference no longer produces
  a false-positive operational check. Probe the Developer API and Vertex AI
  independently and return each backend's availability, failure stage, HTTP
  status, and explicit high-demand classification without exposing provider
  response text or credentials.
- Try the configured Gemini Developer API model followed by the independently
  named Flash fallback list (`gemini-flash-latest`, 3.8, 3.7, 3.6, and 3.5),
  deduplicating entries and moving to the next model on explicit capacity or
  model-quota failures. Preserve the persisted 1/5/15/30-minute retry rounds
  when the complete list is unavailable. If the execution reserve is reached
  mid-chain, persist the next model without consuming the current round, then
  use the configured temporary Vertex AI fallback only after all rounds are
  exhausted.

## [0.6.1] - 2026-09-08 - Gemini overload recovery

### Fixed

- Persist the explicit Gemini Developer API high-demand signal and retry the
  unchanged intake PDF after 1, 5, 15, and 30 minutes through a managed
  one-minute trigger, without holding an Apps Script execution open or sending
  a terminal error report while recovery remains pending.
- After the fifth consecutive high-demand response, use the existing temporary
  Vertex AI fallback only when it is enabled. Preserve immediate fallback for
  verified daily quota exhaustion or depleted prepayment credits, and retain
  the bounded current-backend retry for generic transient failures.

## [0.6.0] - 2026-09-03 - Gemini Flash latest alias

### Changed

- Use Google's `gemini-flash-latest` alias as the default model for the Gemini
  Developer API and Vertex AI fallback, following provider-managed Flash
  releases without pinning a numeric model version.
- Preserve every configured model identifier, including former default
  versions; use the latest alias for new or unconfigured installations and
  explicit operator selection.

### Added

- Add the owner-only `validateConfiguredGeminiAccess` operational check for
  validating the configured alias against every enabled Gemini backend without
  exposing the stored API key or processing a document.
- Add the owner-only `configureGeminiBackend` maintenance switch for an
  operator-approved temporary move to the configured Vertex AI backend during a
  Developer API outage.
- Add an automatic PDF extraction preview using the normal validation and
  bounded repair pipeline without modifying invoice rows or source files.

### Fixed

- Accept unambiguous leading-zero decimal consumption values through the
  shared numeric parser while preserving grouping, unit and sign restrictions.
- Preserve missing provider usage as unavailable, retain reported cached-token
  counts, and estimate costs only when all required token counts are available.
- Verify every changed extraction-policy rule against the installed Drive
  policy and align its secondary-field clause with reviewed supplier-specific
  zero defaults after explicit absence evidence.
- Require explicit provider error codes or structured daily-quota violations
  before automatic paid fallback. Preserve transient retries when quota or
  credit terminology appears only in messages or documentation, and recognize
  the Interactions API's daily-quota code.
- Normalize imported reference years and months as literal text, including an
  idempotent migration for existing rows, so chart labels remain stable.
  Checkpoint the migration's pending row before format or value changes and
  verify its identity and current contents before resuming an interrupted write.
- Normalize the `ENERGYGAS` supplier abbreviation to the configured
  `Energygas Italia` spelling and preserve canonical supplier case, including
  historical duplicate and cadence lookups after configuration migration.
  Reject ambiguous legacy/target supplier sets before migration, independently
  of their order.
- Apply supplier-specific gas and electricity extraction guidance: separate
  OENERGY selling/network charges, record absent recalculations as zero, and
  reuse a monoraria electricity selling rate for the printed F1/F2/F3 bands.
- Validate OENERGY Gas and Energygas Luce detail totals before import, preserving
  fail-closed behavior when model output confuses aggregate and `di cui` rows.
- Enable bounded Vertex reasoning for invoice cost extraction and recognize
  textual zero defaults only with explicit absence evidence. Accept reviewed
  Italian absence diagnostics without downgrading unreadable identifiers.
- Keep inconsistent monetary fields and conflicting billing periods eligible
  for targeted model repair instead of freezing earlier erroneous values.
- Reconcile Energygas electricity selling cost against printed aggregate
  consumption/rate or weighted band quantities/rates, including different
  tariffs per band. Accept aggregate-only invoices on installer-created
  band-only sheets when band details are explicitly absent; retain checks for
  incomplete, contradictory, or inconsistent evidence.
- Leave unprinted billing cadence to deterministic period/history inference
  without requiring a model-generated absence diagnostic.
- Normalize recognized euro-per-unit rates in unit-cost columns as numeric
  values while preserving identifier text and rejecting ambiguous rate prose.
- Give model-diagnostic repair a specific instruction to remove successful
  mapping commentary while retaining unresolved document problems.
- Omit unsupported `thinking_level` from Vertex AI requests using the latest
  Flash alias while preserving explicit medium thinking on the Developer API.
- Use Google's Generally Available Interactions API for Developer API PDF
  extraction, preserving structured JSON output, explicit thinking and output
  budgets, and stateless processing for invoice documents.
- Accept the reviewed Energygas ASOS/ARIM aggregate diagnostic as explicit
  absence evidence for the configured zero `Oneri di sistema` default.
- Convert the shared extraction contract to Vertex AI's `responseSchema` format
  so structured PDF extraction remains bounded and schema-constrained.
- Accept reviewed honorifics and trailing province codes when corroborating
  supply identity; preserve street qualifiers, civic suffixes, and city tokens
  so distinct addresses cannot collapse into the same identity.
- Accept a repeated account-holder name on both sides of a postal `C/O`
  marker only when both normalized identities are identical.
- Convert supplementary numeric strings only in recognized quantitative
  columns, preserve leading-zero identifiers regardless of cell format, and
  reject ambiguous consumption grouping before import.
- Preserve only reconciled monetary groups during repair; malformed responses
  and unresolved fields remain correctable on the final attempt.
- Keep conflicting or compound diagnostics blocking even when they begin with
  accepted supplier-default or electricity-band mapping explanations.
- Bind credential rotation to the installed Cloud project and preserve the
  configured model, backend, paid-fallback opt-in, and cooldown.
- Preserve nullable enums and mixed primitive values in Vertex extraction
  schemas, including the reference-month constraint.
- Validate configured supplier details in both locales, reject unresolved
  omissions, and keep conflicting aggregates eligible for model repair.
- Reject ambiguous grouping in amounts, quantities, and unit-rate strings
  before import, independently of cell formatting.
- Preserve substantive five-digit address tokens when recognizing optional
  postal codes.
- Apply authoritative annual and custom cadence overrides without retaining
  resolved provenance errors; preserve unrelated compound diagnostics and
  reject model-supplied runtime authority flags.
- Verify imported text cell types and precise numeric rates and quantities;
  reserve monetary comparison tolerance for cost fields.
- Preserve the last sanitized extraction when a later repair fails
  normalization, and match informational diagnostics as complete statements.
- Preserve ordinary localized absence/VAT wording and strictly grouped spaces
  in numeric input while retaining ambiguity and contradiction checks.
- Scope supplier defaults to the current invoice and reconcile remaining
  configured costs when an optional detail is explicitly absent.
- Select reasoning controls supported by the configured model and API.
- Verify the shared public API contract in each exact uploaded version before
  CI promotion or initial installer deployment.
- Checkpoint the installer's immutable version before inspection or deployment
  and reuse it on resume. Reconcile pending creation from complete paginated
  version/deployment metadata, reject ambiguous candidates, and preserve the
  source time zone while creation is pending.

## [0.5.0] - 2026-08-14 - Gemini 3.7 Flash

### Changed

- Use `gemini-3.7-flash` as the default model for Gemini Developer API and
  Vertex AI fallback, including new installations and legacy 3.6 migrations.
- Keep usage telemetry fail-safe for Gemini models without a verified Vertex
  price table, while retaining provider-reported token counts.

## [0.4.3] - 2026-08-13 - First-invoice supply identity setup

### Added

- Show localized account-holder and service-address placeholders with prominent
  borders and conditional warning/configured colors in every supply control
  row.
- Let the first valid invoice on a pristine supply sheet establish the
  persistent account holder and canonical service address after corroborating
  the structured address components against the printed address evidence.

### Fixed

- Restore first-import identity controls together with the inserted row when a
  later Drive mutation fails or journal recovery rolls back an interrupted
  import.
- Keep migrated sheets with existing invoice rows, partially configured
  controls, or formula-backed blank controls fail-closed.

## [0.4.2] - 2026-08-09 - Validator-guided extraction repair loop

### Added

- Retry a model extraction at most twice after the initial call when
  deterministic validation reports a repairable document-data problem.
- Send structured validator feedback, the previous schema-valid extraction
  when available, and prior attempt history to each targeted repair pass while
  keeping the final import decision deterministic.

### Changed

- Stop repair immediately for configuration and spreadsheet-state failures
  that cannot be resolved by rereading the PDF.
- Require every repair pass to return the complete extraction schema; invalid
  structured output may be retried but never bypasses validation.
- Defer another repair when the shared Apps Script runtime budget is nearly
  exhausted, preserving enough time to record a retryable file outcome.

## [0.4.1] - 2026-08-08 - Reliable single-file recovery entrypoint

### Added

- Add an owner-controlled single-file entrypoint that resolves an exact PDF
  filename in the configured intake folder before processing it.
- Reject missing, non-unique, and non-intake filename matches before any
  processing mutation.

### Fixed

- Validate both local entrypoint declarations and the exact uploaded Apps Script
  version before updating the owner-only API deployment.
- Infer an unprinted invoice billing frequency only from a complete billed
  period or verified independent prior invoices for the same supplier and
  supply. Unresolved or conflicting cadence remains blocking.
- Keep configured secondary-field diagnostics blocking and reserve
  `IMPORTED WITH WARNINGS` for retained imports whose electricity dashboard
  refresh failed. Existing narrow subscriber-identifier, tax-inclusion, and
  supplier-default exceptions remain unchanged.

## [0.4.0] - 2026-08-07 - Supply identity verification

### Added

- Store the expected account holder and service address in the metadata row of
  every configured supply sheet.
- Store the printed account holder and service address on every imported invoice
  row for historical traceability.
- Compare invoice identity using normalized holder, street, civic number, and
  city values, independently of supplier, contract number, or customer code.
- Add an idempotent owner-controlled migration for existing supply tabs.

### Changed

- A new supplier can import when the persistent holder and service address
  match; a missing baseline or mismatch remains `NEEDS REVIEW`.
- Preserve source-sheet charts during identity-field migration and rebuild
  electricity statistics only through the existing managed dashboard path.
- Preserve legacy formula-based electricity dashboards without adopting or
  rebuilding their user-owned charts.
- Discover the saved local Desktop OAuth client automatically and provide
  `make renew-clasp-auth` to renew isolated clasp authorization without a
  source deployment.

## [0.3.2] - 2026-08-01 - Reliable Apps Script deployment verification

### Fixed

- Wait and poll the Apps Script Deployments API after an accepted versioned
  deployment update, avoiding a false failure while metadata still reports the
  prior version. Identity, owner-only access, and entry-point mismatches remain
  fail-closed and are not retried.

## [0.3.1] - 2026-07-31 - Actionable failed-import reports

### Fixed

- Preserve a successfully extracted invoice snapshot when a later Drive or
  spreadsheet operation fails, and label it as available but not imported in
  the configured-recipient email report.
- Include the failed processing phase, extraction-reconciliation outcome,
  rollback state, and formula-total expected/observed values in error reports
  without adding invoice data to Cloud logs.
- Report every verification mismatch with its field and expected/observed
  values; failures without a comparison retain their stage, reason, and action.
- Treat `ID UTENTE` as a customer-code label for invoice ownership.
  A missing contract number or user ID alone no longer blocks an otherwise
  valid import; both identifiers must be unavailable to require identity review.
- Treat an otherwise reconciled note that line items include VAT as
  informational rather than a blocking extraction problem.
- Let detailed non-formula `sheet_values` cost entries override broad
  reconciliation fields, preserving spreadsheet formulas that aggregate the
  detailed invoice charges.
- Require Gemini to inspect every visible non-formula invoice field, including
  recurring-service unit, quantity, and unit cost, instead of returning only
  the broad reconciliation totals.
- Preserve identifiers and the two-character reference month as literal text
  in Sheets, even when their values contain digits only or the template cell
  previously had a numeric format.
- Ignore a reported missing secondary identifier when the other ownership
  identifier is present, while continuing to block invoices with neither a
  customer code nor a contract number.
- Apply the reviewed ILIAD Internet default of numeric `0.00` for absent
  `Spese d'incasso`/`Collection charges`, while preserving any printed amount.
- Preserve formula-backed identifier and month columns during invoice imports.
- Record the installer-owned supplier-profile template identity before creation
  and refuse to overwrite an existing template unless it is a known pristine
  installer template.
- Retain formula-safe literal text writes when applying text formatting to
  identifiers and supplier values.
- Require explicit evidence that an ILIAD collection charge is absent before
  applying the reviewed zero default; unreadable amounts remain blocking.
- Keep mixed extraction concerns blocking and reject duplicate normalized
  `sheet_values` before spreadsheet writes.
- Trust a supplier profile only when its exact front-matter metadata declares
  the approved status and supplier, never because the body contains matching
  text.
- Keep comma- or conjunction-separated mixed extraction problems blocking,
  rather than suppressing them as one informational note.
- Label non-monetary verification discrepancies as numbers without an `EUR`
  suffix or money tolerance.
- Journal the supplier-profile workspace folders before creation and refuse to
  adopt same-named operator folders without exact managed ownership state.
- Keep the reconciled invoice total authoritative when a supplementary
  `sheet_values` entry conflicts with it.
- Preserve `false` boolean values in failed-import discrepancy reports.
- Keep an explicit uncertainty about whether VAT is included blocking even if
  the extracted numeric totals happen to reconcile.
- Fail closed when an installer-managed supplier-profile template was renamed
  or moved, preserving the recorded resource identity rather than replacing it.
- Recognize the Italian `Codice contratto` label as an optional ownership
  identifier when a customer code is present, while preserving VAT ambiguities
  in both grammatical genders as blocking conditions.
- Include every detected spreadsheet, formula, total, and source-link mismatch
  in a failed-import report instead of stopping at the first discrepancy.
- Persist a successful outcome before generating optional report links, and
  recognize Italian contract-code labels under either installation locale.
- Reject incomplete supplier-profile workspace state and include nonfatal
  operator links before serializing the durable notification body.

## [0.3.0] - 2026-07-29 - Electricity dashboard and localized imports

### Added

- Electricity-consumption dashboards with monthly F1/F2/F3 comparisons by
  year, annual band totals, localized English and Italian labels, and preserved
  user-adjusted managed-chart geometry.
- F1, F2, and F3 consumption and unit-cost columns for electricity sheets.

### Changed

- Preserve the complete F1/F2/F3 consumption detail reported on electricity
  invoices, including monoraria contracts with the same unit price in each
  band.
- Identify customer and contract values from their localized invoice labels
  instead of relying on the spreadsheet locale or English field names.

### Fixed

- Keep Energygas `CL...` customer codes out of contract-number fields.
- Validate dashboard source headers and supported capacity before creating
  derived sheets or charts, avoiding partial presentation state.
- Protect technical-sheet ownership, retain managed-chart source ranges, and
  refresh dashboard year series when a newly imported electricity invoice adds
  a year not already represented in the comparison data.
- Roll back corrected pre-existing invoice rows, including their formulas,
  source link, and original position, when a later import mutation fails.
- Reject dashboard refreshes that exceed source or year capacity, and preserve
  existing managed charts if replacement chart insertion fails.
- Roll back a newly inserted invoice row if its dashboard refresh fails, and
  restore reimported strings as literal text during rollback.
- Restrict preserved custom chart ranges to each chart's reserved technical
  data block.
- Apply and read back the corresponding installation-specific Drive runtime
  policy, preserving its local routing rules.
- Force dashboard regeneration after a restored invoice row, preserve advanced
  managed-chart formatting, and expand a custom chart range only on a new-year
  refresh.
- Rebuild electricity statistics after replacement imports and journal recovery,
  normalize reported F1/F2/F3 quantities to numeric kWh values, retain the
  correct Energygas customer code, and skip dashboard work for other supplies.
- Reject ambiguous single-separator F1/F2/F3 quantities and rebuild the
  dashboard after rolling back a failed newly inserted electricity invoice.
- Normalize unambiguous repeated-separator F1/F2/F3 quantities without
  rejecting large electricity consumption values.
- Reject electricity imports when an installed dashboard's required source
  headers are missing or have been renamed.
- Reject imports when a visible electricity dashboard survives without its
  managed technical sheet, instead of leaving broken charts stale.
- Reject dashboard pairs with an unmanaged technical sheet and preserve
  separately selected category and series chart ranges as years expand.
- Reject installer reruns against a damaged existing dashboard source and
  refresh electricity statistics after journal recovery deletes an inserted row.
- Preserve existing technical dashboard data across refresh failures and extend
  a user-shortened all-bands range as electricity invoice rows are added.
- Allocate the complete temporary technical-data backup and retain managed
  chart font-size customization during refresh.
- Prevent dashboard aliases to every configured supply tab and clean up a
  temporary technical backup if snapshot creation fails.
- Expand accepted legacy technical grids before snapshotting them for refresh.
- Restore each managed chart's pre-import data range when a later invoice
  mutation rolls back, so a failed import cannot widen a user-shortened view.
- Continue cleaning up a newly created dashboard when deletion of its technical
  sheet fails, and report every incomplete cleanup with the original failure.
- Recognize every Energygas `CL`-prefixed identifier as a customer code,
  including values with separators after the prefix.
- Reserve temporary backup capacity before expanding an existing technical
  dashboard sheet, leaving no grid or ownership mutation when preflight fails.
- Protect template-derived calculated columns even if a particular imported row
  is missing its formula, and aggregate electricity by the same issue-date year
  fallback used for dashboard year discovery.
- Apply the same numeric-or-issue-date fallback to monthly aggregation, retain
  pre-import chart ranges in mutation journals for crash recovery, and reject
  technical dashboard tabs that alias any configured supply source.
- Reconcile orphaned temporary technical-data snapshots before dashboard
  preflight, and reject out-of-range numeric year or month metadata before
  falling back to the issue date.
- Require a dedicated ownership marker before deleting an interrupted
  technical-data snapshot, protecting similarly named user sheets.
- Run installer spreadsheet and dashboard initialization under the shared
  catalog lifecycle lock to avoid races with active processing runs.
- Record successful source-row rollback before refreshing the dashboard, so
  journal recovery retries only the pending dashboard rebuild after a failure.
- Record every successful compensating row deletion before a dashboard refresh,
  and preserve the managed chart option for plotting null values.

## [0.2.0] - 2026-07-23 - Gemini 3.6 Flash

### Changed

- Use the stable `gemini-3.6-flash` model by default for Gemini Developer API
  and Vertex AI fallback, with explicit medium thinking and the existing
  8,192-token extraction response budget.

## [0.1.1] - 2026-07-19

### Fixed

- Reconcile managed triggers by removing duplicates and adding only missing
  schedules, without replacing healthy triggers.
- Report managed trigger counts and wait for active catalog processing before
  trigger reconciliation.

## [0.1.0] - 2026-07-18

### Added

#### Configurable installation time zone

- IANA time-zone configuration in `config.local.json`, defaulting to
  `Europe/Rome`, with runtime database validation and temporary
  `GDUC_TIME_ZONE` overrides.
- Explicit `--reconfigure-time-zone` installer mode that keeps installer state,
  spreadsheet settings, and `AUTOMATION_CONFIG_JSON` synchronized without
  reusing deleted bootstrap credentials or changing operational automation.
- Guarded Apps Script pushes that restore the tracked manifest after success,
  failure, or handled interruption, plus isolated integration coverage for
  push and remote rollback failures.
- Live-baseline maintenance transactions that pause catalog processing during
  reconfiguration and preserve installed remote source files while changing
  only the manifest timezone.
- Backward-compatible migration of pre-timezone runtime configuration from the
  existing spreadsheet timezone, without interrupting scheduled processing.

#### Deployment automation

- Pull-request validation with `make check` before merging into `main`.
- Automatic Apps Script source deployment when an approved pull request updates
  protected `main`, with serialized execution, stale-run detection, and target
  verification before mutation.
- Project HEAD updates for installable triggers plus numbered Apps Script
  versions labelled with the merged commit SHA and updates to the stable,
  owner-only API executable deployment.
- Preservation of the installation-specific Apps Script time zone during source
  upload without recreating triggers, Script Properties, or Google resources.
- Production GitHub Actions concurrency control and isolated deployment secrets
  documented in the deployment guide.
- Apps Script Deployments API validation of deployment identity and the
  owner-only `EXECUTION_API` entry point before source upload, followed by
  post-update version and entry-point preservation checks.
- Fail-closed installer handling for missing or incompatible API deployments,
  without automatic deletion, state clearing, or replacement.
- Pre-upload installer verification of existing deployment identity, exact
  manifest, and owner-only entry point, with creation-marker reconciliation and
  immediate persistence of a newly created deployment ID so retries do not
  duplicate it or split project HEAD from the numbered executable.
- OAuth-safe deployment inspection with explicit diagnostics for missing
  authorization and Apps Script API status failures, without credential data in
  command arguments or logs.

#### Development workflow

- Project guidance that distinguishes coding-agent instructions from the live
  Drive runtime policy and requires reviewed runtime-policy improvements to be
  applied and verified separately.
- CI and deployment validation pinned to checksum-verified ShellCheck 0.11.0,
  matching the local all-severity shell gate and avoiding runner package drift.

#### Utility document automation

- Direct-root PDF intake with strict exclusion of folders, nested files,
  non-PDF files, hidden files, and the Drive policy file.
- Daily intake scanning plus create, move, and content-change events using
  Google Workspace Events, Pub/Sub, and a 15-minute Apps Script poller.
- Installation-specific Pub/Sub topics and subscriptions, event-subscription
  maximum-TTL patch renewal, long-running operation polling, live topology
  validation, missing-subscription self-healing, and controlled transport
  repair.
- Strict script-scoped Pub/Sub resource identity across provision, repair, and
  renewal, with mismatched stored names rejected instead of overwritten or
  accepted as a compatibility transport.
- Script-scoped Pub/Sub identity validation before every event pull,
  acknowledgement lease change, or acknowledgement, with safe no-op behavior
  when the transport is entirely absent.
- Recovery from the explicit Workspace Events
  `SUBSCRIPTION_ACCESS_DENIED` terminal signal while unrelated `403` failures
  continue to fail closed for operator review.
- Maximum-duration Workspace Events creation by omitting `ttl`, avoiding a
  live API interpretation of `"0s"` as an already-expired subscription while
  retaining the documented zero-TTL patch for renewal.
- One-message pulls with a five-minute acknowledgement lease and acknowledgement
  only after durable processing state.
- Shared processing and lifecycle locks plus durable per-file processing
  leases and outcome fingerprints to prevent concurrent work and redundant AI
  requests.
- Manual single-file processing for controlled validation and recovery.
- Early target validation and target-scoped journal recovery for manual
  single-file processing, without recovering unrelated files.

#### Gemini extraction

- Gemini Developer API and Vertex AI backends with configurable model and
  Vertex location.
- Optional automatic Vertex AI fallback for one hour after verified Gemini
  Developer API daily-quota exhaustion or depleted prepayment credits, while
  generic short-lived rate limits remain on the primary backend.
- One normal generation request per eligible PDF, one bounded retry for
  transient network, `408`, `429`, and selected `5xx` failures, and no backend
  switch for generic quota errors.
- PDF extraction into a strict JSON contract constrained by the configured
  per-supply spreadsheet headers and Drive policy.
- Provider-enforced JSON Schema output for both Gemini Developer API and
  Vertex AI, preventing trailing model text from invalidating an otherwise
  successful extraction response.
- Boolean custom-sheet values preserved consistently across structured-output
  schema, extraction validation, spreadsheet writes, and result verification.
- Gemini 3.5 Flash extraction with medium thinking, an 8,192-token response
  budget, and explicit incomplete-response detection.
- Provider usage logging for prompt, response, thinking, and total tokens,
  finish reason, and an operational Vertex AI cost estimate.
- Non-generative installer validation of Gemini API keys, models, projects,
  and Vertex locations.

#### Classification and safety

- A trusted, size-limited `AGENTS.md` policy loaded from the Drive intake
  folder for every eligible document run.
- Explicit prompt-injection boundaries that treat PDF text, OCR, metadata, and
  links only as untrusted data.
- Configurable supply categories, suppliers, aliases, service-address rules,
  missing-address behavior, destination templates, sheet mappings, and
  billing-frequency overrides.
- Canonical handling for invoices, contracts, reports, import destinations,
  and archive-only destinations.
- Validation of required extraction fields, service-address decisions, and
  invoice total reconciliation before any mutation.
- SHA-256 duplicate detection combined with supplier, identifier, and issue
  date checks across Drive and the spreadsheet.
- Collision-safe canonical filenames, normalized configuration-identity
  validation, and destination-folder verification.
- Per-file mutation journals and provenance-checked compensation for
  interrupted Sheet, rename, and move operations.

#### Drive, Sheets, and email

- Canonical PDF renaming, destination-folder creation, verified moves, and
  fallback paths for previously unknown but certain suppliers.
- Archive-only document handling without spreadsheet mutation.
- Chronological invoice-row insertion into localized Google Sheets tabs.
- Separate contract-number and customer-code extraction and spreadsheet fields;
  the two values are never substituted for one another.
- Preservation of existing formulas, styles, column structure, and date and
  currency formats when inserting rows.
- Post-write verification that accepts Google Sheets' numeric coercion only
  for the two-digit reference-month field while keeping identifiers strict.
- Literal writes for all untrusted text, with duplicate normalized headers and
  formula-backed columns rejected.
- Root-relative source-file hyperlinks plus post-write verification of invoice
  data, formulas, and Drive links.
- Localized per-file email reports for imported, archived, duplicate,
  needs-review, and error outcomes.
- Application version in every per-file email report, structured log event,
  and setup-status response.
- Single-line normalization of untrusted report fields to prevent filenames or
  extracted narrative text from spoofing additional email labels.
- Durable email outbox with per-item, per-email, and total Script Properties
  storage bounds, retry on a later run, and suppression when there are no new
  or pending outcomes.

#### Configuration and localization

- Private Script Properties for credentials, Drive and Sheet identifiers,
  runtime selection, automation rules, and event-transport state.
- Public `config.example.json` and private ignored `config.local.json`
  workflow.
- Preflight and runtime enforcement of a safe 8 KiB automation-configuration
  ceiling below the Apps Script per-property quota.
- Separate English and Italian localization files for report labels, document
  labels, spreadsheet locale metadata, headers, and header aliases.
- Generic public `AGENTS.example.md` template, installed as Drive
  `AGENTS.md` while preserving an existing valid policy.

#### Installer and lifecycle

- A self-documenting Make interface whose default target prints help.
- Interactive, non-interactive, resumable, debug, preflight, and local-reset
  installer modes.
- Validation of Bash, Node.js, `npx`, `jq`, `gcloud`, `clasp`, billing access,
  Cloud project access, and account-level Apps Script API access.
- Google Cloud project creation or reuse, billing linkage, and selective API
  enablement for the chosen Gemini runtime.
- Standalone Apps Script project creation outside the checkout, source
  staging, manifest time-zone configuration, and owner-only API deployment.
- Spreadsheet creation or adoption, localized tab initialization, Drive
  policy creation, destination-folder creation, Script Properties, Pub/Sub,
  Workspace Events, and trigger provisioning.
- Idempotent placement repair for installer-created spreadsheets and
  fail-closed locale/time-zone checks for populated user-supplied workbooks.
- Complete private bootstrap transfer through an installation-specific,
  labeled, temporary Secret Manager resource without exposing private values
  in process arguments or installer state.
- Temporary least-privilege Secret Manager access, credential replacement on
  retry, rejected-credential cleanup, and cleanup after successful
  installation.
- Canonical and ownership-checked installer state paths with symlink
  protection, a restrictive process creation mask, a portable cross-process
  lock, atomic state writes, resumable phases, state-version validation, and
  safe local reset.
- Separate owner-only `clasp` authorization profiles for management and
  runtime bootstrap, with permission repair and cleanup on success or reset.
- Separate consent before changing billing on a reused Cloud project.
- Durable OAuth audience guidance for Workspace and personal Google accounts.
- Final validation of Pub/Sub topology, publisher IAM, Workspace event state,
  Script Properties, spreadsheet structure, and Apps Script triggers.
- Installer validation that reuses the runtime's bounded header-row detection,
  allowing existing spreadsheets with a title row above their real headers.

#### Operations and quality

- Structured Cloud Logging for trigger receipt, scan scope, per-file
  processing, Gemini requests and usage, email delivery, and run completion.
- Setup-status reporting that excludes credentials.
- CLI-first installation, configuration, operations, troubleshooting, cost,
  and controlled-validation documentation.
- Horizontal Mermaid flowcharts and operational use-case tables.
- ShellCheck, Markdownlint, Bash syntax, Apps Script syntax, installer helper,
  private bootstrap, Drive event topology, runtime safety, configuration
  collision, JSON, and localization contract tests.
- MIT license and repository publication guidance that keeps private mappings,
  configuration, installer state, and credentials out of Git.
