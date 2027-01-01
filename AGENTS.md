# Google Drive Utilities Cataloger Instructions

## Start work

- Branch each application version from `main`. Carry relevant uncommitted
  `TODO` and `AGENTS` changes from the main checkout. Preserve other pending
  work and concurrent edits.
- Use this repository's `AGENTS.md` for development. Apps Script and Vertex AI
  read a separate runtime `AGENTS.md` in the configured Drive intake folder.
  Locate it through the utilities spreadsheet. Resolve the configured folder
  instead of hard-coding `Forniture`.
- When creating or updating `AGENTS.example.md`, apply the corresponding
  reviewed policy change separately in Drive. Do the same when implementation
  or testing reveals a runtime rule that would improve classification,
  extraction, safety or import behavior. Verify the live copy and record
  evidence in tests or operations docs. Keep source deployment independent
  of live policy updates.
- Before implementation, define a finite acceptance matrix covering
  extensibility and configuration boundaries. Test supplier renaming, future
  model discovery and reasoning, and unknown-supplier profile creation
  independently of template installation.

## Release and deploy

- Keep `CONFIG.APP_VERSION`, changelog, setup status, structured logs and
  per-file reports aligned. Validate the pending version through debugging
  and deployment iterations. Bump only at an authorized release boundary.
  Track Apps Script artifact numbers separately.
- Create `clasp` projects outside the checkout. Move only required local
  configuration into it. Keep generated `.clasp.json` private.
- Before automated `clasp push`, verify the deployment ID belongs to the
  target script and preserve installation-specific manifest values. GitHub
  Actions uses isolated `CLASP_AUTH_JSON` to push HEAD and update the
  owner-only versioned API deployment.
- Isolate temporary tracked manifest edits in a subshell. Validate a backup
  before editing, restore on `EXIT` and signals, and clean up allocation
  failures before trap setup. Resume independently of worktree edits.
  Test successful and failed pushes and handled interruptions.
- Before moving the API deployment, inspect the exact uploaded version for
  every required top-level entrypoint. After acceptance, poll metadata with
  bounded read-only retries solely for the identity-verified preflight
  version. Accept the target. Stop on other versions, authorization,
  identity, transport or entrypoint errors. Test exact reads and waits
  for both retryable and terminal outcomes.
- Verify CI, deployed artifact and runtime version separately. Remote manual
  Execution API workflows require an isolated owner-only profile, target
  validation and credential-free reporting of the exact function and result.
- Triggers run project HEAD. Triggers and editor runs use owner authorization.
  Keep daily processing and overload retries independent of GitHub and CI
  secrets. Manage triggers outside the Execution API, which cannot create or
  remove them. In the editor, open `UtilitiesCataloging.gs` to see
  `runDailyUtilitiesCataloging`, `retryFailedUtilitiesCataloging` and
  `processDueGeminiOverloadRetries` in the file-specific selector.

## Authenticate and configure

- Before OAuth recovery, check executable startup, linked libraries and
  subprocess PATH. Verify client, account, scopes, token validity and API
  enablement separately. Probe each required service with a minimal supported
  operation.
- Keep installer authorization separate from global `clasp`. Pass `clasp -A`
  the exact `.clasprc.json` file and test actual CLI arguments. Route every
  installer and CI `clasp --json` deployment list, creation and inspection
  through the shared authorization helper. Test each path before mutation.
  Surface actionable `invalid_grant` guidance while keeping provider stderr private.
- On `invalid_grant`, run `make renew-clasp-auth`. Rebuild the isolated
  profile from the saved Desktop client at
  `$XDG_CONFIG_HOME/gduc/ci-deployment-oauth.json` or
  `$HOME/.config/gduc/ci-deployment-oauth.json`. Request a download only if
  missing or invalid. Validate the stored owner-only deployment before
  source mutation. For stateless recovery require an exact legacy local auth
  profile and exactly one configured owner-only deployment.
- Stream secrets via stdin where possible. Allocate and register credential
  files in the parent shell for cleanup. Send all private bootstrap data
  through temporary Secret Manager handoff only, outside arguments and state.
- Give settings-only changes a narrow runtime contract independent of deleted
  bootstrap secrets. Preserve credentials, triggers, transport and processing
  state unless explicitly requested otherwise.
- Bind rotation to the installed project and change only the credential.
  Preserve model, backend, paid fallback consent and cooldown. Test mismatched
  projects before any provider call or write.

## Process events and provider calls

- Document polling cadence, Pub/Sub data volume and trigger quota and latency
  separately. Budget shorter intervals against measured idle executions and
  daily Apps Script trigger runtime.
- Serialize all processing entrypoints with the shared processing lock and
  trigger or transport mutations with the lifecycle lock. Before every pull
  or acknowledgement verify the complete script-scoped topic/subscription
  pair. Allow both absent as an unconfigured no-op where appropriate.
  Reject partial or mismatched state.
- Trigger metadata omits cadence. Persist each managed trigger's canonical
  desired schedule. Preserve matching and legacy triggers, replacing only
  changed recorded schedules. Test fresh install, legacy migration, unchanged
  reconciliation, changes and replacement cleanup failure.
- Use event file IDs and durable per-file outcomes before AI calls.
  Never rescan and reprocess the whole intake folder for each event.
  Reserve retries of unchanged failures for scheduled fallback. Log concise
  structured receipt, lock outcome, scan scope, file and notification results
  and completion. Exclude credentials, recipients, filenames, document text
  and extracted values.
- Count quota-limited calls at outbound request time. Track provider tokens
  separately from versioned cost estimates. Use Cloud Billing for accounting.
  For Gemini models without verified Vertex prices retain tokens and omit
  estimates. Test both pricing and caller event payloads.
- Use provider and family capabilities for version and fallback decisions.
  Verify inference separately from metadata discovery with a bounded minimal
  generation probe when needed. Compare credential identity, endpoint,
  payload and observation time before correlating failures.
- Set and test explicit thinking and response budgets for structured output
  from thinking models. Log the finish reason without document data.
  Require explicit terminal success such as `STOP`.
- For overload beyond one execution, persist per-file due state and use a
  managed trigger for due items only. Avoid long `Utilities.sleep` retries.
  Require schedule exhaustion before paid overload fallback. Test exact
  request counts.
- Classify automatic paid fallback only from explicit provider-specific
  terminal quota or credit signals. Reject HTTP status or documentation URLs
  alone. Test transient limits and paid-backend responses as negatives.
- Carry one absolute deadline across public entrypoints and provider calls.
  Reserve time before scheduled mutations. Persist interrupted rounds, next
  model cursor and canonical reason against the file fingerprint. Reset on
  fingerprint change. Count only complete rounds. Test interruptions before
  and during each external-call sequence.

## Classify, extract and repair

- Discard irrelevant evidence before checking identity, provenance or trust.
  Carry one canonical classification through admission, guards and visible
  status. Assess the whole PDF. A clear fiscal invoice takes precedence over
  cover notices, regulations, annexes and embedded reports. Block only on
  uncertainty that prevents safe import.
- Before automatic report archival, define both an explicit destination
  and trusted report-specific date semantics in the runtime policy. Keep both
  independent of invoice rules and address routing. Test undated reports and destination selection.
- Corroborate configured street, civic number and city against address evidence
  before address routing. Normalize qualifiers only in their verified position.
  Preserve street-name, civic-suffix and city tokens.
- Keep supplier reading and allocation rules in approved profiles. Use generic
  schemas and monetary checks across suppliers. In prompts aggregate repeated
  costs only within the printed parent section. Exclude subordinate `di cui`
  rows and test identical labels in different sections.
- Allow optional omissions only after core monetary reconciliation and
  explicit absence or non-applicability. Block ambiguous, unreadable,
  inconsistent or mismatched evidence. Normalize an exact numeric string
  for a reviewed supplier default only in its target field after explicit absence.
- Match entire localized diagnostics with bounded tables. Test grammatical
  wrappers and word order, ambiguity and mismatch vetoes, and conflicting
  sentences after recognized prefixes through the final validator.
- Check every non-overridden cadence, including printed cadence, against
  configuration, period and verified history. Block historical ties and
  essential uncertainty. Reopen cadence, role and period provenance together.
- Cache only explicitly complete `available` history. Re-read missing,
  incomplete, limited, unavailable or unknown evidence. Test recovery to
  complete history.
- Retry only explicitly document-correctable failures with structured stage,
  code and affected fields. Preserve only validated fields. Reopen conflicting
  monetary and period evidence. Cross-check linked quantity, selling rate and
  cost using source evidence only.
- Bound targeted repairs. Keep the last sanitized schema-valid extraction
  across malformed responses. On timeout retain bounded sanitized validation
  context alongside it and keep the import blocked. Measure preparation and
  provider latency separately. Test maximum calls and exhaustion without mutation.
- Pair extraction fixtures with the affected real-document acceptance result.
  On failure keep repair open and privately record attempts, model, issue code,
  relevant components and validator arithmetic. Repeat full gates after
  relevant changes.

## Recover and verify imports

- Before declaring a missed import or proposing deletion of an unrenamed
  supplier copy, correlate file ID and checksum with sheet links, report
  identities and project creation dates. Distinguish separate originals from
  normalized imports. Creation time alone cannot establish folder arrival.
  Require explicit deletion authority.
- For [source-verified recovery](docs/INVOICE_CONTRACTS.md#source-verified-recovery),
  keep drafts and manifests outside the repository. Require owner review, local verification of the exact
  hashed bytes, complete identifiers and distinct printed occurrences for
  signed components. Preview first. Recheck hash, approved profile, route,
  duplicates and ordinary validation under lock. Preserve rollback and
  existing rows. Keep this path model-free.
- After an authorized live recovery verify one correct row, signed components,
  total, source link, final Drive identity, name and location, and success report.

## Write and migrate Sheets

- Reject normalized duplicate headers. Preserve formula-backed columns.
  Write untrusted text as literal rich text. Copy template formulas with
  range-level formula paste to adjust relative references.
- Use declared field types. Normalize reviewed localized rates with units only
  in numeric unit-cost fields. Preserve identifier text. Reject ambiguous prose.
  Verify cell type and displayed value through writes, including supplementary
  leading-zero IDs and ambiguous quantity grouping. Formatting alone cannot
  establish type.
- Match localized sentinels per field. Derive formula-backed presentation
  from displayed values. Test locale changes and partial-field sentinels.
- Share canonical identity precedence between writes and verification.
  Supplementary `sheet_values` cannot override imported identity. Before
  structural migration journaling or mutation, reject identity headers in
  reserved marker columns and exercise the full header recovery boundary.
- For first-invoice bootstrap, reject legacy row-one headers and partial or
  formula-backed sheets before calculating metadata coordinates. Require
  verified metadata row, literal formula-free controls and pristine empty
  data area before writes.
- Before migration approval inventory native formulas and dependencies.
  Resolve shared-formula followers in XLSX exports. Replay the full proposal
  on an isolated workbook and compare effective results and formats. Obtain
  fresh approval for expanded scope.
- For scalar-to-range changes trace every consumer and fallback. Reject
  missing endpoints before mutation. Test write, readback and actual formulas
  across years and differing service and invoice years. Require separate evidence
  for monthly allocation beyond range labels. Exclude multi-month and cross-year
  quantities from finer comparisons, explain exclusions, preserve schema
  anchors and keep historical corrections preview-only.

## Journal mutations and rollback

- Validate existing targets before changing project source or state. Journal
  planned ownership before creating remote resources, including temporary
  and backup resources. Persist created identity before metadata, validation
  or other fallible steps. Adopt planned-only candidates on resume solely
  under an exact pristine staging contract. Reject stale, malformed, mismatched
  or user-owned candidates. A generated name alone cannot establish ownership.
- Exercise recovery at provider write, local draft, identity marker and
  downloaded baseline. Reconcile acknowledged writes without repeating them and
  prove an ordinary edit works on the recovered baseline.
- Journal before changing Sheets or Drive. Persist each successful row insert,
  replacement, move, rename or deletion before refresh or another external
  change. Repeat completed fields in fallback writes. Resume at the checkpoint
  even if the old resource is gone. Separate mutation, checkpoint and refresh
  errors. Record completion only after confirmed mutation success.
- Journal prior and importer-written control values. Restore only on exact
  sheet, coordinates and unchanged importer contents. Preserve later edits.
  Snapshot and restore replacement-row number formats, values and formulas.
  Test rollback after temporary formatting changes with identifier presentation.
- Persist per-file outcome and email body before clearing the journal.
  Recover journals before sending pending reports. For downstream failures
  after validation, send the configured recipient a labeled non-imported
  snapshot, failure stage and rollback status based on remaining recoverable
  mutations. Test complete, incomplete and recovery-failure reports.

## Refresh dashboards and charts

- Validate all source headers and capacity before creating derived artifacts.
  Leave no partial state. Before clearing or reusing technical sheets reject
  source aliases and require a managed marker or exact legacy contract
  independently of the displayed name.
- Leave unmanaged charts untouched. For title-identified managed charts record
  position, dimensions, title, source ranges and formatting before rebuilding.
  Restore user presentation and keep adjusted ranges within the reserved
  data block. Refresh affected formulas and series when dimensions grow.
- Preserve chart options, type, geometry, merge strategy, header count,
  hidden-dimension strategy, null interpolation and transposition. Explicit
  owner-authorized adoption also preserves chart identity and source formats.
  Test customized charts through refresh, rollback and journal recovery.
  Exercise compressed journal limits and recovery with representative payloads.
- Verify API readback, runtime wiring and rendered output independently across
  years and custom presentations. Check representative formulas for errors
  in the destination locale. Render charts after writing or hiding source
  ranges. Assert a terminal point in the final billed month and no synthetic point
  in the following month. Preserve ambiguous historical totals without inventing
  per-period values.
- Keep derived refresh pending while source journals remain open. When a
  verified import treats dashboard or formula refresh failure as non-blocking,
  persist a redacted retry marker. Consume it on every scheduled recovery
  path without reprocessing PDFs. Clear only after successful scheduled or
  normal refresh.
