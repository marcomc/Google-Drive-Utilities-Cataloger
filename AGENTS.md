# Google Drive Utilities Cataloger Instructions

## Version branch workflow

- Start each application version on a new dedicated branch from `main`.
- Carry relevant uncommitted `TODO` and `AGENTS` updates from the main checkout
  into that branch, preserving other pending work and concurrent activity.

## Runtime policy synchronization

- Treat the repository `AGENTS.md` as development guidance for the coding
  agent, and treat the separate `AGENTS.md` in the configured Google Drive
  intake folder as the runtime policy read by the Apps Script and Vertex AI.
- Whenever `AGENTS.example.md` is created or updated, apply the corresponding
  reviewed policy change to the live `AGENTS.md` in the Drive folder that
  contains the user's configured utilities spreadsheet. The folder name is
  installation-specific and must not be hard-coded as `Forniture`.
- Never assume that updating this repository file updates the live Drive policy.
  When testing the application or implementing a change reveals a rule that
  should improve runtime classification, extraction, safety, or import
  behavior, apply the corresponding reviewed change to the live Drive
  `AGENTS.md` as a separate operational update.
- Verify the live Drive copy after updating it and record the policy change in
  the relevant test evidence or operational documentation. Do not overwrite
  the live policy automatically during source deployment.

## Apps Script Event Processing

- Keep polling cadence, Pub/Sub message data volume, and Apps Script trigger
  quota/latency costs distinct in architecture and operational documentation.
- Budget long-poll schedules from measured idle execution time and the Apps
  Script daily trigger-runtime quota before reducing the polling interval.
- Create `clasp` projects outside the source checkout. Move only the required
  local configuration into the repository, and do not publish generated
  `.clasp.json` files.
- Before an automated `clasp push`, verify that the configured deployment ID
  belongs to the target script, preserve installation-specific manifest values,
  and distinguish project HEAD used by installable triggers from the versioned
  API executable deployment.
- After a versioned Apps Script deployment update, retry only an identity-valid
  read that reports the exact version observed at preflight. Treat a different
  version, authorization, transport, identity, and entry-point failures as
  terminal, and test exact post-update read and wait counts for retryable and
  terminal paths.
- After uploading an Apps Script version, inspect that exact version's content
  for every required top-level entrypoint before moving the owner-only API
  deployment; a local source or syntax check cannot prove the deployed artifact
  exposes the function.
- Do not use Apps Script Execution API calls to create or remove installable
  triggers: that API cannot manage triggers, and existing installable triggers
  execute the project HEAD rather than the API executable's pinned version.
- When an installer must temporarily modify a tracked manifest before a remote
  push, isolate the mutation in a subshell: create and validate the backup
  before mutation, restore it with an `EXIT` and signal trap, and clean up
  allocation failures before the trap exists. Test successful pushes, failed
  pushes, and handled interruptions, and never depend on a dirty worktree to
  preserve installation-specific settings across resume.
- A settings-only reconfiguration must not reuse an installation bootstrap
  secret after that temporary secret has been deleted. Use a narrow explicit
  runtime contract and preserve existing credentials, triggers, transport, and
  processing state unless the user explicitly requests those changes.
- Emit concise, structured progress logs for trigger receipt, lock outcome,
  scan scope, per-file result, notification result, and run completion. Do not
  log credentials, recipients, filenames, document text, or extracted values.
- Count quota-limited model calls at the outbound request boundary, not from
  trigger executions. Record provider token usage separately from versioned
  cost estimates, and keep Cloud Billing as the accounting source of truth.
- When a Gemini model has no verified Vertex price table, keep provider token
  counts in usage telemetry but omit cost-estimate fields; test the caller-level
  event payload as well as the pricing helper.
- Treat successful provider metadata discovery as distinct from generation
  readiness. Use a bounded minimal generation probe when inference availability
  matters, and compare credential identity, endpoint, payload, and observation
  time before correlating failures from different requests.
- For structured output from thinking models, set and test explicit thinking
  and response budgets; log the finish reason without logging document data,
  and fail closed unless the provider explicitly reports a successful terminal
  reason such as `STOP`.
- Do not authorize address-derived routing from extracted fields alone:
  corroborate the configured street, civic number, and city against address
  evidence. During state-less OAuth recovery, adopt only an exact legacy local
  auth profile and exactly one owner-only configured deployment; fail closed
  on ambiguity.
- Treat optional invoice-field problems as non-blocking only when the core
  monetary reconciliation passes and the problem explicitly states absence or
  non-applicability. Ambiguous, unreadable, inconsistent, or mismatched values
  remain blocking; a tied historical cadence must fail closed rather than pick
  an arbitrary frequency.
- Require every non-overridden cadence candidate, including printed cadence,
  to pass the same configured, period, and verified-history admission check.
  When repairing it, reopen cadence, role, and period provenance together;
  essential uncertainty remains blocking.
- For reviewed supplier defaults, normalize a provider's exact numeric string
  representation only in the target field and only after explicit absence
  evidence; unreadable or ambiguous evidence remains blocking.
- In validator-guided repair, preserve only fields that passed their relevant
  validation. Reopen conflicting monetary or period evidence and cross-check
  linked quantity, selling-rate, and cost values without inventing a
  replacement.
- At the model-to-sheet boundary, enforce each field's type contract: normalize
  reviewed unit-suffixed localized rates only in numeric unit-cost fields,
  preserve identifier text, reject ambiguous prose, and verify the resulting
  Sheets cell type as well as its displayed value. Never infer a field type
  from cell formatting alone; cover supplementary leading-zero identifiers
  and ambiguous quantity grouping through writes and verification.
- Keep a classification decision canonical from admission through every
  downstream guard and final user-visible status. Discard evidence that cannot
  contribute to a decision before evaluating its identity, provenance, or trust
  predicates.
- Use event payload file identifiers and durable per-file outcome state before
  invoking quota-limited AI APIs. Do not rescan and reprocess an entire intake
  folder for each event; retry unchanged failures only through the scheduled
  fallback path.
- When provider overload recovery exceeds one Apps Script execution budget,
  persist per-file due state and process only due items from a managed trigger;
  do not use long `Utilities.sleep` retries. Permit paid provider fallback only
  after the configured retry schedule is exhausted, with exact request-count
  coverage.
- Persist interrupted provider fallback as a file-fingerprint-bound round,
  next-model cursor, and canonical reason. Carry one absolute deadline through
  provider calls, increment retries only after a completed round, reserve time
  before scheduled mutations, and reset stale progress when the fingerprint
  changes; test interruption before and during each external-call sequence.
- Exercise recovery at each durable synchronization boundary: provider write,
  local draft, identity marker, and downloaded baseline. After a failure that
  follows an acknowledged cloud write, reconcile without repeating that write,
  then prove the recovered baseline supports an ordinary edit.
- Validate the complete script-scoped Pub/Sub topic and subscription identity
  before every pull or acknowledgement. Treat an entirely absent pair as an
  unconfigured no-op where appropriate, and reject partial or mismatched state.
- Serialize every processing entry point with the shared processing lock and
  every trigger or transport mutation with the lifecycle lock.
- Because Apps Script trigger metadata does not expose its cadence, persist each
  managed trigger's canonical desired schedule. On reconciliation, preserve a
  matching or legacy trigger and replace only a changed recorded schedule; test
  fresh install, legacy baseline migration, unchanged reconciliation, schedule
  changes, and replacement cleanup failure.
- Write untrusted spreadsheet text as literal rich text. Reject normalized
  duplicate headers and never overwrite formula-backed columns.
- Treat spreadsheet charts as user-owned presentation state. Never recreate,
  move, resize, or reset unmanaged charts from code. When automation must
  regenerate one of its own title-identified charts, first record its position,
  dimensions, title, source range, and formatting; keep the chart bound to its
  reserved technical-data block and restore its user-adjusted presentation.
- Validate every required source header and capacity limit before creating a
  derived dashboard, helper sheet, chart, or other managed spreadsheet
  artifact. A missing prerequisite must leave no partial presentation state.
- Before clearing or reusing a derived technical sheet, reject a source-sheet
  alias and require a managed ownership marker or an exact legacy contract;
  never infer ownership from the displayed name alone. Derived charts must keep
  user-adjusted source ranges within their managed data block, and imported
  data that expands a derived dimension (such as a new year) must refresh the
  affected formulas and chart series.
- When inserting template rows, copy formulas with range-level formula paste so
  relative references adjust; do not replay source formula strings verbatim.
- Journal cross-service mutations before changing Sheets or Drive. Persist the
  per-file outcome and email body before clearing the journal; recover journals
  before sending pending reports.
- For rollback of user-facing spreadsheet controls, journal both prior and
  importer-written values. Restore only after exact sheet identity, coordinates,
  and current contents prove the importer state remains unchanged; otherwise
  fail closed and preserve later user edits.
- When a downstream import fails after validated extraction, preserve a labeled
  non-imported extraction snapshot, failure stage, and rollback status in the
  configured-recipient report without adding document data to Cloud logs.
  Derive rollback completion from the actual remaining recoverable mutations,
  and cover complete, incomplete, and recovery-failure report states.
- Treat every Sheets/Drive mutation as a state-machine boundary: persist a
  completed row insert, replacement, move, rename, or deletion before the next
  fallible refresh or external mutation. Fallback journal writes must repeat
  the completed-state fields, and recovery must resume from that checkpoint
  without requiring the old resource to still exist. Separate the mutation,
  checkpoint, and downstream refresh error phases; never mark a mutation
  complete from a catch block that also handles the mutation itself.
- For a replacement-row rollback, snapshot and restore the original cell number
  formats as well as values and formulas. Exercise a failed replacement after a
  temporary format change so identifiers retain their original presentation.
- When rebuilding managed charts, preserve public state beyond the chart
  options map, including source ranges, geometry, chart type, range merge
  strategy, header count, hidden-dimension strategy, null interpolation, and
  row/column transposition. Cover refresh, rollback, and journal-recovery paths
  with customized-chart regressions.
  Assert the final billed month has the terminal point and the next month has no
  synthetic value. Explicit owner-authorized adoption must also preserve chart
  identity and source cell formats. Verify API readback, runtime wiring, and
  rendered output as separate evidence; include cross-year ranges and custom
  presentation.
  Check representative formulas in the destination locale for errors, and render
  affected charts after writing or hiding source ranges.
  Preserve ambiguous historical aggregates without inventing per-period values,
  and keep derived refresh pending while source journals remain unresolved.
  Test compressed journal limits and recovery with representative chart payloads.
- Keep installer-owned `clasp` authorization isolated from the global profile.
  Pass `clasp -A` the exact `.clasprc.json` path, not its containing directory,
  and cover the real CLI argument shape in tests rather than only mocking the
  command name.
  Treat the saved Desktop OAuth client at
  `$XDG_CONFIG_HOME/gduc/ci-deployment-oauth.json` or
  `$HOME/.config/gduc/ci-deployment-oauth.json` as the canonical local recovery
  source. When `invalid_grant` occurs, run `make renew-clasp-auth`; it must
  recreate the isolated local profile from that client and validate the stored
  owner-only deployment before any source mutation. Do not assume an existing
  `.clasprc.json` is valid and do not ask for a new client download unless the
  canonical path is absent or invalid.
  Route every installer or CI `clasp --json` deployment list, creation, and
  inspection operation through the shared authorization-aware helper. Preserve
  the actionable `invalid_grant` remediation without relaying provider stderr,
  and test each path before it can mutate a deployment.
  Pass complete private bootstrap data through the temporary Secret Manager
  handoff, never through command arguments or installer state.
- Keep deployment and runtime authorization separate. GitHub Actions uses the
  isolated `CLASP_AUTH_JSON` profile to push source and update the owner-only
  versioned deployment; Apps Script triggers and editor executions use the
  installation owner's authorization and must continue to work when GitHub is
  unavailable. Do not require CI secrets for the daily run or overload retry.
  If a remote manual Execution API workflow is added, it must use an isolated
  owner-only profile, validate the target deployment first, and report the
  exact function and execution result without exposing credentials.
- In the Apps Script editor, treat the function selector as contextual to the
  currently open source file. Open `UtilitiesCataloging.gs` before selecting
  `runDailyUtilitiesCataloging`, `retryFailedUtilitiesCataloging`, or
  `processDueGeminiOverloadRetries`; their absence while another file is open
  is not evidence of a failed deployment or missing project entrypoint.
- Journal planned ownership before creating a remote resource, then persist its
  exact created identity before metadata, validation, or another fallible step
  so an interruption cannot strand or duplicate it. On resume, adopt a
  planned-only resource only through an exact pristine staging contract, and
  fail closed for stale, malformed, mismatched, or user-owned candidates.
  Apply the same contract to temporary and backup resources; a generated
  unique name is not an ownership marker.
  Validate existing mutation targets before changing project source or state.
- Keep `CONFIG.APP_VERSION`, the changelog release, setup status, structured
  logs, and per-file report version synchronized.
- Before OAuth recovery, verify the actual executable launches with its linked
  libraries and the subprocess has the intended PATH. Distinguish local runtime
  failure from authentication failure before changing credentials.
- Check the exact OAuth client, account, granted scopes, token validity and API
  service enablement separately. Prove each required service with a minimal
  supported operation; sign-in alone does not establish API readiness.
- Keep debugging and deployment iterations under the pending application
  release version. Apps Script deployment numbers identify deployment artifacts
  separately; increment the application version only at an authorized release
  boundary, and check the pending target in release validation.
- After an accepted Apps Script deployment update, verify metadata with a
  bounded read-only poll. Retry only the exact validated pre-update version;
  treat authorization, identity, entry-point, transport, and any other
  unexpected version as immediate failures, and test their exact read and wait
  counts.
- Classify automatic paid-backend fallback only from provider-specific,
  explicit terminal quota or credit signals. Never infer it from an HTTP status
  or documentation URL alone; retain negative tests for transient rate limits
  and responses from the paid backend.
- Classify mixed PDFs from the whole document. An unambiguous fiscal invoice
  takes precedence over cover notices, regulations, annexes, and embedded
  reports; reserve blocking problem output for uncertainties that prevent safe
  import.
- Before supporting automated report archival, define trusted report-specific
  date semantics and an explicit destination in the runtime policy; never
  infer either from invoice-only requirements or address routing. Cover reports
  without issue dates and their destination selection with fixtures.
- Do not allocate credential files inside command substitutions: subshell
  cleanup registrations do not reach the parent process. Stream secrets over
  stdin when possible; otherwise create and track temporary files in the
  parent shell.
- Before a structural spreadsheet migration journals or mutates state, reject
  identity headers in reserved marker columns and exercise the full supported
  header-recovery boundary. Keep canonical invoice-field precedence shared by
  writes and verification so supplementary `sheet_values` cannot replace
  imported identity fields.
  Inventory native formulas and downstream dependencies before presenting the
  migration for approval; resolve shared-formula followers in XLSX exports and
  replay the complete proposed mutation on an isolated workbook. Compare
  effective results and formats, and seek fresh approval for expanded scope.
  For scalar-to-range changes, trace every consumer and fallback; validate
  write/readback and actual formulas with cross-year periods and service years
  differing from invoice years, and reject missing endpoints before mutation.
  Never infer monthly allocation from range labels. Exclude multi-month and
  cross-year quantities from finer comparisons, explain exclusions, preserve
  schema anchors and keep historical corrections preview-only.
- When first-invoice identity bootstrap is supported, require a verified
  metadata row, literal formula-free controls, and a pristine no-data boundary
  before any write; legacy header-row-1 or partial/formula-backed sheets must
  fail closed before calculating metadata coordinates.
- In invoice-extraction prompts, aggregate repeated detailed cost labels only
  within their printed parent section; exclude subordinate `di cui` rows and
  same-named rows from other sections. Cover separate sections that reuse a
  label.
- When a verified import downgrades a derived dashboard or formula refresh
  failure, persist a redacted retry marker and ensure every scheduled recovery
  path consumes it without reprocessing PDFs. Retain the marker on failure and
  clear it only after a successful normal or scheduled refresh.
- Keep supplier reading and allocation knowledge in approved profiles and use
  provider/family capability rules instead of static version or fallback tables.
  Validate generic monetary evidence in the engine; avoid supplier-specific
  schema or validation branches. Include extensibility and configuration
  boundaries in the finite acceptance matrix before implementation. Test
  supplier renaming, future model discovery
  and reasoning, and unknown-supplier profile creation separately from template
  installation; a passing example alone does not prove architectural conformance.
- Require the affected real-document acceptance result alongside extraction
  fixtures. When it fails, retain a private diagnostic with attempt count, model,
  issue code, relevant components and validator arithmetic; keep the repair open
  and document values out of Cloud logs. Repeat full gates after relevant changes.
- For validator-guided model repair, default failures to non-repairable and
  require an explicit document-correctable classification with structured
  stage, code, and affected fields before retrying. Use one absolute deadline
  across every public entry point, preserve the last sanitized schema-valid
  extraction across malformed later responses, bound targeted repair passes,
  and test the maximum call count plus the no-mutation exhaustion path.
- Admit extraction history to a reusable cache only for the explicitly complete
  `available` state. Re-read missing, incomplete, limited, unavailable or unknown
  evidence and test recovery to a complete result.
- When an extraction deadline expires, retain bounded sanitized validation
  context alongside the last schema-valid extraction without weakening the
  blocking decision; measure repair preparation separately from provider latency.
- Before classifying an unrenamed supplier copy as a missed import or proposing
  deletion, correlate file identity and checksum with sheet hyperlinks, report
  identities and project creation dates; distinguish separately created originals
  from normalized imports.
  A file creation timestamp does not establish when it entered a folder; do not
  delete duplicates without the requested authorization.
- Keep localized diagnostic recognition bounded and table-driven. Cover common
  grammatical wrappers and word-order variants alongside ambiguity and mismatch
  vetoes, and verify the final validator outcome rather than the helper alone.
  Match the entire diagnostic and retain conflicting suffix sentences even
  after a recognized prefix.
- Match localized spreadsheet sentinels in field context rather than as a
  cross-field union, and derive formula-backed presentation state from the
  displayed value used by the sheet. Cover locale changes and partial-field
  sentinel cases.
- Normalize address qualifiers only in their verified component position;
  never remove street-name, civic-suffix, or city tokens as global stop words.
- Credential rotation must bind the handoff to the installed project and change
  only the credential. Preserve model, backend, paid-fallback opt-in, and
  cooldown, and test mismatched projects before any provider call or write.
