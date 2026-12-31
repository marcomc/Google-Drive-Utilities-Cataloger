#!/usr/bin/env node

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..');
const sources = ['Config.gs', 'locales/en.gs', 'locales/it.gs', 'Localization.gs',
  'GeminiModelSelection.gs', 'InvoiceContracts.gs', 'UtilitiesCataloging.gs'].map((file) =>
  fs.readFileSync(path.join(projectRoot, file), 'utf8')
);

// These are explicitly installed profile fixtures, not production fallbacks.
// The generic engine is also tested without these fixtures in invoice_contracts_test.js.
const approvedProfileFixtures = JSON.parse(fs.readFileSync(
  path.join(projectRoot, 'tests/fixtures/approved-invoice-profiles.json'), 'utf8'));
function profileFixtureDefaults(locale) {
  return approvedProfileFixtures.filter(x => x.locale === locale)
    .flatMap(x => x.legacy_defaults);
}

function loadCataloger(overrides = {}) {
  const context = vm.createContext({
    console,
    recoverPendingPeriodChartPointsBestEffort_: () => ({ state: 'idle' }),
    recoverPendingPeriodChartRefresh_: () => ({ state: 'idle' }),
    queuePeriodChartRefreshForSource_: () => {},
    refreshPeriodChartsAfterInvoiceImport_: (_sheet, result) => result,
    isFinite,
    MimeType: { PDF: 'application/pdf' },
    Session: { getScriptTimeZone: () => 'Etc/UTC' },
    Utilities: {
      base64Encode: () => 'encoded-pdf',
      formatDate: () => '2026-07-16',
      newBlob: (value) => ({
        getBytes: () => Array.from(Buffer.from(String(value), 'utf8'))
      }),
      sleep: () => {}
    },
    ScriptApp: {
      getOAuthToken: () => 'oauth-token'
    },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: () => '' })
    },
    SpreadsheetApp: {
      CopyPasteType: {
        PASTE_FORMAT: 'format',
        PASTE_FORMULA: 'formula'
      },
      newRichTextValue: () => {
        const value = {
          text: '',
          link: '',
          setText(text) {
            this.text = text;
            return this;
          },
          setLinkUrl(link) {
            this.link = link;
            return this;
          },
          build() {
            return { text: this.text, link: this.link };
          }
        };
        return value;
      }
    },
    ...overrides
  });
  sources.forEach((source, index) => {
    vm.runInContext(source, context, {
      filename: ['Config.gs', 'locales/en.gs', 'locales/it.gs',
        'Localization.gs', 'GeminiModelSelection.gs', 'InvoiceContracts.gs',
        'UtilitiesCataloging.gs'][index]
    });
  });
  const realGetContract = context.getInvoiceContract_;
  context.getInvoiceContract_ = extracted => {
    const bound = realGetContract(extracted);
    if (bound) return bound;
    if (!extracted || extracted.document_type !== 'Invoice') return null;
    let config;
    try { config = context.getAutomationConfig_(); } catch { config = { locale: 'it' }; }
    const fixture = approvedProfileFixtures.find(x => x.locale === (config.locale || 'it') &&
      context.normalizeCellText_(x.supplier) === context.normalizeCellText_(
        (config.supplier_aliases || {})[extracted.supplier] || extracted.supplier) &&
      context.normalizeCellText_(x.supply) === context.normalizeCellText_(
        (config.supply_aliases || {})[extracted.supply_type] || extracted.supply_type));
    if (!fixture) return null;
    const data = JSON.parse(JSON.stringify(fixture.contract));
    const available = extracted.configured_writable_headers || (extracted.sheet_values || []).map(x => x.header);
    // Alternate-schema tests use a profile adapted to that schema; the exact
    // installed contract is exercised without this adapter in invoice_contracts_test.
    if (fixture.locale === 'it' && fixture.supplier === 'Energygas Italia' &&
      !fixture.detail_headers.every(h => available.some(x => context.normalizeHeader_(x) === context.normalizeHeader_(h)))) {
      data.checks = [];
    }
    if (!(fixture.locale === 'it' && fixture.supplier === 'Energygas Italia') &&
      (fixture.detail_headers || []).length && fixture.detail_headers.every(h =>
      available.some(x => context.normalizeHeader_(x) === context.normalizeHeader_(h)))) {
      data.checks.push({ total: 'field:cost_non_consumption', parts: fixture.detail_headers.map(h => 'header:' + h) });
    }
    return context.parseInvoiceContract_('```invoice-contract\n' + JSON.stringify(data) + '\n```');
  };
  return context;
}

// These transport/backoff tests supply an explicit discovered-candidate fixture.
// Catalog eligibility and pinned exact-ID behavior are tested independently.
function installAutomaticChainFixture(context) {
  const models = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.7-flash',
    'gemini-3.6-flash', 'gemini-3.5-flash'];
  context.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  context.getGeminiModelCandidatesForBackend_ = backend =>
    backend === 'gemini_api' ? models.slice() : [models[0]];
}

function testAutomaticGeminiModelSelectionIsProviderSpecificAndStable() {
  const stored = {
    GEMINI_MODEL_AUTO_SELECTION: 'true',
    GEMINI_MODEL: 'gemini-pinned-model'
  };
  const context = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => stored[key] || '',
        setProperty: (key, value) => { stored[key] = value; },
        deleteProperty: key => { delete stored[key]; }
      })
    }
  });
  context.logCatalogEvent_ = () => {};
  const probeCalls = [];
  context.listGeminiDeveloperFlashLiteCandidates_ = () => [
    'gemini-3.7-flash-lite', 'gemini-3.5-flash-lite'
  ];
  context.listVertexFlashLiteCandidates_ = () => [
    'gemini-3.6-flash-lite', 'gemini-3.5-flash-lite'
  ];
  context.probeGeminiModelForBackend_ = (backend, model) => {
    probeCalls.push([backend, model]);
  };

  context.getGeminiModelCandidatesForBackend_('gemini_api', true);
  context.getGeminiModelCandidatesForBackend_('vertex_ai', true);
  assert.equal(context.getGeminiModelForBackend_('gemini_api'),
    'gemini-3.7-flash-lite');
  assert.equal(context.getGeminiModelForBackend_('vertex_ai'),
    'gemini-3.6-flash-lite');
  assert.deepEqual(probeCalls, [
    ['gemini_api', 'gemini-3.7-flash-lite'],
    ['gemini_api', 'gemini-3.5-flash-lite'],
    ['vertex_ai', 'gemini-3.6-flash-lite'],
    ['vertex_ai', 'gemini-3.5-flash-lite']
  ]);
  const selections = JSON.parse(stored.GEMINI_MODEL_SELECTIONS);
  assert.equal(selections.gemini_api.model, 'gemini-3.7-flash-lite');
  assert.equal(selections.vertex_ai.model, 'gemini-3.6-flash-lite');
  assert.deepEqual(selections.gemini_api.candidates,
    ['gemini-3.7-flash-lite', 'gemini-3.5-flash-lite']);
  assert.deepEqual(selections.vertex_ai.candidates,
    ['gemini-3.6-flash-lite', 'gemini-3.5-flash-lite']);
  assert.equal(context.getGeminiModelForBackend_('gemini_api'),
    'gemini-3.7-flash-lite');
  assert.equal(probeCalls.length, 4, 'fresh cache avoids repeated probes');
}

function testAutomaticGeminiSelectionFallsBackAndRetainsLastGood() {
  const stored = {
    GEMINI_MODEL_AUTO_SELECTION: 'true',
    GEMINI_MODEL_SELECTIONS: JSON.stringify({
      vertex_ai: {
        model: 'gemini-3.5-flash-lite',
        candidates: ['gemini-3.5-flash-lite'],
        checkedAtMs: Date.now() - 2 * 24 * 60 * 60 * 1000
      }
    })
  };
  const context = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => stored[key] || '',
        setProperty: (key, value) => { stored[key] = value; }
      })
    }
  });
  context.logCatalogEvent_ = () => {};
  const tried = [];
  context.listVertexFlashLiteCandidates_ = () => [
    'gemini-3.7-flash-lite', 'gemini-3.6-flash-lite'
  ];
  context.probeGeminiModelForBackend_ = (_backend, model) => {
    tried.push(model);
    if (model === 'gemini-3.7-flash-lite') {
      const error = new Error('candidate unavailable');
      error.geminiModelProbeReason = 'provider-rejected-candidate';
      throw error;
    }
  };
  assert.deepEqual(Array.from(context.getGeminiModelCandidatesForBackend_(
    'vertex_ai', true)), ['gemini-3.6-flash-lite']);
  assert.deepEqual(tried, ['gemini-3.7-flash-lite', 'gemini-3.6-flash-lite']);

  const saved = JSON.parse(stored.GEMINI_MODEL_SELECTIONS);
  saved.vertex_ai.checkedAtMs = Date.now() - 2 * 24 * 60 * 60 * 1000;
  stored.GEMINI_MODEL_SELECTIONS = JSON.stringify(saved);
  const refresh = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => stored[key] || '',
        setProperty: (key, value) => { stored[key] = value; }
      })
    }
  });
  refresh.logCatalogEvent_ = () => {};
  refresh.listVertexFlashLiteCandidates_ = () => {
    throw new Error('PDF processing must never refresh catalogs.');
  };
  assert.equal(refresh.getGeminiModelForBackend_('vertex_ai'),
    'gemini-3.6-flash-lite');

  const probeFailure = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => stored[key] || '',
        setProperty: (key, value) => { stored[key] = value; }
      })
    }
  });
  probeFailure.logCatalogEvent_ = () => {};
  probeFailure.listVertexFlashLiteCandidates_ = () => [
    'gemini-3.8-flash-lite'
  ];
  probeFailure.probeGeminiModelForBackend_ = () => {
    const error = new Error('temporary generation outage');
    error.geminiModelProbeTransient = true;
    throw error;
  };
  assert.deepEqual(Array.from(probeFailure.getGeminiModelCandidatesForBackend_(
    'vertex_ai', true)), ['gemini-3.6-flash-lite']);
}

function testLatestFlashEscalationIsCachedAndProviderScoped() {
  const stored = { GEMINI_MODEL_AUTO_SELECTION: 'true' };
  const context = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => stored[key] || '',
        setProperty: (key, value) => { stored[key] = value; }
      })
    }
  });
  context.logCatalogEvent_ = () => {};
  const probes = [];
  context.listGeminiDeveloperFlashCandidates_ = () => [
    'gemini-3.8-flash', 'gemini-3.6-flash'
  ];
  context.listVertexFlashCandidates_ = () => [
    'gemini-3.7-flash', 'gemini-3.5-flash'
  ];
  context.probeGeminiModelForBackend_ = (backend, model) => {
    probes.push([backend, model]);
  };
  assert.equal(context.refreshGeminiFlashEscalationModelForBackend_('gemini_api'),
    'gemini-3.8-flash');
  assert.equal(context.refreshGeminiFlashEscalationModelForBackend_('vertex_ai'),
    'gemini-3.7-flash');
  assert.deepEqual(probes, [
    ['gemini_api', 'gemini-3.8-flash'],
    ['vertex_ai', 'gemini-3.7-flash']
  ]);
  assert.equal(context.getGeminiFlashEscalationModelForBackend_('gemini_api'),
    'gemini-3.8-flash', 'recent provider probe is cached');

  const retained = { GEMINI_MODEL_AUTO_SELECTION: 'true' };
  retained.GEMINI_MODEL_ESCALATION_SELECTIONS = JSON.stringify({
    gemini_api: { model: 'gemini-3.7-flash', checkedAtMs: 1 }
  });
  const transientProbe = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => retained[key] || '',
        setProperty: (key, value) => { retained[key] = value; }
      })
    }
  });
  transientProbe.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  transientProbe.logCatalogEvent_ = () => {};
  transientProbe.listGeminiDeveloperFlashCandidates_ = () => ['gemini-3.8-flash'];
  transientProbe.probeGeminiModelForBackend_ = () => {
    const error = new Error('temporary probe outage');
    error.geminiModelProbeTransient = true;
    throw error;
  };
  assert.equal(transientProbe.refreshGeminiFlashEscalationModelForBackend_(
    'gemini_api'), 'gemini-3.7-flash');
  assert.equal(transientProbe.getGeminiFlashEscalationModelForBackend_(
    'gemini_api'), 'gemini-3.7-flash',
    'a stale last-known-good model remains usable after a transient refresh');

  const noPriorSelection = { GEMINI_MODEL_AUTO_SELECTION: 'true' };
  const newestAvailable = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => noPriorSelection[key] || '',
        setProperty: (key, value) => { noPriorSelection[key] = value; }
      })
    }
  });
  newestAvailable.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  newestAvailable.logCatalogEvent_ = () => {};
  newestAvailable.listGeminiDeveloperFlashCandidates_ = () => [
    'gemini-3.8-flash', 'gemini-3.7-flash'
  ];
  const escalationProbes = [];
  newestAvailable.probeGeminiModelForBackend_ = (backend, model) => {
    escalationProbes.push([backend, model]);
    if (model === 'gemini-3.8-flash') {
      const error = new Error('candidate temporarily overloaded');
      error.geminiModelProbeTransient = true;
      throw error;
    }
  };
  assert.equal(newestAvailable.refreshGeminiFlashEscalationModelForBackend_(
    'gemini_api'), 'gemini-3.7-flash');
  assert.deepEqual(escalationProbes, [
    ['gemini_api', 'gemini-3.8-flash'],
    ['gemini_api', 'gemini-3.7-flash']
  ]);

  const priorGood = {
    GEMINI_MODEL_AUTO_SELECTION: 'true',
    GEMINI_MODEL_ESCALATION_SELECTIONS: JSON.stringify({
      gemini_api: {
        model: 'gemini-3.6-flash',
        checkedAtMs: Date.now() - 3 * 24 * 60 * 60 * 1000
      }
    })
  };
  const refreshPastTransient = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => priorGood[key] || '',
        setProperty: (key, value) => { priorGood[key] = value; }
      })
    }
  });
  refreshPastTransient.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  refreshPastTransient.logCatalogEvent_ = () => {};
  refreshPastTransient.listGeminiDeveloperFlashCandidates_ = () => [
    'gemini-3.8-flash', 'gemini-3.7-flash'
  ];
  const priorSelectionProbes = [];
  refreshPastTransient.probeGeminiModelForBackend_ = (backend, model) => {
    priorSelectionProbes.push([backend, model]);
    if (model === 'gemini-3.8-flash') {
      const error = new Error('candidate temporarily overloaded');
      error.geminiModelProbeTransient = true;
      throw error;
    }
  };
  assert.equal(refreshPastTransient.refreshGeminiFlashEscalationModelForBackend_(
    'gemini_api'), 'gemini-3.7-flash');
  assert.deepEqual(priorSelectionProbes, [
    ['gemini_api', 'gemini-3.8-flash'],
    ['gemini_api', 'gemini-3.7-flash']
  ]);
  assert.deepEqual(Array.from(context.sortGeminiModelsForTier_([
    'gemini-3.8-flash', 'gemini-3.10-flash-preview',
    'gemini-3.7-flash', 'gemini-flash-latest', 'gemini-3.9-flash-lite'
  ], 'flash')), ['gemini-3.8-flash', 'gemini-3.7-flash']);

  let catalogRequests = 0;
  const noBudget = loadCataloger({ UrlFetchApp: { fetch: () => {
    catalogRequests += 1;
    throw new Error('The budget guard should prevent a request.');
  } } });
  noBudget.getScriptProperty_ = key => key === 'GEMINI_API_KEY' ? 'api-key' : '';
  assert.throws(() => noBudget.listGeminiDeveloperFlashCandidates_('',
    Date.now() + 100), error =>
    error.extractionEscalationBudgetExhausted === true);
  assert.equal(catalogRequests, 0, 'catalog reads stop before the repair reserve');

  const coldCache = loadCataloger({
    Date,
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: () => '' })
    }
  });
  coldCache.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  assert.throws(() => coldCache.getGeminiFlashEscalationModelForBackend_(
    'gemini_api'), error =>
    error.geminiModelCatalogRefreshRequired === true);
  assert.throws(() => coldCache.getGeminiModelForBackend_('gemini_api'), error =>
    error.geminiModelSelectionRefreshRequired === true);

  const refreshedProviders = [];
  const maintenance = loadCataloger({ Date });
  maintenance.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  maintenance.withCatalogProcessingLock_ = (_source, callback) => callback();
  maintenance.getGeminiBackend_ = () => 'gemini_api';
  maintenance.isAutomaticVertexFallbackEnabled_ = () => true;
  maintenance.getGeminiModelCandidatesForBackend_ = (backend, refresh) => {
    refreshedProviders.push(['flash-lite', backend, refresh]);
    return ['gemini-3.8-flash-lite'];
  };
  maintenance.refreshGeminiFlashEscalationModelForBackend_ = backend => {
    refreshedProviders.push(['flash', backend]);
    return 'gemini-3.8-flash';
  };
  maintenance.readGeminiModelSelections_ = () => ({
    gemini_api: { checkedAt: '2026-11-04T00:00:00.000Z' },
    vertex_ai: { checkedAt: '2026-11-04T00:00:00.000Z' }
  });
  maintenance.getScriptProperty_ = () => JSON.stringify({
    gemini_api: { checkedAtMs: Date.now() },
    vertex_ai: { checkedAtMs: Date.now() }
  });
  assert.equal(maintenance.refreshGeminiModelSelectionCaches().refreshed.length, 2);
  assert.deepEqual(refreshedProviders, [
    ['flash-lite', 'gemini_api', true], ['flash', 'gemini_api'],
    ['flash-lite', 'vertex_ai', true], ['flash', 'vertex_ai']
  ]);
}

function testGenericMonetaryMismatchGetsOneBoundedFlashEscalation() {
  const context = loadCataloger({ Date, console: { ...console, error: () => {} } });
  context.logCatalogEvent_ = () => {};
  context.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  context.getEffectiveGeminiBackend_ = () => 'gemini_api';
  context.getGeminiFlashEscalationModelForBackend_ = () => 'gemini-3.8-flash';
  context.buildInvoiceRepairSupplyContext_ = () => ({ state: 'unavailable' });
  const repairContexts = [];
  context.extractUtilityData_ = (_file, _policy, repairContext) => {
    repairContexts.push(repairContext);
    return { document_type: 'Invoice', supplier: 'OENERGY', supply_type: 'Gas',
      problems: [], sheet_values: [] };
  };
  let validations = 0;
  context.validateExtractedUtilityDataForImport_ = () => {
    validations += 1;
    return validations < 4 ? {
      valid: false,
      repairable: true,
      code: 'invoice_cost_reconciliation_mismatch',
      fields: ['Quota fissa', 'Trasporto e oneri', 'Accise', 'cost_non_consumption'],
      problem: 'OENERGY gas detail reconciliation mismatch.',
      action: 'Re-read the OENERGY summary rows.'
    } : { valid: true };
  };
  context.buildExtractionRepairSnapshot_ = extracted => ({
    document_type: extracted.document_type,
    supplier: extracted.supplier,
    supply_type: extracted.supply_type
  });
  context.getExtractionResponseSchema_ = () => ({ properties: {} });
  const file = { getId: () => 'file-id', getName: () => 'invoice.pdf' };
  const result = context.extractUtilityDataWithRepair_(file, 'policy',
    Date.now() + 240000);
  assert.equal(result.validation.valid, true);
  assert.equal(result.aiCallCount, 4);
  assert.equal(validations, 4);
  assert.equal(repairContexts.length, 4);
  assert.equal(repairContexts[2].modelOverride, '');
  assert.equal(repairContexts[3].modelOverride, 'gemini-3.8-flash');
  assert.equal(repairContexts[3].maxAttempts, 4);

  const nonOenergy = loadCataloger({ Date, console: { ...console, error: () => {} } });
  nonOenergy.logCatalogEvent_ = () => {};
  nonOenergy.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  nonOenergy.getGeminiFlashEscalationModelForBackend_ = () => {
    throw new Error('non-OENERGY issues must not escalate');
  };
  nonOenergy.buildInvoiceRepairSupplyContext_ = () => ({ state: 'unavailable' });
  nonOenergy.extractUtilityData_ = () => ({ document_type: 'Invoice',
    supplier: 'OTHER', supply_type: 'Gas', problems: [], sheet_values: [] });
  nonOenergy.buildExtractionRepairSnapshot_ = () => ({});
  let otherCalls = 0;
  nonOenergy.validateExtractedUtilityDataForImport_ = () => {
    otherCalls += 1;
    return { valid: false, repairable: true, code: 'other_issue', fields: ['identifier'],
      problem: 'Other issue.', action: 'Re-read the identifier.' };
  };
  const otherResult = nonOenergy.extractUtilityDataWithRepair_(file, 'policy',
    Date.now() + 240000);
  assert.equal(otherResult.aiCallCount, 3);
  assert.equal(otherCalls, 3);

  const budgetLimited = loadCataloger({ Date,
    console: { ...console, error: () => {} } });
  budgetLimited.logCatalogEvent_ = () => {};
  budgetLimited.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  budgetLimited.getGeminiFlashEscalationModelForBackend_ = () => {
    const error = new Error('runtime reserve exhausted');
    error.extractionEscalationBudgetExhausted = true;
    throw error;
  };
  budgetLimited.buildInvoiceRepairSupplyContext_ = () => ({ state: 'unavailable' });
  budgetLimited.extractUtilityData_ = () => ({ document_type: 'Invoice',
    supplier: 'OENERGY', supply_type: 'Gas', problems: [], sheet_values: [] });
  budgetLimited.buildExtractionRepairSnapshot_ = () => ({});
  let budgetLimitedCalls = 0;
  budgetLimited.validateExtractedUtilityDataForImport_ = () => {
    budgetLimitedCalls += 1;
    return { valid: false, repairable: true,
      code: 'invoice_cost_reconciliation_mismatch',
      fields: ['Quota fissa'], problem: 'Mismatch.', action: 'Re-read.' };
  };
  const budgetResult = budgetLimited.extractUtilityDataWithRepair_(file, 'policy',
    Date.now() + 240000);
  assert.equal(budgetResult.aiCallCount, 3);
  assert.equal(budgetResult.validation.valid, false);
  assert.equal(budgetLimitedCalls, 3,
    'deadline exhaustion returns the validated blocked extraction without a fourth request');
}

function testRepairEscalationPassesTheSelectedModelToCurrentProvider() {
  const context = loadCataloger();
  context.getEffectiveGeminiBackend_ = () => 'vertex_ai';
  let call;
  context.callGeminiForPdfWithBackend_ = (...args) => {
    call = args;
    return 'response';
  };
  assert.equal(context.callGeminiForPdf_({}, {}, '', {}, {
    attempt: 4,
    modelOverride: 'gemini-3.7-flash'
  }, null, Date.now() + 100000), 'response');
  assert.equal(call[4], 'vertex_ai');
  assert.equal(call[8], 'gemini-3.7-flash');
}

function testFlashLiteModelOrderingRejectsPreviewAndUnversionedAliases() {
  const context = loadCataloger();
  context.logCatalogEvent_ = () => {};
  assert.deepEqual(Array.from(context.sortFlashLiteModelIds_([
    'gemini-3.6-flash-lite', 'gemini-3.8-flash-lite-preview-09-2026',
    'gemini-flash-lite-latest', 'gemini-3.7-flash-lite',
    'gemini-3.6-flash-lite'
  ])), ['gemini-3.7-flash-lite', 'gemini-3.6-flash-lite']);
}

function testProviderCatalogsAdmitOnlySupportedStableFlashLiteModels() {
  const requests = [];
  const pages = [
    { models: [
      { baseModelId: 'gemini-3.6-flash-lite',
        supportedGenerationMethods: ['generateContent'] },
      { baseModelId: 'gemini-3.8-flash-lite-preview-09-2026',
        supportedGenerationMethods: ['generateContent'] },
      { baseModelId: 'gemini-3.7-flash',
        supportedGenerationMethods: ['generateContent'] },
      { baseModelId: 'gemini-3.8-flash',
        supportedGenerationMethods: ['generateContent'] },
      { baseModelId: 'gemini-3.6-flash',
        supportedGenerationMethods: ['generateContent'] },
      { baseModelId: 'gemini-3.9-flash-preview',
        supportedGenerationMethods: ['generateContent'] },
      { baseModelId: 'gemini-3.5-flash-lite',
        supportedGenerationMethods: ['generateContent'] },
      { baseModelId: 'gemini-3.9-flash-lite',
        supportedGenerationMethods: ['embedContent'] }
    ] },
    { publisherModels: [
      { name: 'publishers/google/models/gemini-3.5-flash-lite',
        launchStage: 'GA', versionState: 'VERSION_STATE_STABLE' },
      { name: 'publishers/google/models/gemini-3.7-flash-lite',
        launchStage: 'GA', versionState: 'VERSION_STATE_STABLE' },
      { name: 'publishers/google/models/gemini-3.8-flash-lite',
        launchStage: 'PUBLIC_PREVIEW', versionState: 'VERSION_STATE_STABLE' },
      { name: 'publishers/google/models/gemini-3.9-flash-lite',
        launchStage: 'GA', versionState: 'VERSION_STATE_UNSTABLE' },
      { name: 'publishers/google/models/gemini-3.4-flash-lite',
        launchStage: 'GA' },
      { name: 'publishers/google/models/gemini-3.8-flash',
        launchStage: 'GA', versionState: 'VERSION_STATE_STABLE' },
      { name: 'publishers/google/models/gemini-3.9-flash-preview',
        launchStage: 'PUBLIC_PREVIEW', versionState: 'VERSION_STATE_STABLE' },
      { name: 'publishers/google/models/gemini-3.6-flash',
        launchStage: 'GA', versionState: 'VERSION_STATE_UNSTABLE' }
    ] }
  ];
  pages.push(pages[0], pages[1]);
  const context = loadCataloger({ UrlFetchApp: { fetch: (url, options) => {
    requests.push({ url, options });
    const body = pages.shift();
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify(body)
    };
  } } });
  context.logCatalogEvent_ = () => {};
  context.getScriptProperty_ = key => key === 'GEMINI_API_KEY' ? 'api-key' : '';
  assert.deepEqual(Array.from(context.listGeminiDeveloperFlashLiteCandidates_()), [
    'gemini-3.6-flash-lite', 'gemini-3.5-flash-lite'
  ]);
  assert.equal(requests[0].options.headers['x-goog-api-key'], 'api-key');
  assert.deepEqual(Array.from(context.listVertexFlashLiteCandidates_()), [
    'gemini-3.7-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.4-flash-lite'
  ]);
  assert.deepEqual(Array.from(context.listGeminiDeveloperFlashCandidates_()), [
    'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash'
  ]);
  assert.deepEqual(Array.from(context.listVertexFlashCandidates_()), [
    'gemini-3.8-flash'
  ]);
  assert.equal(requests[1].options.headers.Authorization, 'Bearer oauth-token');
  assert.match(requests[1].url, /pageSize=300/);
  assert.match(requests[1].url, /listAllVersions=true/);
}

testAutomaticGeminiModelSelectionIsProviderSpecificAndStable();
testAutomaticGeminiSelectionFallsBackAndRetainsLastGood();
testLatestFlashEscalationIsCachedAndProviderScoped();
testGenericMonetaryMismatchGetsOneBoundedFlashEscalation();
testRepairEscalationPassesTheSelectedModelToCurrentProvider();
testFlashLiteModelOrderingRejectsPreviewAndUnversionedAliases();
testProviderCatalogsAdmitOnlySupportedStableFlashLiteModels();

function validInvoice() {
  return {
    document_type: 'Invoice',
    supplier: 'SUPPLIER',
    supply_type: 'Water',
    address_type: 'import',
    account_holder: 'Avery North',
    issue_date: '2026-07-16',
    address_evidence: 'Avery North, Cedar Meridian Boulevard 125, Rivermouth',
    service_street: 'Cedar Meridian Boulevard',
    service_civic_number: '125',
    service_city: 'Rivermouth',
    service_postal_code: '99991',
    identifier: 'INV-1',
    contract_number: 'CONTRACT-1',
    customer_code: 'CUSTOMER-1',
    contract_object: '',
    reference_year: 2026,
    reference_month: '06',
    frequency: 'monthly',
    billing_cycle_kind: 'ordinary',
    frequency_source_evidence: 'printed',
    period_start: '2026-06-01',
    period_end: '2026-06-30',
    consumption_description: null,
    cost_consumption: 10,
    cost_non_consumption: 2,
    vat: 2.64,
    total: 14.64,
    problems: [],
    problem_details: [],
    sheet_values: []
  };
}

function disableServiceAddressIdentityEnforcement(context) {
  context.getScriptProperty_ = propertyKey => propertyKey ===
    'ENFORCE_SERVICE_ADDRESS_IDENTITY' ? 'false' : '';
}

function testServiceAddressIdentityEnforcementDefaultsAndCanBeSet() {
  const properties = {};
  const context = loadCataloger({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => properties[key] || '',
        setProperty: (key, value) => { properties[key] = value; }
      })
    }
  });
  assert.equal(context.isServiceAddressIdentityEnforced_(), true);
  assert.equal(
    context.setServiceAddressIdentityEnforcement(false).serviceAddressIdentityEnforced,
    false
  );
  assert.equal(context.isServiceAddressIdentityEnforced_(), false);
  assert.throws(
    () => context.setServiceAddressIdentityEnforcement('false'),
    /must be true or false/
  );
}

function testServiceAddressIdentityCanBeTemporarilyDisabled() {
  const context = loadCataloger();
  disableServiceAddressIdentityEnforcement(context);
  const expected = {
    account_holder: 'Giulia Esempio',
    service_address: 'Corso Mario Esempio Conte di Prova 125, Citta Esempio'
  };
  const sameHolderDifferentAddress = {
    account_holder: 'Giulia Esempio',
    address_evidence: 'Corso Mario Esempio Prova 125, 00000 Citta Esempio ZZ',
    service_street: 'Corso Mario Esempio Prova',
    service_civic_number: '125',
    service_city: 'Citta Esempio'
  };
  assert.deepEqual(
    JSON.parse(JSON.stringify(context.validateServiceIdentity_(
      sameHolderDifferentAddress, expected
    ))),
    { valid: true }
  );
  assert.equal(context.validateServiceIdentity_(Object.assign(
    {}, sameHolderDifferentAddress, { account_holder: 'Different Holder' }
  ), expected).code, 'service_identity_mismatch');
  assert.equal(context.validateServiceIdentity_(Object.assign(
    {}, sameHolderDifferentAddress, {
      service_street: '', service_civic_number: '', service_city: ''
    }
  ), expected, true).code, 'service_identity_missing');
}

function mockedInteractionsResponse(text = '{}', status = 'completed',
  stepStatus = 'done') {
  return {
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({
      model: 'gemini-3.8-flash',
      status,
      steps: [{
        type: 'model_output',
        status: stepStatus,
        content: [{ type: 'text', text }]
      }],
      usage: {
        total_input_tokens: 1,
        total_output_tokens: 1,
        total_thought_tokens: 0,
        total_tokens: 2
      }
    })
  };
}

function testServiceIdentityMatchesNormalizedHolderAndAddress() {
  const context = loadCataloger();
  const extracted = {
    account_holder: 'NORTH, Avery',
    address_evidence: 'Corso Cedar Meridian Boulevard, 125 - 99991 RIVERMOUTH',
    service_street: 'C.so Cedar Meridian Boulevard',
    service_civic_number: '125',
    service_city: 'RIVERMOUTH',
    service_postal_code: '99991'
  };
  const expected = {
    account_holder: 'Avery North',
    service_address: 'Corso Cedar Meridian Boulevard 125, 99991 Rivermouth'
  };

  assert.deepEqual(
    JSON.parse(JSON.stringify(context.validateServiceIdentity_(extracted, expected))),
    { valid: true }
  );
}

function testServiceIdentityAcceptsConfiguredProvinceQualifier() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'NORTH AVERY',
    address_evidence: 'Corso Cedar Meridian Boulevard 125 - 99991 Rivermouth (FC)',
    service_street: 'Corso Cedar Meridian Boulevard',
    service_civic_number: '125',
    service_city: 'Rivermouth',
    service_postal_code: '99991'
  }, {
    account_holder: 'NORTH AVERY',
    service_address: 'CORSO CEDAR MERIDIAN BOULEVARD 125 99991 RIVERMOUTH FC'
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result)), { valid: true });
}

function testServiceIdentityPreservesSubstantiveQualifiers() {
  const context = loadCataloger();
  for (const [configured, street, civic, city] of [
    ['Via San Marco 125 Rivermouth', 'Via Santa Marco', '125', 'Rivermouth'],
    ['Via Po 125 Rivermouth', 'Via 125', '125', 'Rivermouth'],
    ['Via Cedar 125 San Giorgio', 'Via Cedar', '125', 'Santa Giorgio'],
    ['Via Cedar 125/A Rivermouth', 'Via Cedar', '125', 'Rivermouth']
  ]) {
    const result = context.validateServiceIdentity_({
      account_holder: 'Avery North',
      address_evidence: `${street} ${civic} ${city}`,
      service_street: street, service_civic_number: civic, service_city: city
    }, { account_holder: 'Avery North', service_address: configured });
    assert.equal(result.valid, false, configured);
  }
}
testServiceIdentityPreservesSubstantiveQualifiers();

function testServiceIdentityPreservesPostalShapedIdentityTokens() {
  const context = loadCataloger();
  const validate = (configured, street, civic, city, evidence = configured) =>
    context.validateServiceIdentity_({
      account_holder: 'Avery North', address_evidence: evidence,
      service_street: street, service_civic_number: civic, service_city: city
    }, { account_holder: 'Avery North', service_address: configured }).valid;
  for (const [configured, street, civic, city] of [
    ['Via 12345 Po 1 Rivermouth', 'Via 12345 Po', '1', 'Rivermouth'],
    ['Via Po 12345 Rivermouth', 'Via Po', '12345', 'Rivermouth'],
    ['Via Po 1 Rivermouth 12345', 'Via Po', '1', 'Rivermouth 12345'],
    ['Via Po 1 12345 Rivermouth', 'Via Po', '1', '12345 Rivermouth'],
    ['Via 12345 Po 12345 99991 Rivermouth FC', 'Via 12345 Po', '12345', 'Rivermouth'],
    ['Via Po 12345 12345 Rivermouth FC', 'Via Po', '12345', 'Rivermouth'],
    ['C.so 12345 Po 1 99991 Rivermouth FC', 'Corso 12345 Po', '1', 'Rivermouth']
  ]) {
    assert.equal(validate(configured, street, civic, city), true, configured);
  }
  for (const [configured, street, civic, city] of [
    ['Via 12345 Po 1 Rivermouth', 'Via Po', '1', 'Rivermouth'],
    ['12345 Via Po 1 Rivermouth', 'Via Po', '1', 'Rivermouth'],
    ['Via Po 12345 1 Rivermouth', 'Via Po', '1', 'Rivermouth'],
    ['Via Po 1 Rivermouth 12345', 'Via Po', '1', 'Rivermouth'],
    ['Via Po 12345 Rivermouth', 'Via Po', '54321', 'Rivermouth'],
    ['Via Po 1 99991 99992 Rivermouth', 'Via Po', '1', 'Rivermouth'],
    ['Via Po 1 9999 Rivermouth', 'Via Po', '1', 'Rivermouth'],
    ['Via Po 1 999991 Rivermouth', 'Via Po', '1', 'Rivermouth']
  ]) {
    assert.equal(validate(configured, street, civic, city), false, configured);
  }
  assert.equal(validate('Via 12345 Po 1 99991 Rivermouth FC',
    'Via 12345 Po', '1', 'Rivermouth', 'Via Po 1 99991 Rivermouth FC'), false);
  assert.equal(validate('Via Po 12345 99991 Rivermouth FC',
    'Via Po', '12345', 'Rivermouth', 'Via Po 54321 99991 Rivermouth FC'), false);
  assert.equal(validate('Via Po 1 99991 Rivermouth 12345 FC',
    'Via Po', '1', 'Rivermouth 12345', 'Via Po 1 99991 Rivermouth FC'), false);
}
testServiceIdentityPreservesPostalShapedIdentityTokens();

function testRepeatedCareOfHolderIdentity() {
  const context = loadCataloger();
  const expected = {account_holder: 'Avery North', service_address: 'Cedar Boulevard 125, Rivermouth'};
  const extracted = {
    account_holder: 'NORTH AVERY C/O AVERY NORTH',
    address_evidence: 'Cedar Boulevard 125, Rivermouth',
    service_street: 'Cedar Boulevard', service_civic_number: '125', service_city: 'Rivermouth'
  };
  assert.equal(context.validateServiceIdentity_(extracted, expected).valid, true);
  assert.equal(context.validateServiceIdentity_({
    ...extracted, account_holder: 'SOMEONE ELSE C/O AVERY NORTH'
  }, expected).valid, false);
  assert.equal(context.validateServiceIdentity_({
    ...extracted, account_holder: 'NORTH AVERY C/O SOMEONE ELSE'
  }, expected).valid, false);
}

function testServiceIdentityIgnoresHonorificPrefix() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Sig.ra NORTH AVERY',
    address_evidence: 'Corso Cedar Meridian Boulevard 125 - FC 99991 Rivermouth',
    service_street: 'Corso Cedar Meridian Boulevard',
    service_civic_number: '125',
    service_city: 'Rivermouth',
    service_postal_code: '99991'
  }, {
    account_holder: 'NORTH AVERY',
    service_address: 'CORSO CEDAR MERIDIAN BOULEVARD 125 99991 RIVERMOUTH FC'
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result)), { valid: true });
}

function testFirstInvoiceCanEstablishMissingServiceIdentity() {
  const context = loadCataloger();
  const cells = [
    ['Controllo fornitura', 'Water', '', '', 'Enter account holder here',
      'Enter service address here'],
    ['Issue date', 'Supplier', 'Invoice number', 'Contract number',
      'Account holder', 'Service address']
  ];
  let lastRow = 2;
  const sheet = {
    getName: () => 'Water',
    getLastRow: () => lastRow,
    getRange: (row, column) => ({
      getDisplayValue: () => String((cells[row - 1] || [])[column - 1] || '')
    })
  };
  context.getAutomationConfig_ = () => ({
    locale: 'en',
    sheet_by_supply: { Water: 'Water' }
  });
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.getSheetLayout_ = () => ({
    headerRow: 2,
    headers: cells[1],
    lookup: {
      'issue date': 1,
      supplier: 2,
      'invoice number': 3,
      'contract number': 4,
      'account holder': 5,
      'service address': 6
    }
  });

  const result = context.validateServiceIdentityForInvoice_(validInvoice());

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    valid: true,
    initialServiceIdentityBootstrapEligible: true
  });
  const incompleteInvoice = Object.assign({}, validInvoice(), {
    account_holder: '',
    address_evidence: '',
    service_street: '',
    service_civic_number: '',
    service_city: ''
  });
  const incompleteResult = context.validateServiceIdentityForInvoice_(
    incompleteInvoice);
  assert.equal(incompleteResult.valid, false);
  assert.equal(incompleteResult.code, 'service_identity_missing');
  assert.equal(incompleteResult.repairable, true);
  cells[0][4] = 'Avery North';
  const holderOnlyResult = context.validateServiceIdentityForInvoice_(validInvoice());
  assert.equal(holderOnlyResult.valid, false);
  assert.equal(holderOnlyResult.code, 'target_identity_not_configured');
  cells[0][4] = 'Enter account holder here';
  cells[0][5] = 'Cedar Meridian Boulevard 125 99991 Rivermouth';
  const addressOnlyResult = context.validateServiceIdentityForInvoice_(validInvoice());
  assert.equal(addressOnlyResult.valid, false);
  assert.equal(addressOnlyResult.code, 'target_identity_not_configured');
  cells[0][5] = 'Enter service address here';
  lastRow = 3;
  const migratedResult = context.validateServiceIdentityForInvoice_(validInvoice());
  assert.equal(migratedResult.valid, false);
  assert.equal(migratedResult.code, 'target_identity_not_configured');
}

function testFirstInvoiceRequiresManagedServiceIdentityMetadata() {
  const context = loadCataloger();
  const cells = [
    ['', 'Water', '', '', 'Enter account holder here',
      'Enter service address here'],
    ['Issue date', 'Supplier', 'Invoice number', 'Contract number',
      'Account holder', 'Service address']
  ];
  const sheet = {
    getName: () => 'Water',
    getLastRow: () => 2,
    getRange: (row, column) => ({
      getDisplayValue: () => String((cells[row - 1] || [])[column - 1] || ''),
      getFormula: () => ''
    })
  };
  context.getAutomationConfig_ = () => ({ sheet_by_supply: { Water: 'Water' } });
  context.SpreadsheetApp.openById = () => ({ getSheetByName: () => sheet });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.getSheetLayout_ = () => ({
    headerRow: 2,
    lookup: { 'account holder': 5, 'service address': 6 }
  });
  const result = context.validateServiceIdentityForInvoice_(validInvoice());
  assert.equal(result.valid, false);
  assert.equal(result.code, 'target_identity_not_configured');
  cells[0][0] = 'Controllo fornitura';
  cells[0][1] = 'Electricity';
  const sharedTabResult = context.validateServiceIdentityForInvoice_(
    validInvoice());
  assert.equal(sharedTabResult.valid, true);
  context.getAutomationConfig_ = () => ({
    sheet_by_supply: { Water: 'Different target tab' }
  });
  const mismatchResult = context.validateServiceIdentityForInvoice_(
    validInvoice());
  assert.equal(mismatchResult.valid, false);
  assert.equal(mismatchResult.code, 'target_identity_not_configured');
}

function testFirstInvoiceCannotReplaceFormulaBackedIdentityControls() {
  const context = loadCataloger();
  const sheet = {
    getLastRow: () => 2,
    getRange: (_row, column) => ({
      getDisplayValue: () => '',
      getFormula: () => column === 5 ? '=Settings!B2' : '=Settings!B3'
    })
  };
  context.getAutomationConfig_ = () => ({
    locale: 'en',
    sheet_by_supply: { Water: 'Water' }
  });
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.getSheetLayout_ = () => ({
    headerRow: 2,
    headers: ['Issue date', 'Supplier', 'Invoice number', 'Contract number',
      'Account holder', 'Service address'],
    lookup: {
      'issue date': 1,
      supplier: 2,
      'invoice number': 3,
      'contract number': 4,
      'account holder': 5,
      'service address': 6
    }
  });

  const result = context.validateServiceIdentityForInvoice_(validInvoice());

  assert.equal(result.valid, false);
  assert.equal(result.code, 'target_identity_not_configured');
}

function testLegacyHeaderRowWithoutControlsRemainsFailClosed() {
  const context = loadCataloger();
  const sheet = {
    getLastRow: () => 1,
    getRange: () => {
      throw new Error('row zero must never be accessed');
    }
  };
  context.getAutomationConfig_ = () => ({
    locale: 'en',
    sheet_by_supply: { Water: 'Water' }
  });
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.getSheetLayout_ = () => ({
    headerRow: 1,
    headers: ['Issue date', 'Supplier', 'Invoice number', 'Source file'],
    lookup: {
      'issue date': 1,
      supplier: 2,
      'invoice number': 3,
      'source file': 4
    }
  });

  const result = context.validateServiceIdentityForInvoice_(validInvoice());

  assert.equal(result.valid, false);
  assert.equal(result.code, 'target_identity_not_configured');
}

function testServiceIdentityAcceptsComponentAndEvidencePermutations() {
  const context = loadCataloger();
  const expectedAddresses = [
    '99991 Rivermouth 125 Corso Cedar Meridian Boulevard',
    '125 99991 Rivermouth Corso Cedar Meridian Boulevard',
    'Corso Cedar Meridian Boulevard Rivermouth 125'
  ];
  const evidenceAddresses = [
    'Account details: Rivermouth, 99991; 125 Corso Cedar Meridian Boulevard.',
    '125 - Corso Cedar Meridian Boulevard - notes - Rivermouth 99991',
    'Other text 99991 Rivermouth Corso Cedar Meridian Boulevard 125'
  ];

  expectedAddresses.forEach((serviceAddress, index) => {
    const result = context.validateServiceIdentity_({
      account_holder: 'Avery North',
      address_evidence: evidenceAddresses[index],
      service_street: 'C.so Cedar Meridian Boulevard',
      service_civic_number: '125',
      service_city: 'Rivermouth',
      service_postal_code: '99991'
    }, {
      account_holder: 'Avery North',
      service_address: serviceAddress
    });

    assert.deepEqual(JSON.parse(JSON.stringify(result)), { valid: true });
  });
  for (const serviceAddress of [
    'Rivermouth 125 Corso Cedar Meridian Boulevard 99991',
    '99991 125 Rivermouth Corso Cedar Meridian Boulevard'
  ]) {
    assert.equal(context.validateServiceIdentity_({
      account_holder: 'Avery North', address_evidence: serviceAddress,
      service_street: 'C.so Cedar Meridian Boulevard',
      service_civic_number: '125', service_city: 'Rivermouth',
      service_postal_code: '99991'
    }, { account_holder: 'Avery North', service_address: serviceAddress }).valid,
    false, serviceAddress);
  }
}

function testServiceIdentityRejectsExtractedStreetPrefix() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Avery North',
    address_evidence: 'Cedar Meridian Boulevard 125, Rivermouth',
    service_street: 'Cedar Meridian',
    service_civic_number: '125',
    service_city: 'Rivermouth',
    service_postal_code: ''
  }, {
    account_holder: 'Avery North',
    service_address: 'Cedar Meridian Boulevard 125, Rivermouth'
  });

  assert.equal(result.valid, false);
  assert.match(result.problem, /does not match/);
}

function testServiceIdentityRejectsExtractedComponentSuffix() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Avery North',
    address_evidence: 'Birch Loop 10, Rivermouth Center',
    service_street: 'Birch Loop',
    service_civic_number: '10',
    service_city: 'Rivermouth Center',
    service_postal_code: ''
  }, {
    account_holder: 'Avery North',
    service_address: 'Birch Loop 10, Rivermouth'
  });

  assert.equal(result.valid, false);
  assert.match(result.problem, /does not match/);
}

function testServiceIdentityRejectsWrongAddressAndMissingBaseline() {
  const context = loadCataloger();
  const extracted = {
    account_holder: 'Avery North',
    address_evidence: 'Alder Workshop Way 126, Rivermouth',
    service_street: 'Alder Workshop Way',
    service_civic_number: '126',
    service_city: 'Rivermouth',
    service_postal_code: '99991'
  };

  assert.equal(
    context.validateServiceIdentity_(extracted, {
      account_holder: 'Avery North',
      service_address: 'Cedar Meridian Boulevard 125, Rivermouth'
    }).valid,
    false
  );
  assert.match(
    context.validateServiceIdentity_(extracted, {
      account_holder: 'Avery North',
      service_address: 'Cedar Meridian Boulevard 125, Rivermouth'
    }).problem,
    /does not match/
  );
  assert.match(
    context.validateServiceIdentity_(extracted, {
      account_holder: '',
      service_address: ''
    }).problem,
    /no configured account holder/
  );
}

function testServiceIdentityRejectsCityMatchedByStreetTokens() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Avery North',
    address_evidence: 'Birch Loop 10, Birch Loop',
    service_street: 'Birch Loop',
    service_civic_number: '10',
    service_city: 'Birch Loop',
    service_postal_code: ''
  }, {
    account_holder: 'Avery North',
    service_address: 'Birch Loop 10, Stonehaven'
  });

  assert.equal(result.valid, false);
  assert.match(result.problem, /does not match/);
}

function testServiceIdentityRejectsOverlappingRepeatedEvidenceComponents() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Avery North',
    address_evidence: 'Birch Loop 10',
    service_street: 'Birch Loop',
    service_civic_number: '10',
    service_city: 'Birch Loop',
    service_postal_code: ''
  }, {
    account_holder: 'Avery North',
    service_address: 'Birch Loop 10 Birch Loop'
  });

  assert.equal(result.valid, false);
  assert.match(result.problem, /does not match/);
}

function testServiceIdentityRejectsUncorroboratedAddressEvidence() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Avery North',
    address_evidence: 'Alder Workshop Way 126, Rivermouth',
    service_street: 'Cedar Meridian Boulevard',
    service_civic_number: '125',
    service_city: 'Rivermouth',
    service_postal_code: '99991'
  }, {
      account_holder: 'Avery North',
      service_address: 'Cedar Meridian Boulevard 125, Rivermouth'
  });

  assert.equal(result.valid, false);
  assert.match(result.problem, /does not match/);
}

function testServiceIdentityRejectsCivicNumberAmbiguity() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Avery North',
    address_evidence: 'Cedar Meridian Boulevard 125/A, Rivermouth',
    service_street: 'Cedar Meridian Boulevard',
    service_civic_number: '125/A',
    service_city: 'Rivermouth',
    service_postal_code: ''
  }, {
      account_holder: 'Avery North',
      service_address: 'Cedar Meridian Boulevard 125, Rivermouth'
  });

  assert.equal(result.valid, false);
}

function testServiceIdentityRejectsMissingAddressComponents() {
  const context = loadCataloger();
  const result = context.validateServiceIdentity_({
    account_holder: 'Avery North',
    address_evidence: 'Cedar Meridian Boulevard 125, Rivermouth',
    service_street: 'Cedar Meridian Boulevard',
    service_civic_number: '',
    service_city: 'Rivermouth',
    service_postal_code: ''
  }, {
      account_holder: 'Avery North',
      service_address: 'Cedar Meridian Boulevard 125, Rivermouth'
  });

  assert.equal(result.valid, false);
  assert.match(result.problem, /missing or ambiguous/);
}

function installScriptPropertyStore(context, initialValues = {}) {
  const store = { ...initialValues };
  const properties = {
    getProperties: () => ({ ...store }),
    getProperty: (key) => Object.prototype.hasOwnProperty.call(store, key) ?
      store[key] : null,
    setProperty: (key, value) => {
      store[key] = value;
    },
    setProperties: (values) => Object.assign(store, values),
    deleteProperty: (key) => {
      delete store[key];
    }
  };
  context.PropertiesService = {
    getScriptProperties: () => properties
  };
  return { properties, store };
}

function driveIterator(items) {
  let index = 0;
  return {
    hasNext: () => index < items.length,
    next: () => items[index++]
  };
}

function managedSupplierProfileWorkspaceState(rootFolderId, profileRootId) {
  return {
    rootFolderId,
    profileRootParentId: rootFolderId,
    profileRootName: 'Supplier Profiles',
    profileRootStatus: 'managed',
    profileRootId,
    templateFolderParentId: profileRootId,
    templateFolderName: '_template',
    templateFolderStatus: 'managed',
    templateFolderId: 'template-folder-id'
  };
}

function testManagedSupplierProfileWorkspaceIdentityIsRequired() {
  const profileText = '---\nstatus: approved\nsupplier: ILIAD\n---\n# Profile';
  const profile = {
    isTrashed: () => false,
    getSize: () => profileText.length,
    getBlob: () => ({ getDataAsString: () => profileText })
  };
  const supplierFolder = {
    isTrashed: () => false,
    getName: () => 'ILIAD',
    getFilesByName: (name) => {
      assert.equal(name, 'PROFILE.md');
      return driveIterator([profile]);
    }
  };
  const profileRoot = {
    isTrashed: () => false,
    getId: () => 'managed-profile-root-id',
    getName: () => 'Supplier Profiles',
    getUrl: () => 'https://drive.test/managed-profile-root-id',
    getFolders: () => driveIterator([supplierFolder])
  };
  const rootFolder = {
    getId: () => 'root-folder-id',
    getFoldersByName: (name) => {
      assert.equal(name, 'Supplier Profiles');
      return driveIterator([profileRoot]);
    }
  };
  const context = loadCataloger({
    DriveApp: { getFolderById: (id) => {
      assert.equal(id, 'managed-profile-root-id');
      return profileRoot;
    } }
  });
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  installScriptPropertyStore(context, {
    SUPPLIER_PROFILE_WORKSPACE_STATE: JSON.stringify(
      managedSupplierProfileWorkspaceState('root-folder-id',
        'managed-profile-root-id')
    )
  });

  assert.match(context.loadApprovedSupplierProfiles_(rootFolder),
    /BEGIN APPROVED SUPPLIER PROFILE: ILIAD/);
  assert.equal(context.getSupplierProfilesFolderUrl_(rootFolder),
    'https://drive.test/managed-profile-root-id');
}

function testSupplierProfilesAreOmittedWithoutWorkspaceState() {
  const context = loadCataloger({
    DriveApp: { getFolderById: () => { throw new Error('must not resolve'); } }
  });
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  installScriptPropertyStore(context);
  const rootFolder = {
    getFoldersByName: () => { throw new Error('must not inspect profiles'); }
  };
  context.loadDriveAgentsPolicy_ = () => 'root policy';

  assert.equal(context.loadApprovedSupplierProfiles_(rootFolder), '');
  assert.throws(() => context.loadTrustedExtractionPolicy_(rootFolder), /workspace is not configured/);
}

function testSupplierProfilesSkipStateLookupForMinimalRootAdapter() {
  const context = loadCataloger({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: () => { throw new Error('must not read state'); }
      })
    }
  });

  assert.equal(context.loadApprovedSupplierProfiles_({}), '');
}

function testSupplierProfileWorkspaceRejectsIncompleteState() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  const { store } = installScriptPropertyStore(context, {
    SUPPLIER_PROFILE_WORKSPACE_STATE: JSON.stringify({
      rootFolderId: 'root-folder-id',
      profileRootStatus: 'managed',
      profileRootId: 'managed-profile-root-id'
    })
  });
  const rootFolder = {
    getId: () => 'root-folder-id',
    getFoldersByName: () => { throw new Error('must not inspect profiles'); }
  };

  assert.throws(() => context.loadApprovedSupplierProfiles_(rootFolder),
    /supplier profile workspace state is incomplete/);
  store.SUPPLIER_PROFILE_WORKSPACE_STATE = '{';
  assert.throws(() => context.loadApprovedSupplierProfiles_(rootFolder),
    /supplier profile workspace state is malformed/);
}

function testSupplierProfileWorkspaceRejectsSameNamedReplacement() {
  const recordedProfileRoot = {
    getId: () => 'managed-profile-root-id',
    getName: () => 'Supplier Profiles'
  };
  const replacement = {
    isTrashed: () => false,
    getId: () => 'user-owned-replacement-id'
  };
  const rootFolder = {
    getId: () => 'root-folder-id',
    getFoldersByName: () => driveIterator([replacement])
  };
  const context = loadCataloger({
    DriveApp: { getFolderById: () => recordedProfileRoot }
  });
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  installScriptPropertyStore(context, {
    SUPPLIER_PROFILE_WORKSPACE_STATE: JSON.stringify(
      managedSupplierProfileWorkspaceState('root-folder-id',
        'managed-profile-root-id')
    )
  });

  assert.throws(() => context.loadApprovedSupplierProfiles_(rootFolder),
    /profile root identity does not match the configured intake folder/);
}

function testSupplierProfileWorkspaceRejectsUnavailableRecordedRoot() {
  const rootFolder = {
    getId: () => 'root-folder-id',
    getFoldersByName: () => { throw new Error('must not inspect profiles'); }
  };
  const context = loadCataloger({
    DriveApp: { getFolderById: () => { throw new Error('not found'); } }
  });
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  installScriptPropertyStore(context, {
    SUPPLIER_PROFILE_WORKSPACE_STATE: JSON.stringify(
      managedSupplierProfileWorkspaceState('root-folder-id',
        'missing-profile-root-id')
    )
  });

  assert.throws(() => context.loadApprovedSupplierProfiles_(rootFolder),
    /recorded supplier profile root is unavailable, moved, or renamed/);
}

function testSupplierProfileContextLimitIncludesRenderedMetadata() {
  const profiles = ['ALIAD', 'BLIAD', 'CLIAD'].map((supplier) => {
    const profileText = '---\nstatus: approved\nsupplier: ' + supplier + '\n---\n' +
      'x'.repeat(16340);
    return {
      isTrashed: () => false,
      getSize: () => Buffer.byteLength(profileText, 'utf8'),
      getBlob: () => ({ getDataAsString: () => profileText })
    };
  });
  const supplierFolders = ['a'.repeat(80) + '1', 'a'.repeat(80) + '2',
    'a'.repeat(80) + '3'].map((name, index) => ({
    isTrashed: () => false,
    getName: () => name,
    getFilesByName: () => driveIterator([profiles[index]])
  }));
  const profileRoot = {
    isTrashed: () => false,
    getId: () => 'managed-profile-root-id',
    getName: () => 'Supplier Profiles',
    getFolders: () => driveIterator(supplierFolders)
  };
  const rootFolder = {
    getId: () => 'root-folder-id',
    getFoldersByName: () => driveIterator([profileRoot])
  };
  const context = loadCataloger({
    DriveApp: { getFolderById: () => profileRoot }
  });
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  installScriptPropertyStore(context, {
    SUPPLIER_PROFILE_WORKSPACE_STATE: JSON.stringify(
      managedSupplierProfileWorkspaceState('root-folder-id',
        'managed-profile-root-id')
    )
  });

  assert.equal(profiles.reduce((total, profile) => total + profile.getSize(), 0), 49143);
  assert.throws(() => context.loadApprovedSupplierProfiles_(rootFolder),
    /Combined approved supplier profiles exceed the context limit/);
}

function testSupplierProfilesRejectDuplicateMetadataSuppliersAcrossFolders() {
  const makeProfile = (supplier) => {
    const profileText = '---\nstatus: approved\nsupplier: ' + supplier +
      '\n---\n# Profile';
    return {
      isTrashed: () => false,
      getSize: () => Buffer.byteLength(profileText, 'utf8'),
      getBlob: () => ({ getDataAsString: () => profileText })
    };
  };
  const supplierFolders = [
    ['Active Iliad profile', makeProfile('Iliad Internet')],
    ['Stale duplicate profile', makeProfile('ILIAD   Internet')]
  ].map(([name, profile]) => ({
    isTrashed: () => false,
    getName: () => name,
    getFilesByName: () => driveIterator([profile])
  }));
  const profileRoot = {
    isTrashed: () => false,
    getId: () => 'managed-profile-root-id',
    getName: () => 'Supplier Profiles',
    getFolders: () => driveIterator(supplierFolders)
  };
  const rootFolder = {
    getId: () => 'root-folder-id',
    getFoldersByName: () => driveIterator([profileRoot])
  };
  const context = loadCataloger({
    DriveApp: { getFolderById: () => profileRoot }
  });
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  installScriptPropertyStore(context, {
    SUPPLIER_PROFILE_WORKSPACE_STATE: JSON.stringify(
      managedSupplierProfileWorkspaceState('root-folder-id',
        'managed-profile-root-id')
    )
  });

  assert.throws(() => context.loadApprovedSupplierProfiles_(rootFolder),
    /More than one approved supplier profile exists for the same supplier/);
}

function testFormulaLikeTextIsWrittenLiterally() {
  const context = loadCataloger();
  [
    '=IMPORTXML("https://example.test")',
    '+SUM(1,2)',
    '-1+2',
    '@SUM(1,2)'
  ].forEach((candidate) => {
    const calls = [];
    const range = {
      setRichTextValue: (value) => calls.push(['rich', value]),
      setValue: (value) => calls.push(['value', value])
    };

    context.setLiteralSheetValue_(range, candidate);

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'rich');
    assert.equal(calls[0][1].text, candidate);
  });
}

function testExtractionSchemaAndCalendarValidation() {
  const context = loadCataloger();
  for (const [header, value, expected] of [
    ['Costo unitario', '0,495714 €/Smc', 0.495714],
    ['Costo unitario F1', '0.135338 EUR/kWh', 0.135338],
    ['Unit cost', '0.495714 EUR / Smc', 0.495714],
    ['Costo unitario', '9 €/mese', 9]
  ]) {
    const values = context.normalizeSheetValues_([{ header, value }]);
    assert.equal(values[0].value, expected);
    let written;
    context.setLiteralSheetValue_({ setValue: value => { written = value; } }, values[0].value);
    assert.equal(written, expected);
  }
  assert.equal(context.normalizeSheetValues_([
    { header: 'Numero contratto', value: '0,495714 €/Smc' }
  ])[0].value, '0,495714 €/Smc');
  assert.throws(() => context.normalizeSheetValues_([
    { header: 'Costo unitario', value: 'circa 0,49 €/Smc' }
  ]), /nonnumeric unit cost/);
  context.getAutomationConfig_ = () => ({
    locale: 'it',
    canonical_suppliers: ['SUPPLIER', 'ILIAD', 'Energygas Italia'],
    supplier_aliases: { ENERGYGAS: 'Energygas Italia' },
    canonical_supplies: ['Water', 'Internet', 'Gas', 'Luce', 'Electricity'],
    supply_aliases: {},
    address_rules: [],
    address_missing_type: 'import',
    frequency_overrides: []
  });
  const raw = {
    ...validInvoice()
  };
  context.validateRawExtractionShape_(raw);
  assert.equal(context.validateExtraction_(raw).valid, true);
  const normalized = context.normalizeExtraction_({
    ...raw,
    contract_number: '  CONTRACT-2 ',
    customer_code: ' CUSTOMER-2  ',
    reference_month: '7'
  });
  assert.equal(normalized.contract_number, 'CONTRACT-2');
  assert.equal(normalized.customer_code, 'CUSTOMER-2');
  assert.equal(normalized.reference_month, '06', 'Actual period start overrides a contradictory extracted month');
  assert.equal(typeof normalized.reference_month, 'string');

  const digitOnlyIdentifiers = context.normalizeExtraction_({
    ...raw,
    identifier: 16657014,
    contract_number: 123456,
    customer_code: 53009296
  });
  assert.equal(typeof digitOnlyIdentifiers.identifier, 'string');
  assert.equal(typeof digitOnlyIdentifiers.contract_number, 'string');
  assert.equal(typeof digitOnlyIdentifiers.customer_code, 'string');

  const energygasAlias = context.normalizeExtraction_({
    ...raw,
    supplier: 'ENERGYGAS',
    supply_type: 'Electricity'
  });
  assert.equal(energygasAlias.supplier, 'Energygas Italia');

  const iliadDefault = context.normalizeExtraction_({
    ...raw,
    supplier: 'ILIAD',
    supply_type: 'Internet',
    problems: ["Spese d'incasso non presente nel documento."],
    sheet_values: []
  });
  context.applyApprovedProfileFieldDefaults_(iliadDefault, ["Spese d'incasso"]);
  assert.equal(JSON.stringify(iliadDefault.sheet_values), JSON.stringify([
    { header: "Spese d'incasso", value: 0 }
  ]));
  assert.deepEqual(iliadDefault.problems, []);

  const iliadPrintedCharge = context.normalizeExtraction_({
    ...raw,
    supplier: 'ILIAD',
    supply_type: 'Internet',
    sheet_values: [{ header: "Spese d'incasso", value: 1.25 }]
  });
  context.applyApprovedProfileFieldDefaults_(iliadPrintedCharge, ["Spese d'incasso"]);
  assert.equal(JSON.stringify(iliadPrintedCharge.sheet_values), JSON.stringify([
    { header: "Spese d'incasso", value: 1.25 }
  ]));

  const iliadPrintedZeroCharge = context.normalizeExtraction_({
    ...raw,
    supplier: 'ILIAD',
    supply_type: 'Internet',
    sheet_values: [{
      header: "Spese d'incasso",
      value: 0,
      source_evidence: 'printed'
    }]
  });
  context.applyApprovedProfileFieldDefaults_(iliadPrintedZeroCharge, ["Spese d'incasso"]);
  assert.equal(iliadPrintedZeroCharge.sheet_values[0].value, 0);
  assert.deepEqual(iliadPrintedZeroCharge.problems, []);

  const iliadUnprovenZeroCharge = context.normalizeExtraction_({
    ...raw,
    supplier: 'ILIAD',
    supply_type: 'Internet',
    sheet_values: [{ header: "Spese d'incasso", value: 0 }]
  });
  context.applyApprovedProfileFieldDefaults_(iliadUnprovenZeroCharge, ["Spese d'incasso"]);
  assert.equal(context.validateExtraction_(iliadUnprovenZeroCharge).valid, false);
  assert.match(iliadUnprovenZeroCharge.problems[0], /not established by printed evidence/);

  const iliadEmptyCharge = context.normalizeExtraction_({
    ...raw,
    supplier: 'ILIAD',
    supply_type: 'Internet',
    problems: ["Spese d'incasso non presente nel documento."],
    sheet_values: [{ header: "Spese d'incasso", value: null }]
  });
  context.applyApprovedProfileFieldDefaults_(iliadEmptyCharge, ["Spese d'incasso"]);
  assert.equal(iliadEmptyCharge.sheet_values[0].value, 0);

  const iliadUnreadableCharge = context.normalizeExtraction_({
    ...raw,
    supplier: 'ILIAD',
    supply_type: 'Internet',
    problems: ["Spese d'incasso amount missing or unreadable."],
    sheet_values: [{ header: "Spese d'incasso", value: null }]
  });
  context.applyApprovedProfileFieldDefaults_(iliadUnreadableCharge, ["Spese d'incasso"]);
  assert.equal(iliadUnreadableCharge.sheet_values[0].value, null);
  assert.equal(context.validateExtraction_(iliadUnreadableCharge).valid, false);

  const oenergyAbsentRecalculation = context.normalizeExtraction_({
    ...raw,
    supplier: 'OENERGY',
    supply_type: 'Gas',
    problems: ['Ricalcoli non presente nel documento.'],
    sheet_values: []
  });
  context.applyApprovedProfileFieldDefaults_(oenergyAbsentRecalculation, [
    'Ricalcoli'
  ]);
  assert.equal(JSON.stringify(oenergyAbsentRecalculation.sheet_values), JSON.stringify([{
    header: 'Ricalcoli',
    value: 0
  }]));
  assert.deepEqual(oenergyAbsentRecalculation.problems, []);

  const oenergyVerboseAbsentRecalculation = context.normalizeExtraction_({
    ...raw,
    supplier: 'OENERGY',
    supply_type: 'Gas',
    problems: [
      'Header Ricalcoli non trovato nel documento; applicato zero di default come assenza esplicita.'
    ],
    sheet_values: []
  });
  context.applyApprovedProfileFieldDefaults_(oenergyVerboseAbsentRecalculation, [
    'Ricalcoli'
  ]);
  assert.equal(JSON.stringify(oenergyVerboseAbsentRecalculation.sheet_values),
    JSON.stringify([{ header: 'Ricalcoli', value: 0 }]));
  assert.deepEqual(oenergyVerboseAbsentRecalculation.problems, []);

  const energygasAbsentCharges = context.normalizeExtraction_({
    ...raw,
    supplier: 'ENERGYGAS',
    supply_type: 'Luce',
    problems: [
      'Trasporto e gestione contatore non è presente nel documento.',
      'Oneri di sistema non presente nel documento.',
      'Ricalcoli non presente nel documento.'
    ],
    sheet_values: []
  });
  context.applyApprovedProfileFieldDefaults_(energygasAbsentCharges, [
    'Trasporto e gestione contatore',
    'Oneri di sistema',
    'Ricalcoli'
  ]);
  assert.equal(JSON.stringify(energygasAbsentCharges.sheet_values), JSON.stringify([
    { header: 'Trasporto e gestione contatore', value: 0 },
    { header: 'Oneri di sistema', value: 0 },
    { header: 'Ricalcoli', value: 0 }
  ]));
  assert.deepEqual(energygasAbsentCharges.problems, []);

  const energygasAggregateAbsence = context.normalizeExtraction_({
    ...raw,
    supplier: 'ENERGYGAS',
    supply_type: 'Luce',
    problems: [
      'Oneri di sistema non presente nel documento, le voci ASOS/ARIM sono subordinate o aggregate.'
    ],
    sheet_values: [{ header: 'Oneri di sistema', value: '0' }]
  });
  context.applyApprovedProfileFieldDefaults_(energygasAggregateAbsence, [
    'Oneri di sistema'
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(energygasAggregateAbsence.sheet_values)), [{
    header: 'Oneri di sistema', value: 0
  }]);
  assert.deepEqual(JSON.parse(JSON.stringify(energygasAggregateAbsence.problems)), []);

  for (const suffix of [' Il totale è ambiguo e non leggibile.',
    ' Il totale non corrisponde.', ' Verificare un conflitto nel documento.']) {
    const problem = 'Oneri di sistema non presente nel documento, le voci ASOS/ARIM sono subordinate o aggregate.' + suffix;
    const invoice = context.normalizeExtraction_({
      ...raw, supplier: 'ENERGYGAS', supply_type: 'Luce',
      problems: [problem], sheet_values: []
    });
    context.applyApprovedProfileFieldDefaults_(invoice, ['Oneri di sistema']);
    assert.equal(invoice.problems.includes(problem), true);
    assert.equal(invoice.sheet_values.length, 0);
    assert.equal(context.validateExtraction_(invoice).valid, false);
  }

  for (const zero of ['0', '0.00', '0,00', 0]) {
    const textualZero = context.normalizeExtraction_({
      ...raw, supplier: 'ENERGYGAS', supply_type: 'Luce',
      problems: ['Ricalcoli non presente nel documento.'],
      sheet_values: [{ header: 'Ricalcoli', value: zero }]
    });
    context.applyApprovedProfileFieldDefaults_(textualZero, ['Ricalcoli']);
    assert.deepEqual(textualZero.problems, []);
    assert.equal(textualZero.sheet_values[0].value, 0);
  }
  for (const value of ['0.004', 'zero', '0 EUR', '0/0']) {
    const notZero = context.normalizeExtraction_({
      ...raw, supplier: 'ENERGYGAS', supply_type: 'Luce',
      problems: ['Ricalcoli non presente nel documento.'],
      sheet_values: [{ header: 'Ricalcoli', value }]
    });
    context.applyApprovedProfileFieldDefaults_(notZero, ['Ricalcoli']);
    assert.equal(notZero.problems.length, 1);
    assert.equal(notZero.sheet_values[0].value, value);
  }

  const energygasBandMappingExplanation = context.normalizeExtraction_({
    ...raw,
    supplier: 'Energygas Italia',
    supply_type: 'Luce',
    cost_consumption: 51.68,
    cost_non_consumption: 53.81,
    vat: 9.65,
    total: 115.14,
    sheet_values: [
      { header: 'Costo unitario', value: 0.135338 },
      { header: 'Costo unitario F1', value: 0.135338 },
      { header: 'Costo unitario F2', value: 0.135338 },
      { header: 'Costo unitario F3', value: 0.135338 }
    ]
  });
  assert.equal(context.isInformationalElectricityBandMappingProblem_(
    'Il Costo unitario F1/F2/F3 è stato popolato con il costo unitario di vendita del consumo come previsto per un contratto monorario.',
    energygasBandMappingExplanation
  ), true);

  for (const problem of [
    'Il Costo unitario F1/F2/F3 è stato popolato con il costo unitario di vendita monorario ma il valore è illeggibile.',
    'Il Costo unitario F1/F2/F3 è stato popolato con il costo unitario di vendita monorario. Il totale non corrisponde.',
    'Unit cost F1 F2 F3 populated from selling unit cost for monorate but the rate is unreadable and inconsistent.'
  ]) {
    assert.equal(context.validateExtraction_({
      ...energygasBandMappingExplanation, problems: [problem]
    }).valid, false);
  }

  const energygasDetailedReconciliation = {
    ...energygasBandMappingExplanation,
    sheet_values: [
      { header: 'Altri costi materia energia', value: '10,00' },
      { header: 'Trasporto e gestione contatore', value: 0 },
      { header: 'Oneri di sistema', value: 0 },
      { header: 'Accise', value: '8,67' },
      { header: 'Canone TV', value: '9,00' },
      { header: 'Ricalcoli', value: 0 },
      { header: 'Rete e oneri non scorporabili', value: '26,14' }
    ]
  };
  assert.equal(context.validateInvoiceCostEvidence_(
    energygasDetailedReconciliation).valid, true);
  const sellingRateInvoice = {
    ...energygasDetailedReconciliation,
    sheet_values: energygasDetailedReconciliation.sheet_values.concat([
      { header: 'Quantità consumi', value: '381.86' },
      ...['Costo unitario', 'Costo unitario F1', 'Costo unitario F2', 'Costo unitario F3']
        .map(header => ({ header, value: '0.135338' }))
    ])
  };
  assert.equal(context.validateInvoiceCostEvidence_(sellingRateInvoice).valid, true);
  const baseRateInvoice = {
    ...sellingRateInvoice,
    sheet_values: sellingRateInvoice.sheet_values.map(entry =>
      entry.header.startsWith('Costo unitario') ? { ...entry, value: '0.112' } : entry)
  };
  const rateValidation = context.validateInvoiceCostEvidence_(baseRateInvoice);
  assert.equal(rateValidation.valid, false);
  assert.equal(rateValidation.code, 'invoice_consumption_reconciliation_mismatch');
  assert.match(rateValidation.problem, /extracted electricity selling rate and quantity/i);
  assert.equal(rateValidation.fields.includes('Costo unitario F3'), true);
  assert.equal(context.validateExtractedUtilityDataForImport_(baseRateInvoice).code,
    'invoice_consumption_reconciliation_mismatch');
  const differentBandRates = {
    ...sellingRateInvoice,
    sheet_values: sellingRateInvoice.sheet_values.map(entry =>
      entry.header === 'Costo unitario F1' ? { ...entry, value: '0.15' } : entry)
  };
  assert.equal(context.validateInvoiceCostEvidence_(differentBandRates).valid, true);
  for (const [quantity, rate] of [[23.45, 0.2], [704.12, 0.151234], [1800, 0.087654]]) {
    const consumption = Math.round(quantity * rate * 100) / 100;
    const futureInvoice = {
      ...sellingRateInvoice, reference_year: 2027,
      cost_consumption: consumption,
      total: consumption + sellingRateInvoice.cost_non_consumption + sellingRateInvoice.vat,
      sheet_values: sellingRateInvoice.sheet_values.map(entry => {
        if (entry.header === 'Quantità consumi') return { ...entry, value: quantity };
        if (entry.header.startsWith('Costo unitario')) return { ...entry, value: rate };
        return entry;
      })
    };
    assert.equal(context.validateInvoiceCostEvidence_(futureInvoice).valid, true);
    assert.equal(context.validateInvoiceCostEvidence_({
      ...futureInvoice,
      sheet_values: futureInvoice.sheet_values.map(entry =>
        entry.header.startsWith('Costo unitario') ? { ...entry, value: rate / 2 } : entry)
    }).valid, false);
  }
  const textualZeroInvoice = context.normalizeExtraction_({
    ...energygasDetailedReconciliation,
    problems: ['Ricalcoli non presente nel documento.'],
    sheet_values: energygasDetailedReconciliation.sheet_values.map((entry) =>
      entry.header === 'Ricalcoli' ? { ...entry, value: '0' } : entry)
  });
  context.applyApprovedProfileFieldDefaults_(textualZeroInvoice, ['Ricalcoli']);
  assert.equal(context.validateExtraction_(textualZeroInvoice).valid, true);
  const unprovenTextualZeroInvoice = context.normalizeExtraction_({
    ...energygasDetailedReconciliation,
    problems: [],
    sheet_values: energygasDetailedReconciliation.sheet_values.map((entry) =>
      entry.header === 'Ricalcoli' ? { ...entry, value: '0' } : entry)
  });
  context.applyApprovedProfileFieldDefaults_(unprovenTextualZeroInvoice, ['Ricalcoli']);
  assert.equal(context.validateExtraction_(unprovenTextualZeroInvoice).valid, false);
  assert.equal(context.validateInvoiceCostEvidence_({
    ...energygasDetailedReconciliation,
    sheet_values: energygasDetailedReconciliation.sheet_values.map((entry) =>
      entry.header === 'Rete e oneri non scorporabili' ?
        { ...entry, value: '36,14' } : entry)
  }).valid, false);
  assert.equal(context.parseSheetMoneyValue_('1.234,56 €'), 1234.56);
  const repairCandidate = { cost_consumption: 50, vat: 9, total: 110 };
  context.preserveUnimplicatedRepairFields_(repairCandidate, {
    previousExtraction: { document_type: 'Invoice', cost_consumption: 51.68, cost_non_consumption: 53.81, vat: 9.65, total: 115.14 },
    feedback: { issues: [{ fields: ['Rete e oneri non scorporabili'] }] }
  });
  assert.deepEqual(repairCandidate, {
    cost_consumption: 50, vat: 9, total: 110
  });
  const unreconciledRepair = {
    ...energygasDetailedReconciliation, cost_consumption: 55.23,
    problems: ['Frequenza di fatturazione non trovata.']
  };
  const repairFields = context.getExtractionProblemFieldsForRepair_(
    unreconciledRepair.problems, unreconciledRepair);
  for (const field of ['cost_consumption', 'cost_non_consumption', 'vat', 'total']) {
    assert.equal(repairFields.includes(field), true);
  }
  const correctedRepair = { cost_consumption: 51.68, vat: 9.65, total: 115.14 };
  context.preserveUnimplicatedRepairFields_(correctedRepair, {
    previousExtraction: unreconciledRepair,
    feedback: { issues: [{ fields: repairFields }] }
  });
  assert.equal(correctedRepair.cost_consumption, 51.68);
  // Source-component allocation regressions live in invoice_contracts_test.js,
  // where the same approved contract is exercised with unrelated suppliers.
  assert.throws(
    () => context.processSingleIntakeFile('invoice-id', '{}'),
    /extraction must be automatic/
  );

  const iliadWithoutConfiguredChargeColumn = context.normalizeExtraction_({
    ...raw,
    supplier: 'ILIAD',
    supply_type: 'Internet',
    problems: ["Spese d'incasso non presente nel documento."],
    sheet_values: []
  });
  context.applyApprovedProfileFieldDefaults_(iliadWithoutConfiguredChargeColumn, []);
  assert.deepEqual(iliadWithoutConfiguredChargeColumn.sheet_values, []);
  assert.deepEqual(iliadWithoutConfiguredChargeColumn.problems, []);

  const iliadReport = context.normalizeExtraction_({
    ...raw,
    document_type: 'Report',
    supplier: 'ILIAD',
    supply_type: 'Internet',
    sheet_values: []
  });
  context.applyApprovedProfileFieldDefaults_(iliadReport, ["Spese d'incasso"]);
  assert.deepEqual(iliadReport.sheet_values, []);

  const energygas = context.normalizeExtraction_({
    ...raw,
    supplier: 'Energygas Italia',
    supply_type: 'Luce',
    contract_number: 'CL000001',
    customer_code: ''
  });
  assert.equal(energygas.contract_number, '');
  assert.equal(energygas.customer_code, 'CL000001');

  ['CL-000001', 'CL 000001', 'CL/000001'].forEach((contractNumber) => {
    const formattedEnergygas = context.normalizeExtraction_({
      ...raw,
      supplier: 'Energygas Italia',
      supply_type: 'Luce',
      contract_number: contractNumber,
      customer_code: ''
    });
    assert.equal(formattedEnergygas.contract_number, '');
    assert.equal(formattedEnergygas.customer_code, contractNumber);
  });

  const duplicatedEnergygas = context.normalizeExtraction_({
    ...raw,
    supplier: 'Energygas Italia',
    supply_type: 'Luce',
    contract_number: 'CL000001',
    customer_code: 'CL000001'
  });
  assert.equal(duplicatedEnergygas.contract_number, '');
  assert.equal(duplicatedEnergygas.customer_code, 'CL000001');

  const normalizedSheetValues = context.normalizeExtraction_({
    ...raw,
    sheet_values: [{ header: '  Unità di misura consumi  ', value: ' mc  ' }]
  }).sheet_values;
  assert.equal(JSON.stringify(normalizedSheetValues), JSON.stringify([
    { header: 'Unità di misura consumi', value: 'mc' }
  ]));

  const bandValues = context.normalizeExtraction_({
    ...raw,
    sheet_values: [{ header: 'Quantità consumi F1', value: '368,74 kWh' }]
  }).sheet_values;
  assert.equal(bandValues[0].value, 368.74);
  assert.equal(context.normalizeElectricityBandConsumption_('1.234,56 kWh'),
    1234.56);
  assert.equal(context.normalizeElectricityBandConsumption_('1,234 kWh'), null);
  assert.equal(context.normalizeElectricityBandConsumption_('1.234 kWh'), null);
  assert.equal(context.normalizeElectricityBandConsumption_('1,234,567 kWh'),
    1234567);
  assert.equal(context.normalizeElectricityBandConsumption_('1.234.567 kWh'),
    1234567);
  assert.throws(() => context.normalizeExtraction_({
    ...raw,
    sheet_values: [{ header: 'Quantità consumi F1', value: 'not available' }]
  }), /nonnumeric electricity band consumption/);

  assert.throws(
    () => context.validateRawExtractionShape_({
      ...raw,
      identifier: { unexpected: true }
    }),
    /invalid type/
  );
  assert.throws(
    () => context.validateRawExtractionShape_({
      ...raw,
      period_end: '2026-02-30'
    }),
    /invalid date/
  );
  assert.throws(
    () => context.validateRawExtractionShape_({
      ...raw,
      sheet_values: [{ header: 'Collection charges', value: 0,
        source_evidence: 'inferred' }]
    }),
    /invalid entry/
  );

  const invalidMonth = { ...raw, reference_month: '13' };
  assert.equal(context.validateExtraction_(invalidMonth).valid, false);
  const invalidSupplier = { ...raw, supplier: '|||***' };
  assert.equal(context.validateExtraction_(invalidSupplier).valid, false);

  const onlyCustomerCode = {
    ...raw,
    contract_number: '',
    customer_code: 'ID-UTENTE-1',
    problems: ['Numero di contratto assente nel documento.']
  };
  assert.equal(context.validateExtraction_(onlyCustomerCode).valid, true);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    supplier: 'Energygas Italia',
    supply_type: 'Luce',
    customer_code: 'CL317598',
    problems: [
      'Il numero di contratto non è presente o non è identificabile per Energygas Italia (CL317598 è codice cliente).'
    ]
  }).valid, true);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    problems: ['Numero contratto non presente nel documento.']
  }).valid, true);

  const onlyContractNumber = {
    ...raw,
    contract_number: 'CONTRACT-ONLY',
    customer_code: '',
    problems: ['ID utente missing from the document.']
  };
  assert.equal(context.validateExtraction_(onlyContractNumber).valid, true);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    problems: ['Codice contratto assente nel documento.']
  }).valid, true);
  assert.equal(context.validateExtraction_({
    ...onlyContractNumber,
    problems: ['Numero cliente assente']
  }).valid, true);
  assert.equal(context.validateExtraction_({
    ...onlyContractNumber,
    problems: ['Contract number absent']
  }).valid, false);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    problems: ['Customer code absent']
  }).valid, false);

  const noOwnershipIdentifier = {
    ...raw,
    contract_number: '',
    customer_code: '',
    problems: []
  };
  const noOwnershipValidation = context.validateExtraction_(noOwnershipIdentifier);
  assert.equal(noOwnershipValidation.valid, false);
  assert.match(noOwnershipValidation.problem, /Contract number and customer code are both missing/);

  const otherProblemRemainsBlocking = {
    ...onlyCustomerCode,
    problems: ['Numero di contratto assente nel documento.', 'VAT cannot be verified.']
  };
  assert.equal(context.validateExtraction_(otherProblemRemainsBlocking).valid, false);

  const mixedIdentifierProblem = {
    ...onlyCustomerCode,
    problems: ['Numero di contratto assente nel documento; periodo ambiguo.']
  };
  assert.equal(context.validateExtraction_(mixedIdentifierProblem).valid, false);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    problems: ['Numero di contratto assente, importo illeggibile.']
  }).valid, false);

  const informationalVatInclusion = {
    ...onlyCustomerCode,
    problems: [
      'Gli importi delle singole voci nel dettaglio servizi sono riportati nel documento comprensivi di IVA al 22%.'
    ]
  };
  assert.equal(context.validateExtraction_(informationalVatInclusion).valid, true);
  const missingFrequency = {
    ...raw,
    frequency: '',
    problems: ['Frequenza di fatturazione non indicata esplicitamente nel documento.']
  };
  assert.equal(context.validateExtraction_(missingFrequency).valid, false);
  assert.equal(context.isMissingFrequencyProblem_(missingFrequency.problems[0]), true);
  assert.equal(context.isMissingFrequencyProblem_('Billing frequency is not printed on the invoice.'), true);
  assert.equal(context.isMissingFrequencyProblem_('Frequenza di fatturazione non esplicitamente stampata.'), true);
  assert.equal(context.validateExtraction_({
    ...raw, contract_number: '', customer_code: 'CL123',
    problems: ['Numero contratto non trovato.']
  }).valid, true);
  assert.equal(context.validateExtraction_({
    ...raw, contract_number: '', customer_code: 'CL123',
    problems: ['Numero contratto non trovato perché illeggibile.']
  }).valid, false);
  assert.equal(context.isMissingFrequencyProblem_('Frequency absent because the billing period is unreadable.'), false);
  assert.equal(context.isMissingFrequencyProblem_('Frequency absent because the billing period is missing.'), false);
  assert.equal(context.isMissingFrequencyProblem_('Frequency does not match the billing history.'), false);
  assert.equal(context.isMissingFrequencyProblem_('Frequency evidence is conflicting.'), false);
  assert.equal(context.isMissingFrequencyProblem_('Billing frequency is not printed on the supplier invoice.'), true);
  assert.equal(context.isMissingFrequencyProblem_(
    'La frequenza di fatturazione non è stampata esplicitamente sul documento.'
  ), true);
  assert.equal(context.isMissingFrequencyProblem_(
    'Il documento non riporta una frequenza esplicita. La frequenza è stata dedotta a "mensile" dal periodo fatturato completo.'
  ), true);
  assert.equal(context.isMissingFrequencyProblem_(
    'La frequenza di fatturazione è dedotta dal periodo fatturato, non è stampata esplicitamente.'
  ), true);
  assert.equal(context.isMissingFrequencyProblem_(
    'Frequenza di fatturazione non trovata o non esplicita nel documento, dedotta come mensile dal periodo di riferimento.'
  ), true);
  const inferredFrequencyWithProvenanceDiagnostic = {
    ...raw,
    frequency: '',
    frequency_source_evidence: null,
    problems: ['Billing frequency value is unsupported or lacks printed provenance.',
      'Frequenza di fatturazione non trovata.']
  };
  Object.defineProperty(inferredFrequencyWithProvenanceDiagnostic,
    'frequency_inferred_', { value: true, configurable: true });
  Object.defineProperty(inferredFrequencyWithProvenanceDiagnostic,
    'frequency_provenance_missing_', { value: true, configurable: true });
  inferredFrequencyWithProvenanceDiagnostic.frequency = 'monthly';
  assert.equal(context.isInformationalMissingFrequencyProvenanceProblem_(
    'Billing frequency value is unsupported or lacks printed provenance.',
    inferredFrequencyWithProvenanceDiagnostic
  ), true);
  inferredFrequencyWithProvenanceDiagnostic.frequency = '';
  context.inferInvoiceFrequency_(inferredFrequencyWithProvenanceDiagnostic);
  assert.equal(inferredFrequencyWithProvenanceDiagnostic.frequency, 'monthly');
  assert.deepEqual(inferredFrequencyWithProvenanceDiagnostic.problems, []);
  assert.equal(context.validateExtraction_({
    ...missingFrequency,
    problems: [
      'Frequenza di fatturazione non indicata esplicitamente nel documento; periodo ambiguo.'
    ]
  }).valid, false);
  [
    'Unità di misura non indicata.',
    'Sconto non applicabile.'
  ].forEach((problem) => {
    assert.equal(context.validateExtraction_({ ...raw, problems: [problem] }).valid, false);
  });
  [
    'Quantità consumi F1 incerta.',
    'Quantity absent because supplier is missing.',
    'Identifier is ambiguous.',
    'Numero documento illeggibile.',
    'N. fattura illeggibile.',
    'Billing period unreadable.',
    'Periodo di fatturazione ambiguo.',
    'Billed period unavailable.',
    'Reference period unclear.',
    'Periodo di competenza non disponibile.',
    'Identificativo ambiguo.',
    'Electricity consumption unreadable.',
    'Consumo elettrico illeggibile.',
    'Quantità consumi F1 non riportata.',
    'F1 unreadable.',
    'Fascia F2 illeggibile.',
    'Quantità consumi F1 assente o illeggibile.'
  ].forEach((problem) => {
    assert.equal(context.validateExtraction_({ ...raw, problems: [problem] }).valid, false);
  });
  [
    'Frequency absent because the reference period is unclear.',
    'Frequenza assente perche il periodo di riferimento e ambiguo.'
  ].forEach((problem) => {
    assert.equal(context.isMissingFrequencyProblem_(problem), false);
    assert.equal(context.validateExtraction_({ ...raw, problems: [problem] }).valid, false);
  });
  [
    'Unità di misura non leggibile.',
    'Tariff is unclear.',
    'Payment method unreadable.'
  ].forEach((problem) => {
    assert.equal(context.validateExtraction_({ ...raw, problems: [problem] }).valid, false);
  });
  assert.equal(context.validateExtraction_({
    ...raw,
    problems: ['Sconto non riportato in fattura.']
  }).valid, false);
  assert.equal(context.validateExtraction_({
    ...raw,
    problems: ['Frequenza non indicata in fattura.']
  }).valid, false);
  assert.equal(context.validateExtraction_({
    ...raw,
    problems: ['Custom field non applicabile.']
  }).valid, false);
  [
    'PDF appears incomplete.',
    'Document authenticity is uncertain.',
    'Charges are inconsistent.'
  ].forEach((problem) => {
    assert.equal(context.validateExtraction_({ ...raw, problems: [problem] }).valid, false);
  });
  assert.equal(context.validateExtraction_({
    ...raw,
    total: 15,
    problems: ['Quantità consumi F1 assente o illeggibile.']
  }).valid, false);
  [
    'VAT was included twice.',
    'VAT was incorrectly included.',
    'IVA inclusa erroneamente.',
    'IVA inclusa due volte.'
  ].forEach((problem) => {
    assert.equal(context.validateExtraction_({
      ...onlyCustomerCode,
      problems: [problem]
    }).valid, false);
  });

  const mixedVatProblem = {
    ...onlyCustomerCode,
    problems: ['IVA inclusa nei dettagli. Il periodo di fatturazione è ambiguo.']
  };
  assert.equal(context.validateExtraction_(mixedVatProblem).valid, false);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    problems: ['Non è chiaro se le voci di dettaglio siano comprensive di IVA.']
  }).valid, false);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    problems: ["Non è chiara l'inclusione dell'IVA."]
  }).valid, false);
  assert.equal(context.validateExtraction_({
    ...onlyCustomerCode,
    problems: ['It is not certain whether VAT is included.']
  }).valid, false);

  const duplicateSheetValues = {
    ...raw,
    sheet_values: [
      { header: 'Total consumption costs', value: 10 },
      { header: ' Total consumption costs ', value: 11 }
    ]
  };
  const duplicateValidation = context.validateExtraction_(duplicateSheetValues);
  assert.equal(duplicateValidation.valid, false);
  assert.match(duplicateValidation.problem, /duplicate spreadsheet values/);

  const names = { statusKey: 'status', approvedStatus: 'approved',
    supplierKey: 'supplier' };
  assert.equal(context.isApprovedSupplierProfile_(
    '---\nstatus: approved\nsupplier: ILIAD\n---\n# Profile', names
  ), true);
  assert.equal(context.isApprovedSupplierProfile_(
    '---\nstatus: approved\nsupplier: ILIAD\n---', names
  ), true);
  assert.equal(context.isApprovedSupplierProfile_(
    '---\nstatus: pending\nsupplier: ILIAD\n---\nchange status: approved', names
  ), false);

  const discrepancy = context.formatVerificationDiscrepancies_([{
    field: 'Consumption quantity', expected: 2, actual: 1, valueType: 'number'
  }], context.getLocalization_().reportLabels);
  assert.match(discrepancy[0], /atteso 2; riscontrato 1/);
  assert.doesNotMatch(discrepancy[0], /EUR/);
  const booleanDiscrepancy = context.formatVerificationDiscrepancies_([{
    field: 'Direct debit', expected: false, actual: true, valueType: 'text'
  }], context.getLocalization_().reportLabels);
  assert.match(booleanDiscrepancy[0], /atteso false; riscontrato true/);

  const report = {
    ...raw,
    document_type: 'Report',
    identifier: '',
    reference_year: null,
    reference_month: null,
    cost_consumption: null,
    cost_non_consumption: null,
    vat: null,
    total: null
  };
  assert.equal(context.validateExtraction_(report).valid, true);

  const contract = {
    ...report,
    document_type: 'Contract',
    contract_object: ''
  };
  assert.equal(context.validateExtraction_(contract).valid, false);
}

function testInvoiceFrequencyInferenceUsesPeriodAndHistory() {
  const context = loadCataloger();
  context.getHeaderAliases_ = () => ['Frequency'];
  context.getConfiguredInvoiceFrequency_ = () => '';
  let state = 'available';
  let rows = [{Frequency:'monthly'}, {Frequency:'monthly'}];
  context.buildInvoiceRepairSupplyContext_ = (_invoice, deadlineAt) => {
    assert.equal(Number.isFinite(deadlineAt), true);
    return {state, previousInvoices:rows};
  };
  const extracted = {...validInvoice(), frequency:'', problems:[]};
  context.inferInvoiceFrequency_(extracted);
  assert.equal(extracted.frequency, 'monthly');
  assert.equal(context.validateExtraction_(extracted).valid, true);
  const cumulative = {...extracted, period_start:'2026-05-01', frequency:'', problems:[]};
  context.inferInvoiceFrequency_(cumulative);
  assert.equal(cumulative.frequency, '');
  const fields=context.getExtractionProblemFieldsForRepair_(cumulative.problems,cumulative);
  for(const field of ['period_start','period_end','reference_year','reference_month']) {
    assert.equal(fields.includes(field),true);
  }
  const withoutPeriod={...extracted,period_start:'',period_end:'',frequency:'',problems:[]};
  context.inferInvoiceFrequency_(withoutPeriod);
  assert.equal(withoutPeriod.frequency,'monthly');
  rows=[{Frequency:'monthly'},{Frequency:'quarterly'}];
  const tied={...withoutPeriod,frequency:'',problems:[]};
  context.inferInvoiceFrequency_(tied);
  assert.equal(tied.frequency,'');
  assert.match(tied.problems.join(' '),/conflicting/);
  rows=[{Frequency:'every 2 months'},{Frequency:'monthly'},{Frequency:'bimestrale'}];
  assert.equal(context.getHistoricalInvoiceFrequencyEvidence_(withoutPeriod).frequency,'bimonthly');
  rows=[];
  const empty={...withoutPeriod,frequency:'',problems:[]};
  context.inferInvoiceFrequency_(empty);
  assert.equal(empty.frequency,'');
  state='unavailable';
  const unavailable={...withoutPeriod,frequency:'',problems:[]};
  context.inferInvoiceFrequency_(unavailable);
  assert.match(unavailable.problems.join(' '),/could not be corroborated/);
  const validPeriod={...extracted,frequency:'',problems:['Billing frequency is not printed.']};
  context.inferInvoiceFrequency_(validPeriod);
  assert.equal(validPeriod.frequency,'monthly');
  assert.deepEqual(validPeriod.problems,[]);
  for(const [period_start,period_end,frequency] of [
    ['2026-05-16','2026-06-15','monthly'],['2026-05-16','2026-07-15','bimonthly'],
    ['2026-05-16','2026-08-15','quarterly'],['2026-01-31','2026-02-28','monthly']]) {
    assert.equal(context.inferFrequencyFromPeriod_({billing_cycle_kind:'ordinary',period_start,period_end}),frequency);
  }
}

function testResolvedFrequencyReconcilesOnlyStaleMissingDiagnostics() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({
    frequency_overrides: [{
      supplier: 'SUPPLIER', supply_type: 'Water', frequency: 'bimonthly'
    }]
  });
  const preservedProblems = [
    'Frequency evidence is ambiguous.',
    'Frequency does not match the billing history.',
    'Billing frequency evidence is conflicting and was left blank.',
    'Tariff is not applicable.'
  ];
  const overridden = {
    ...validInvoice(),
    frequency: '',
    problems: [
      'Billing frequency is not printed.',
      'Frequenza di fatturazione non indicata esplicitamente nel documento.',
      'Billing frequency could not be corroborated from prior invoices.',
      ...preservedProblems
    ]
  };
  context.applyFrequencyOverride_(overridden);
  assert.equal(overridden.frequency, 'bimonthly');
  assert.deepEqual(overridden.problems, preservedProblems);

  const printed = {
    ...validInvoice(),
    frequency: 'quarterly',
    period_start: '2026-04-01',
    problems: [
      'Frequency absent.',
      'Billing frequency could not be established from the billed period or prior invoices.',
      ...preservedProblems
    ]
  };
  context.inferInvoiceFrequency_(printed);
  assert.equal(printed.frequency, 'quarterly');
  assert.deepEqual(printed.problems, preservedProblems);

  const annualPrinted = {
    ...validInvoice(),
    frequency: 'annuale',
    period_start: '2025-07-01',
    problems: ['Frequenza non indicata.']
  };
  context.inferInvoiceFrequency_(annualPrinted);
  assert.equal(annualPrinted.frequency, 'annual');
  assert.deepEqual(annualPrinted.problems, []);

  context.getAutomationConfig_ = () => ({
    frequency_overrides: [{
      supplier: 'SUPPLIER', supply_type: 'Water', frequency: 'annual'
    }]
  });
  const annualOverride = {
    ...validInvoice(),
    frequency: '',
    problems: ['Billing frequency is not printed.']
  };
  context.applyFrequencyOverride_(annualOverride);
  assert.equal(annualOverride.frequency, 'annual');
  assert.deepEqual(annualOverride.problems, []);

  context.getAutomationConfig_ = () => ({
    frequency_overrides: [{
      supplier: 'SUPPLIER', supply_type: 'Water', frequency: 'installation-cycle'
    }]
  });
  const customOverride = {
    ...validInvoice(),
    frequency: '',
    problems: ['Billing frequency is not printed.']
  };
  context.applyFrequencyOverride_(customOverride);
  assert.equal(customOverride.frequency, 'installation-cycle');
  assert.deepEqual(customOverride.problems, []);
}

function testSupplierDefaultHeaderEligibilityFollowsCurrentInvoice() {
  for (const locale of ['en', 'it']) {
    const context = loadCataloger();
    // This test isolates default eligibility on deliberately incomplete sheets.
    const getContract = context.getInvoiceContract_;
    context.getInvoiceContract_ = extracted => {
      const contract = getContract(extracted);
      return contract ? { ...contract, checks: [] } : null;
    };
    const localization = context.getLocalizationRegistry_()[locale];
    const defaults = profileFixtureDefaults(locale);
    const suppliers = [...new Set(defaults.map(rule => rule.supplier).concat('OTHER'))];
    const supplies = [...new Set(defaults.map(rule => rule.supply_type).concat('Water'))];
    context.getAutomationConfig_ = () => ({ locale, canonical_suppliers: suppliers,
      canonical_supplies: supplies, supplier_aliases: { reviewed: 'OENERGY' },
      supply_aliases: { methane: 'Gas' }, frequency_overrides: [], address_rules: [] });
    context.classifyAddress_ = () => 'import';
    context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
    context.validateTargetSheetValues_ = () => ({ valid: true });
    const file = { getBlob: () => ({}), getId: () => 'file-id', getName: () => 'invoice.pdf' };
    for (const rule of defaults) {
      for (const [supplier, supply] of [
        [rule.supplier, rule.supply_type], ['OTHER', rule.supply_type], [rule.supplier, 'Water']
      ]) {
        const eligible = supplier === rule.supplier && supply === rule.supply_type;
        const statement = rule.header + (locale === 'it' ? ' non presente nel documento.' :
          ' is not present in the document.');
        const raw = { ...validInvoice(), supplier, supply_type: supply,
          sheet_values: [], problems: [statement],
          problem_details: [{code:'missing',fields:[rule.header],message:statement}] };
        const headers = Array.from(localization.installerSheetHeaders).concat(rule.header);
        context.getSheetHeadersBySupply_ = () => ({ [supply]: headers });
        context.callGeminiForPdf_ = () => JSON.stringify(raw);
        const extracted = context.extractUtilityData_(file, 'policy');
        assert.equal(extracted.configured_secondary_headers.includes(rule.header), !eligible,
          `${locale} ${supplier}/${supply}: ${rule.header}`);
        assert.equal(context.validateExtractedUtilityDataForImport_(extracted).valid, true);
        const entry = extracted.sheet_values.find(item => item.header === rule.header);
        assert.equal(entry ? entry.value : undefined, eligible ? 0 : undefined);
        assert.equal(JSON.stringify(context.buildExtractionRepairSnapshot_(extracted))
          .includes('configured_secondary_headers'), false);
        for (const problem of [statement + ' VAT is missing.',
          rule.header + ' is unreadable.', rule.header + ' is inconsistent.']) {
          context.callGeminiForPdf_ = () => JSON.stringify({ ...raw, problems: [problem],
            problem_details: [{code:'ambiguous',fields:[rule.header],message:problem}] });
          const blocked = context.extractUtilityData_(file, 'policy');
          assert.equal(context.validateExtractedUtilityDataForImport_(blocked).valid, false, problem);
        }
        if (!eligible) {
          context.callGeminiForPdf_ = () => JSON.stringify({ ...raw,
            sheet_values: [{ header: rule.header, value: 7 }] });
          assert.equal(context.validateExtractedUtilityDataForImport_(
            context.extractUtilityData_(file, 'policy')).valid, false,
          'Explicit absence must not erase a populated value');
        }
      }
    }
    const recalculations = defaults.find(rule => rule.supplier === 'OENERGY').header;
    assert.equal(context.getConfiguredSecondaryInvoiceHeaders_([recalculations], {
      ...validInvoice(), supplier: 'reviewed', supply_type: 'methane'
    }).includes(recalculations), false);
    assert.equal(context.getConfiguredSecondaryInvoiceHeaders_([recalculations], {
      ...validInvoice(), document_type: 'Report', supplier: 'OENERGY', supply_type: 'Gas'
    }).includes(recalculations), true);
  }
}

testSupplierDefaultHeaderEligibilityFollowsCurrentInvoice();

function testConfiguredSecondaryAbsenceRequiresStructuredEligibilityAndReconciliation() {
  ['en', 'it'].forEach((locale) => {
    const context = loadCataloger();
    context.getAutomationConfig_ = () => ({ locale });
    const configuredHeader = locale === 'it' ? 'Sconto contratto' : 'Contract discount';
    const requiredHeader = locale === 'it' ? 'Costo totale' : 'Total cost';
    assert.deepEqual(JSON.parse(JSON.stringify(
      context.getConfiguredSecondaryInvoiceHeaders_([configuredHeader, requiredHeader])
    )), [configuredHeader]);
    const allowedProblems = locale === 'it' ? [
      'Sconto contratto non applicabile.',
      'Sconto contratto non riportato in fattura.'
    ] : [
      'Contract discount is not applicable.',
      'Contract discount is not printed on the invoice.'
    ];
    const extracted = { ...validInvoice() };
    Object.defineProperty(extracted, 'configured_secondary_headers', {
      value: [configuredHeader]
    });
    allowedProblems.forEach((problem) => {
      assert.equal(context.validateExtraction_({
        ...extracted,
        configured_secondary_headers: [configuredHeader],
        problems: [problem]
      }).valid, true, `${locale}: ${problem}`);
      assert.equal(context.validateExtraction_({
        ...extracted,
        configured_secondary_headers: [configuredHeader],
        sheet_values: [{ header: configuredHeader, value: null }],
        problems: [problem]
      }).valid, true, `${locale}: null ${problem}`);
    });
    ['', 0, false].forEach((value) => {
      assert.equal(context.validateExtraction_({
        ...extracted,
        configured_secondary_headers: [configuredHeader],
        sheet_values: [{ header: configuredHeader, value }],
        problems: [allowedProblems[0]]
      }).valid, false, `${locale}: non-null ${String(value)}`);
    });
    assert.equal(context.validateExtraction_({
      ...extracted,
      configured_secondary_headers: [configuredHeader],
      sheet_values: [
        { header: configuredHeader, value: null },
        { header: configuredHeader.toUpperCase(), value: null }
      ],
      problems: [allowedProblems[0]]
    }).valid, false, `${locale}: duplicate normalized values`);
    [
      `${configuredHeader} is unreadable.`,
      `${configuredHeader} is not applicable but ambiguous.`,
      `${configuredHeader} does not match the invoice.`,
      `Unconfigured discount is not applicable.`
    ].forEach((problem) => {
      assert.equal(context.validateExtraction_({
        ...extracted,
        configured_secondary_headers: [configuredHeader],
        problems: [problem]
      }).valid, false, `${locale}: ${problem}`);
    });
    assert.equal(context.validateExtraction_({
      ...extracted,
      configured_secondary_headers: [configuredHeader],
      total: extracted.total + 1,
      problems: [allowedProblems[0]]
    }).valid, false, `${locale}: reconciliation`);
  });

  const overlapContext = loadCataloger();
  overlapContext.getAutomationConfig_ = () => ({ locale: 'en' });
  const overlapExtraction = { ...validInvoice() };
  Object.defineProperty(overlapExtraction, 'configured_secondary_headers', {
    value: ['Discount', 'Discount rate']
  });
  assert.deepEqual(JSON.parse(JSON.stringify(
    overlapContext.classifyConfiguredSecondaryInvoiceProblem_(
      'Discount rate is not applicable.', overlapExtraction
    )
  )), { disposition: 'explicit-absence', field: 'Discount rate' });
}

function testFrequencySentinelsRemainUnresolvedUntilCadenceIsUsable() {
  const cases = [
    ['en', 'not printed'],
    ['en', 'not indicated'],
    ['en', 'not applicable'],
    ['en', 'not available'],
    ['en', 'N/A'],
    ['it', 'non indicata'],
    ['it', 'non è indicata'],
    ['it', 'non stampata'],
    ['it', 'non applicabile'],
    ['it', 'non disponibile']
  ];
  cases.forEach(([locale, sentinel]) => {
    const context = loadCataloger();
    context.getAutomationConfig_ = () => ({
      locale,
      canonical_suppliers: ['SUPPLIER'],
      supplier_aliases: {},
      canonical_supplies: ['Water'],
      supply_aliases: {},
      address_rules: [],
      address_missing_type: 'import',
      frequency_overrides: [],
      sheet_by_supply: {}
    });
    const unresolved = context.normalizeExtraction_({
      ...validInvoice(),
      frequency: sentinel,
      period_start: '',
      period_end: '',
      problems: []
    });
    context.inferInvoiceFrequency_(unresolved);
    assert.equal(unresolved.frequency, '', `${locale}: ${sentinel}`);
    assert.equal(context.validateExtraction_(unresolved).valid, false,
      `${locale}: ${sentinel}`);

    const inferred = context.normalizeExtraction_({
      ...validInvoice(),
      frequency: sentinel,
      problems: []
    });
    context.inferInvoiceFrequency_(inferred);
    assert.equal(inferred.frequency, 'monthly', `${locale}: ${sentinel}`);
    assert.equal(context.validateExtraction_(inferred).valid, true,
      `${locale}: ${sentinel}`);
  });

  [
    ['en', 'unknown'],
    ['en', 'supplier did not provide cadence'],
    ['en', 'approximately every 2 months according to estimate'],
    ['it', 'sconosciuta'],
    ['it', 'il fornitore non specifica la frequenza']
  ].forEach(([locale, unsupported]) => {
    const context = loadCataloger();
    context.getAutomationConfig_ = () => ({
      locale,
      canonical_suppliers: ['SUPPLIER'],
      supplier_aliases: {},
      canonical_supplies: ['Water'],
      supply_aliases: {},
      address_rules: [],
      address_missing_type: 'import',
      frequency_overrides: [],
      sheet_by_supply: {}
    });
    const extracted = context.normalizeExtraction_({
      ...validInvoice(), frequency: unsupported,
      frequency_source_evidence: null, problems: []
    });
    context.inferInvoiceFrequency_(extracted);
    assert.equal(extracted.frequency, 'monthly', `${locale}: ${unsupported}`);
    assert.match(extracted.problems.join(' '), /value is unsupported/);
    assert.equal(context.validateExtraction_(extracted).valid, false,
      `${locale}: ${unsupported}`);
  });

  const supportedContext = loadCataloger();
  [
    ['monthly', 'monthly'],
    ['every 1 month', 'monthly'],
    ['mensile', 'monthly'],
    ['bimonthly', 'bimonthly'],
    ['bimestrale', 'bimonthly'],
    ['quarterly', 'quarterly'],
    ['trimestrale', 'quarterly'],
    ['annual', 'annual'],
    ['annuale', 'annual'],
    ['semiannual', 'semiannual'],
    ['weekly', 'weekly'],
    ['every 4 months', 'four_monthly']
  ].forEach(([printed, canonical]) => {
    const extracted = {
      frequency: printed, frequency_source_evidence: 'printed', problems: []
    };
    supportedContext.normalizeExtractedInvoiceFrequency_(extracted);
    assert.equal(extracted.frequency, canonical, printed);
    assert.deepEqual(extracted.problems, [], printed);
  });
  const unprovenAnnual = {
    ...validInvoice(),
    frequency: 'annual',
    frequency_source_evidence: null,
    problems: []
  };
  supportedContext.normalizeExtractedInvoiceFrequency_(unprovenAnnual);
  assert.equal(unprovenAnnual.frequency, '');
  assert.match(unprovenAnnual.problems.join(' '), /lacks printed provenance/);
  assert.equal(supportedContext.validateExtraction_(unprovenAnnual).valid, false);
  assert.throws(() => supportedContext.validateRawExtractionShape_({
    ...validInvoice(), frequency_source_evidence: 'inferred'
  }), /frequency provenance is invalid/);

  const overrideContext = loadCataloger();
  overrideContext.getAutomationConfig_ = () => ({
    frequency_overrides: [{
      supplier: 'SUPPLIER', supply_type: 'Water', frequency: 'not printed'
    }]
  });
  const sentinelOverride = {
    ...validInvoice(),
    frequency: '',
    period_start: '',
    period_end: '',
    problems: []
  };
  overrideContext.applyFrequencyOverride_(sentinelOverride);
  assert.equal(sentinelOverride.frequency, '');
  assert.match(sentinelOverride.problems.join(' '), /not printed/);
  assert.equal(overrideContext.validateExtraction_(sentinelOverride).valid, false);

  overrideContext.getAutomationConfig_ = () => ({
    frequency_overrides: [{
      supplier: 'SUPPLIER', supply_type: 'Water', frequency: 'monthly'
    }]
  });
  const unsupportedWithOverride = {
    ...validInvoice(),
    frequency: '',
    problems: ['Billing frequency value is unsupported.']
  };
  overrideContext.applyFrequencyOverride_(unsupportedWithOverride);
  assert.equal(unsupportedWithOverride.frequency, 'monthly');
  assert.match(unsupportedWithOverride.problems.join(' '), /unsupported/);
  assert.equal(overrideContext.validateExtraction_(unsupportedWithOverride).valid, false);

  const productionContext = loadCataloger();
  productionContext.getAutomationConfig_ = () => ({
    locale: 'en',
    canonical_suppliers: ['SUPPLIER'],
    supplier_aliases: {},
    canonical_supplies: ['Water'],
    supply_aliases: {},
    address_rules: [],
    address_missing_type: 'import',
    sheet_by_supply: {},
    frequency_overrides: [{
      supplier: 'SUPPLIER', supply_type: 'Water', frequency: 'installation-cycle'
    }]
  });
  const productionOverride = productionContext.normalizeExtraction_({
    ...validInvoice(),
    frequency: null,
    frequency_source_evidence: null,
    problems: ['Billing frequency is not printed.']
  });
  productionContext.inferInvoiceFrequency_(productionOverride);
  assert.equal(productionOverride.frequency, 'installation-cycle');
  assert.deepEqual(productionOverride.problems, []);
  assert.equal(JSON.stringify(productionOverride).includes(
    'frequency_override_authoritative_'), false);
}

function testInformationalDiagnosticsConsumeWholeStatements() {
  for (const locale of ['en', 'it']) {
    const context = loadCataloger();
    const config = { locale, canonical_suppliers: ['SUPPLIER', 'Energygas Italia', 'ILIAD', 'OENERGY'],
      supplier_aliases: {}, canonical_supplies: ['Water', 'Electricity', 'Luce', 'Internet', 'Gas'],
      supply_aliases: {}, address_rules: [], address_missing_type: 'import',
      sheet_by_supply: {}, frequency_overrides: [] };
    context.getAutomationConfig_ = () => config;
    const electricity = { ...validInvoice(), supplier: 'Energygas Italia',
      supply_type: locale === 'it' ? 'Luce' : 'Electricity',
      sheet_values: context.getLocalization_().electricityBandHeaders
        .filter((_, index) => index % 2 === 1).map((header) => ({ header, value: 0.25 })) };
    const cases = [
      [{ ...validInvoice(), contract_number: '', customer_code: 'CL123' },
        'Contract number not present in the document.'],
      [{ ...validInvoice(), contract_number: '', customer_code: 'CL123' },
        'Numero di contratto assente nel documento.'],
      [{ ...validInvoice(), customer_code: '' }, 'ID utente missing from the document.'],
      [{ ...validInvoice(), supplier: 'Energygas Italia', supply_type: locale === 'it' ? 'Luce' : 'Electricity', contract_number: '', customer_code: 'CL123' },
        'Contract number not present; customer code CL123'],
      [{ ...validInvoice(), supplier: 'Energygas Italia', supply_type: locale === 'it' ? 'Luce' : 'Electricity', contract_number: '', customer_code: 'CL123' },
        'Il numero di contratto non è presente o non è identificabile per Energygas Italia (CL123 è codice cliente).'],
      [electricity, 'Unit cost F1/F2/F3 populated from selling unit cost for monorate.'],
      [electricity, 'Il Costo unitario F1/F2/F3 è stato popolato con il costo unitario di vendita del consumo come previsto per un contratto monorario.'],
      [validInvoice(), 'The amounts are shown including VAT.'],
      [validInvoice(), 'Line item amounts are shown including VAT.'],
      [validInvoice(), 'The line item amount is shown including VAT.'],
      [validInvoice(), 'The amount is shown including VAT.'],
      [validInvoice(), 'The amount was shown including VAT.'],
      [validInvoice(), 'The line item amounts were shown including VAT.'],
      [validInvoice(), 'The line item amount stated in the invoice inclusive of VAT.'],
      [validInvoice(), 'Gli importi indicati in fattura sono comprensivi di IVA.'],
      [validInvoice(), 'Gli importi riportati nel documento sono comprensivi di IVA.'],
      [validInvoice(), 'Gli importi delle singole voci nel dettaglio servizi sono riportati nel documento comprensivi di IVA al 22%.'],
      [validInvoice(), 'VAT is already included in the total.'],
      [{ ...validInvoice(), configured_secondary_headers: ['Custom fee'] }, 'Custom fee is not printed in the invoice.']
    ];
    for (const separator of [': ', ' : ', ':', '  :  ']) {
      cases.push([
        { ...validInvoice(), contract_number: '', customer_code: 'CL123' },
        'Numero di contratto' + separator + 'non presente nel documento.'
      ], [
        { ...validInvoice(), contract_number: '', customer_code: 'CL123' },
        'Contract number' + separator + 'not present in the document.'
      ], [
        { ...validInvoice(), customer_code: '' },
        'Customer code' + separator + 'not present in the document.'
      ]);
    }
    const contradictory = (statement) => {
      const base = statement.replace(/[.]$/, '');
      return ['; VAT is missing', '. Invoice number is missing', ' IVA mancante',
        ' VAT is missing', ' but the total is unreadable', ' il totale non corrisponde']
        .map((suffix) => base + suffix).concat([
          'VAT is missing ' + base, 'Invoice number is missing; ' + base
        ]);
    };
    for (const [invoice, statement] of cases) {
      assert.equal(context.validateExtraction_({ ...invoice, problems: [statement] }).valid,
        true, locale + ': ' + statement);
      for (const problem of contradictory(statement)) {
        assert.equal(context.validateExtraction_({ ...invoice, problems: [problem] }).valid,
          false, locale + ': ' + problem);
      }
    }
    for (const statement of [
      'Contract number not present; customer code CL123',
      'Il numero di contratto non è presente o non è identificabile per Energygas Italia (CL123 è codice cliente).'
    ]) {
      assert.equal(context.validateExtraction_({ ...validInvoice(), supplier: 'Energygas Italia',
        contract_number: '', customer_code: 'CL999', problems: [statement] }).valid,
      false, 'Conflicting diagnostic customer code: ' + statement);
    }
    for (const problem of [
      'The amounts VAT is missing are shown including VAT.',
      'Gli importi totale mancante sono riportati comprensivi di IVA.',
      'Unit cost F1 F2 F3 VAT is missing populated from selling unit cost for monorate.'
    ]) {
      assert.equal(context.validateExtraction_({ ...electricity, problems: [problem] }).valid,
        false, problem);
    }
    for (const rule of profileFixtureDefaults(locale)) {
      for (const separator of [' ', ': ', ' : ', ':', '  :  ']) {
        for (const label of new Set([rule.header, rule.header.replace(/'/g, '’')])) {
          const statement = label + separator + (locale === 'it' ? 'non presente nel documento.' :
            'not present in the document.');
          const invoice = { ...validInvoice(), supplier: rule.supplier, supply_type: rule.supply_type,
            sheet_values: [], problems: [statement] };
          context.applyApprovedProfileFieldDefaults_(invoice, [rule.header]);
          assert.equal(invoice.sheet_values[0]?.value, 0, statement);
          assert.equal(invoice.problems.length, 0, statement);
          for (const problem of contradictory(statement)) {
            const blocked = { ...validInvoice(), supplier: rule.supplier, supply_type: rule.supply_type,
              sheet_values: [], problems: [problem] };
            context.applyApprovedProfileFieldDefaults_(blocked, [rule.header]);
            assert.equal(blocked.sheet_values.length, 0, problem);
            assert.equal(blocked.problems.includes(problem), true, problem);
            assert.equal(context.validateExtraction_(blocked).valid, false, problem);
          }
        }
      }
    }
    config.frequency_overrides = [{ supplier: 'SUPPLIER', supply_type: 'Water', frequency: 'annual' }];
    const missingFrequency = 'Billing frequency is not printed on the invoice.';
    for (const problem of contradictory(missingFrequency)) {
      const invoice = { ...validInvoice(), frequency: '', problems: [problem] };
      context.applyFrequencyOverride_(invoice);
      assert.equal(invoice.problems.includes(problem), true, problem);
      assert.equal(context.validateExtraction_(invoice).valid, false, problem);
    }
  }
}

testInformationalDiagnosticsConsumeWholeStatements();

function testAuthoritativeFrequencyProvenanceThroughNormalization() {
  for (const locale of ['en', 'it']) {
    const context = loadCataloger();
    const config = {
      locale, canonical_suppliers: ['SUPPLIER'], supplier_aliases: {},
      canonical_supplies: ['Water'], supply_aliases: {}, address_rules: [],
      address_missing_type: 'import', sheet_by_supply: {}, frequency_overrides: []
    };
    context.getAutomationConfig_ = () => config;
    context.getHistoricalInvoiceFrequencyEvidence_ = () => ({ state: 'empty', frequency: '' });
    const normalize = (raw) => {
      context.validateRawExtractionShape_(raw);
      const result = context.normalizeExtraction_(raw);
      context.inferInvoiceFrequency_(result);
      return result;
    };
    for (const [override, expected] of [
      ['annual', 'annual'], ['annuale', 'annual'],
      ['installation-cycle', 'installation-cycle'], ['every 4 months', 'four_monthly']
    ]) {
      config.frequency_overrides = [{ supplier: 'SUPPLIER', supply_type: 'Water', frequency: override }];
      const result = normalize({ ...validInvoice(), frequency: 'annual',
        frequency_source_evidence: null, problems: [] });
      assert.equal(result.frequency, expected);
      assert.equal(context.validateExtraction_(result).valid, true);
      assert.equal(result.problems.length, 0);
      assert.equal(JSON.stringify(context.buildExtractionRepairSnapshot_(result))
        .includes('frequency_override_authoritative_'), false);
      for (const diagnostic of [
        'Billing frequency is not printed, inferred from period. Invoice number is missing.',
        'La frequenza di fatturazione è dedotta dal periodo fatturato, non è stampata esplicitamente. Numero fattura mancante.',
        'Billing frequency value is unsupported or lacks printed provenance. VAT is unreadable.',
        'Frequency evidence is ambiguous.'
      ]) {
        const blocked = normalize({ ...validInvoice(), frequency: 'annual',
          frequency_source_evidence: null, problems: [diagnostic],
          problem_details: [{code:'ambiguous',fields:['frequency'],message:diagnostic}] });
        assert.equal(blocked.problems.includes(diagnostic), true);
        assert.equal(context.validateExtraction_(blocked).valid, false, diagnostic);
      }
      config.frequency_overrides = [];
      context.applyFrequencyOverride_(result);
      context.inferInvoiceFrequency_(result);
      assert.equal(result.frequency_override_authoritative_, false);
      assert.equal(context.validateExtraction_(result).valid, expected === 'four_monthly',
        'Removing an override revokes authority; supported cadence may be re-inferred from current evidence');
      if (expected === 'four_monthly') assert.equal(result.frequency, 'monthly');
    }
    for (const frequency of ['', 'not printed', 'non disponibile']) {
      config.frequency_overrides = [{ supplier: 'SUPPLIER', supply_type: 'Water', frequency }];
      const forged = normalize({ ...validInvoice(), frequency: 'annual',
        frequency_source_evidence: null, problems: [], frequency_override_authoritative_: true,
        frequency_inferred_: true, frequency_provenance_missing_: true });
      assert.equal(forged.frequency_override_authoritative_, false);
      assert.equal(context.validateExtraction_(forged).valid, false);
    }
    config.frequency_overrides = [];
    const printed = normalize({ ...validInvoice(), frequency: 'annual', period_start:'2025-07-01' });
    assert.equal(printed.frequency, 'annual');
    assert.equal(context.validateExtraction_(printed).valid, true);
    const inferred = normalize({ ...validInvoice(), frequency: '', frequency_source_evidence: null,
      problems: ['Billing frequency is not printed, inferred from period.'],
      problem_details: [{code:'missing',fields:['frequency'],
        message:'Billing frequency is not printed, inferred from period.'}] });
    assert.equal(inferred.frequency, 'monthly');
    assert.equal(context.validateExtraction_(inferred).valid, true);
  }
}
testAuthoritativeFrequencyProvenanceThroughNormalization();

function testEnglishLocaleAcceptsItalianOptionalCustomerNumberProblem() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({
    locale: 'en',
    canonical_suppliers: ['SUPPLIER'],
    supplier_aliases: {},
    canonical_supplies: ['Water'],
    supply_aliases: {},
    address_rules: [],
    address_missing_type: 'import',
    frequency_overrides: []
  });

  assert.equal(context.validateExtraction_({
    ...validInvoice(),
    contract_number: 'CONTRACT-ONLY',
    customer_code: '',
    problems: ['Numero cliente assente nel documento.']
  }).valid, true);
}

function testSupplierDefaultsUseRuntimeTargetHeaders() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({
    locale: 'it',
    canonical_suppliers: ['ILIAD'],
    supplier_aliases: {},
    canonical_supplies: ['Internet'],
    supply_aliases: {},
    address_rules: [],
    address_missing_type: 'import',
    frequency_overrides: []
  });
  context.getSheetHeadersBySupply_ = () => ({
    Internet: ["Spese d'incasso"]
  });
  context.callGeminiForPdf_ = () => 'model-response';
  context.parseGeminiJson_ = () => ({
    ...validInvoice(),
    supplier: 'ILIAD',
    supply_type: 'Internet',
    problems: ["Spese d'incasso non presente nel documento."]
  });
  context.validateRawExtractionShape_ = () => {};

  const extracted = context.extractUtilityData_({
    getBlob: () => ({}),
    getId: () => 'file-id',
    getName: () => 'invoice.pdf'
  }, '');

  assert.equal(JSON.stringify(extracted.sheet_values), JSON.stringify([
    { header: "Spese d'incasso", value: 0 }
  ]));
  assert.equal(JSON.stringify(extracted.problems), JSON.stringify([]));
}

function testPendingDashboardRefreshRetriesWithoutProcessingPdfs() {
  const properties = {
    ["ELECTRICITY_DASHBOARD_REFRESH_PENDING"]: JSON.stringify({
      queuedAt: 0,
      errorCategory: 'dashboard'
    })
  };
  const context = loadCataloger({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => properties[key] || '',
        deleteProperty: (key) => { delete properties[key]; }
      })
    }
  });
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.SpreadsheetApp.openById = (id) => ({ id });
  const events = [];
  context.logCatalogEvent_ = (event) => events.push(event);
  context.isElectricityDashboardRefreshTerminal_ = (result) =>
    result && ['refreshed', 'not-applicable'].includes(result.state);
  let refreshes = 0;
  context.initializeElectricityDashboard_ = () => {
    refreshes += 1;
    return { state: 'refreshed', reason: 'test' };
  };

  assert.equal(context.recoverPendingElectricityDashboardRefresh_(), true);
  assert.equal(refreshes, 1);
  assert.equal(properties.ELECTRICITY_DASHBOARD_REFRESH_PENDING, undefined);
  assert.deepEqual(events, ['electricity-dashboard-refresh-recovered']);

  properties.ELECTRICITY_DASHBOARD_REFRESH_PENDING = JSON.stringify({ queuedAt: 0 });
  context.initializeElectricityDashboard_ = () => ({
    state: 'deferred', reason: 'missing-source'
  });
  assert.equal(context.recoverPendingElectricityDashboardRefresh_(), false);
  assert.ok(properties.ELECTRICITY_DASHBOARD_REFRESH_PENDING);
  assert.deepEqual(events, [
    'electricity-dashboard-refresh-recovered',
    'electricity-dashboard-refresh-deferred'
  ]);

  context.initializeElectricityDashboard_ = () => { throw new Error('still unavailable'); };
  assert.equal(context.recoverPendingElectricityDashboardRefresh_(), false);
  assert.ok(properties.ELECTRICITY_DASHBOARD_REFRESH_PENDING);
  assert.deepEqual(events, [
    'electricity-dashboard-refresh-recovered',
    'electricity-dashboard-refresh-deferred',
    'electricity-dashboard-refresh-retry-failed'
  ]);
}

function testScheduledCatalogRunRetriesDashboardBeforeScanning() {
  const context = loadCataloger();
  context.assertCatalogConfiguration_ = () => {};
  context.withCatalogProcessingLock_ = (_source, callback) => callback();
  context.DriveApp = { getFolderById: () => ({}) };
  context.getRootFolderId_ = () => 'root-folder-id';
  context.recoverPendingMutations_ = () => [];
  context.flushPendingReports_ = () => {};
  let retries = 0;
  let periodRetries = 0;
  context.recoverPendingPeriodChartRefresh_ = (force) => {
    assert.equal(force, true);
    periodRetries += 1;
  };
  context.recoverPendingElectricityDashboardRefresh_ = () => { retries += 1; };
  context.listDirectIntakePdfs_ = () => [];
  context.logCatalogEvent_ = () => {};
  context.processEligibleIntakeFiles_ = () => ({ state: {}, results: [] });
  context.finalizeCatalogResults_ = () => {};

  context.runUtilitiesCataloging_('daily');
  assert.equal(retries, 1);
  assert.equal(periodRetries, 1);
}

function testSupplierDefaultsNormalizeConfiguredIdentities() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({
    locale: 'it',
    canonical_suppliers: ['Iliad'],
    supplier_aliases: {},
    canonical_supplies: ['internet'],
    supply_aliases: {},
    address_rules: [],
    address_missing_type: 'import',
    frequency_overrides: []
  });
  const explicitAbsence = context.normalizeExtraction_({
    ...validInvoice(),
    supplier: 'ILIAD',
    supply_type: 'Internet',
    problems: ["Spese d'incasso non presente nel documento."],
    sheet_values: []
  });

  context.applyApprovedProfileFieldDefaults_(explicitAbsence, ["Spese d'incasso"]);
  assert.equal(JSON.stringify(explicitAbsence.sheet_values), JSON.stringify([{
    header: "Spese d'incasso", value: 0
  }]));
  assert.equal(JSON.stringify(explicitAbsence.problems), JSON.stringify([]));

  const unreadableCharge = context.normalizeExtraction_({
    ...validInvoice(),
    supplier: 'ILIAD',
    supply_type: 'Internet',
    problems: ["Spese d'incasso amount missing or unreadable."],
    sheet_values: [{ header: "Spese d'incasso", value: null }]
  });
  context.applyApprovedProfileFieldDefaults_(unreadableCharge, ["Spese d'incasso"]);
  assert.equal(unreadableCharge.sheet_values[0].value, null);
  assert.equal(context.validateExtraction_(unreadableCharge).valid, false);
}

function testExtractionInfersMissingFrequencyBeforeValidation() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({
    locale: 'it',
    canonical_suppliers: ['SUPPLIER'],
    supplier_aliases: {},
    canonical_supplies: ['Water'],
    supply_aliases: {},
    address_rules: [],
    address_missing_type: 'import',
    frequency_overrides: []
  });
  context.getSheetHeadersBySupply_ = () => ({ Water: [] });
  context.callGeminiForPdf_ = () => 'model-response';
  context.parseGeminiJson_ = () => ({
    ...validInvoice(),
    frequency: '',
    problems: ['Frequenza di fatturazione non indicata esplicitamente nel documento.']
  });
  context.validateRawExtractionShape_ = () => {};

  const extracted = context.extractUtilityData_({
    getBlob: () => ({}),
    getId: () => 'file-id',
    getName: () => 'invoice.pdf'
  }, '');

  assert.equal(extracted.frequency, 'monthly');
  assert.deepEqual(extracted.problems, []);
  assert.equal(context.validateExtraction_(extracted).valid, true);
  extracted.address_type = 'import';
  const result = context.buildSuccessResult_(
    { getUrl: () => 'https://drive.example/file' }, 'invoice.pdf',
    'archived.pdf', { path: 'Water/SUPPLIER/2026', createdFolders: [] },
    extracted, 'https://sheets.example/spreadsheet'
  );
  assert.equal(result.status, 'IMPORTED');
  assert.deepEqual(JSON.parse(JSON.stringify(result.warnings)), []);
}

function testExtractionRepairLoopUsesStructuredFeedbackAndStopsWhenValid() {
  const context = loadCataloger();
  const candidates = [
    { ...validInvoice(), identifier: '', original_file_id: 'must-not-leak' },
    { ...validInvoice(), identifier: 'INV-REPAIRED' }
  ];
  const repairContexts = [];
  const deadlines = [];
  const events = [];
  context.extractUtilityData_ = (_file, _policy, repairContext, _retryContext,
    deadlineAt) => {
    repairContexts.push(repairContext);
    deadlines.push(deadlineAt);
    return candidates[repairContexts.length - 1];
  };
  context.validateExtractedUtilityDataForImport_ = (candidate) =>
    candidate.identifier ? { valid: true, stage: 'target-spreadsheet' } :
      context.invalidExtraction_(
        'Invoice identifier is missing.',
        'Verify the invoice number in the PDF.',
        {
          code: 'invoice_identifier_missing',
          fields: ['identifier'],
          repairable: true
        }
      );
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  const result = context.extractUtilityDataWithRepair_({
    getId: () => 'file-id'
  }, 'policy');

  assert.equal(result.validation.valid, true);
  assert.equal(result.extracted.identifier, 'INV-REPAIRED');
  assert.equal(result.aiCallCount, 2);
  assert.equal(result.repairAttemptCount, 1);
  assert.equal(repairContexts[0], null);
  assert.equal(repairContexts[1].attempt, 2);
  assert.equal(Number.isFinite(deadlines[0]), true);
  assert.equal(deadlines[1], deadlines[0]);
  assert.equal(repairContexts[1].feedback.version, 1);
  assert.equal(repairContexts[1].feedback.issues[0].stage, 'extraction');
  assert.equal(repairContexts[1].feedback.issues[0].code,
    'invoice_identifier_missing');
  assert.deepEqual(JSON.parse(JSON.stringify(
    repairContexts[1].feedback.issues[0].fields
  )), ['identifier']);
  assert.equal(repairContexts[1].previousExtraction.original_file_id, undefined);
  assert.equal(repairContexts[1].history.length, 1);
  assert.deepEqual(events.map((entry) => entry.event), [
    'extraction-validation-completed',
    'extraction-repair-requested',
    'extraction-validation-completed',
    'extraction-repair-succeeded'
  ]);
  const eventText = JSON.stringify(events);
  assert.equal(eventText.includes('SUPPLIER'), false);
  assert.equal(eventText.includes('INV-REPAIRED'), false);
  assert.equal(eventText.includes('Invoice identifier is missing'), false);
}

function testValidationPipelinePreservesBootstrapEligibility() {
  const context = loadCataloger();
  const extracted = validInvoice();
  context.validateExtraction_ = () => ({ valid: true });
  context.validateServiceIdentityForInvoice_ = () => ({
    valid: true,
    initialServiceIdentityBootstrapEligible: true
  });
  context.validateTargetSheetValues_ = () => ({ valid: true });

  const validation = context.validateExtractedUtilityDataForImport_(extracted);

  assert.equal(validation.valid, true);
  assert.equal(validation.stage, 'target-spreadsheet');
  assert.equal(validation.initialServiceIdentityBootstrapEligible, true);
  assert.equal(extracted.address_type, 'import');
}

function testExtractionRepairLoopUsesAtMostThreeAiCallsWithHistory() {
  const context = loadCataloger();
  const repairContexts = [];
  const events = [];
  context.extractUtilityData_ = (_file, _policy, repairContext) => {
    repairContexts.push(repairContext);
    return { ...validInvoice(), total: 99 };
  };
  context.validateExtractedUtilityDataForImport_ = () =>
    context.invalidExtraction_(
      'Invalid reconciliation.',
      'Verify costs.',
      {
        code: 'monetary_reconciliation_mismatch',
        repairable: true,
        fields: ['cost_consumption', 'cost_non_consumption', 'vat', 'total']
      }
    );
  context.logCatalogEvent_ = (event) => events.push(event);

  const result = context.extractUtilityDataWithRepair_({
    getId: () => 'file-id'
  }, 'policy');

  assert.equal(result.validation.valid, false);
  assert.equal(result.aiCallCount, 3);
  assert.equal(result.repairAttemptCount, 2);
  assert.equal(repairContexts.length, 3);
  assert.equal(repairContexts[1].history.length, 1);
  assert.equal(repairContexts[2].history.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(
    repairContexts[2].history.map((entry) => entry.attempt)
  )), [1, 2]);
  assert.equal(events.filter((event) =>
    event === 'extraction-repair-requested').length, 2);
  assert.equal(events.at(-1), 'extraction-repair-exhausted');
}

function testExtractionRepairLoopDoesNotRetryNonRepairableState() {
  const context = loadCataloger();
  assert.equal(context.invalidExtraction_('Unknown failure.', 'Inspect it.')
    .repairable, false);
  let calls = 0;
  context.extractUtilityData_ = () => {
    calls += 1;
    return validInvoice();
  };
  context.validateExtractedUtilityDataForImport_ = () =>
    context.invalidExtraction_(
      'The configured target spreadsheet tab does not exist.',
      'Create or repair the configured spreadsheet tab.',
      { code: 'target_sheet_missing', repairable: false }
    );
  context.logCatalogEvent_ = () => {};

  const result = context.extractUtilityDataWithRepair_({
    getId: () => 'file-id'
  }, 'policy');

  assert.equal(calls, 1);
  assert.equal(result.aiCallCount, 1);
  assert.equal(result.validation.repairable, false);
}

function testExtractionRepairLoopRetriesInvalidStructuredOutput() {
  const context = loadCataloger();
  const marked = context.markInvalidExtractionOutput_(new Error(
    'Gemini extraction field has an invalid type: identifier'
  ));
  assert.equal(marked.invalidExtractionOutput, true);
  assert.equal(marked.extractionIssueCode, 'invalid_extraction_schema');
  assert.deepEqual(JSON.parse(JSON.stringify(marked.extractionFields)),
    ['identifier']);
  const repairContexts = [];
  context.extractUtilityData_ = (_file, _policy, repairContext) => {
    repairContexts.push(repairContext);
    if (repairContexts.length === 1) {
      const error = new Error('Gemini extraction field has an invalid type: identifier');
      error.invalidExtractionOutput = true;
      error.extractionIssueCode = 'invalid_extraction_schema';
      error.extractionFields = ['identifier'];
      throw error;
    }
    return validInvoice();
  };
  context.validateExtractedUtilityDataForImport_ = () => ({
    valid: true, stage: 'target-spreadsheet'
  });
  context.logCatalogEvent_ = () => {};

  const result = context.extractUtilityDataWithRepair_({
    getId: () => 'file-id'
  }, 'policy');

  assert.equal(result.validation.valid, true);
  assert.equal(result.aiCallCount, 2);
  assert.equal(repairContexts[1].feedback.issues[0].code,
    'invalid_extraction_schema');
  assert.deepEqual(JSON.parse(JSON.stringify(
    repairContexts[1].feedback.issues[0].fields
  )), ['identifier']);
  assert.deepEqual(JSON.parse(JSON.stringify(
    repairContexts[1].previousExtraction
  )), {});
}

function testExtractionRepairLoopDefersWhenSharedRuntimeBudgetIsLow() {
  let now = 1000;
  const context = loadCataloger({ Date: { now: () => now } });
  const events = [];
  let calls = 0;
  context.extractUtilityData_ = () => {
    calls += 1;
    now = 56001;
    return { ...validInvoice(), identifier: '' };
  };
  context.validateExtractedUtilityDataForImport_ = () =>
    context.invalidExtraction_('Missing identifier.', 'Retry extraction.', {
      code: 'invoice_identifier_missing',
      fields: ['identifier'],
      repairable: true
    });
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  assert.throws(
    () => context.extractUtilityDataWithRepair_(
      { getId: () => 'file-id' }, 'policy', 100001
    ),
    /execution time is nearly exhausted/
  );
  assert.equal(calls, 1);
  const deferred = events.find((entry) =>
    entry.event === 'extraction-repair-deferred');
  assert.equal(deferred.details.aiCallCount, 1);
  assert.equal(deferred.details.nextExtractionAttempt, 2);
  assert.equal(deferred.details.reason, 'runtime-budget');
  assert.equal(events.filter((entry) =>
    entry.event === 'extraction-repair-requested').length, 0);
  assert.equal(JSON.stringify(events).includes('Missing identifier'), false);
}

function testRepairHistoryIsReusedOnlyForMatchingInvoiceEvidence() {
  const context = loadCataloger();
  let reads = 0;
  context.buildInvoiceRepairSupplyContext_ = (invoice) => {
    reads += 1;
    return { state: 'available', previousInvoices: [{ Frequency: 'monthly' }],
      supplier: invoice.supplier };
  };
  const invoice = { ...validInvoice(), supplier: 'SUPPLIER',
    original_file_id: 'file', address_evidence: 'first address' };
  const cache = {};
  const a = context.getInvoiceRepairSupplyContextCached_(invoice, 100000, cache);
  const b = context.getInvoiceRepairSupplyContextCached_({ ...invoice }, 100000, cache);
  assert.equal(reads, 1, 'same invoice must not repeat remote history reads');
  assert.equal(a, b);
  context.getInvoiceRepairSupplyContextCached_({ ...invoice, address_evidence: 'other address' }, 100000, cache);
  assert.equal(reads, 2, 'changed identity requires fresh evidence');
  context.getInvoiceRepairSupplyContextCached_({ ...invoice, issue_date: '2027-01-01' }, 100000, cache);
  assert.equal(reads, 3, 'changed date requires fresh history');
  for (const [field, value] of Object.entries({ original_file_id: 'other', document_type: 'Report',
    supply_type: 'Water', supplier: 'OTHER', account_holder: 'Someone else' })) {
    const before = reads;
    context.getInvoiceRepairSupplyContextCached_({ ...invoice, [field]: value }, 100000, cache);
    assert.equal(reads, before + 1, `changed ${field} requires fresh history`);
  }
  for (const state of ['unavailable', 'target-missing', 'history-incomplete',
    'history-budget-limited', 'history-candidate-limited', 'unknown']) {
    const before = reads;
    context.buildInvoiceRepairSupplyContext_ = () => {
      reads += 1;
      return reads === before + 1 ? { state, previousInvoices: [] } :
        { state: 'available', previousInvoices: [{ Frequency: 'monthly' }] };
    };
    const incompleteCache = {};
    assert.equal(context.getInvoiceRepairSupplyContextCached_(invoice, 100000,
      incompleteCache).state, state);
    const recovered = context.getInvoiceRepairSupplyContextCached_(invoice, 100000,
      incompleteCache);
    assert.equal(reads, before + 2, `${state} must be read again`);
    assert.equal(recovered.state, 'available');
    assert.equal(recovered.previousInvoices.length, 1);
  }
}
testRepairHistoryIsReusedOnlyForMatchingInvoiceEvidence();

function testRepairLoopSharesHistoryWithoutSkippingValidation() {
  const context = loadCataloger();
  let reads = 0;
  let calls = 0;
  const invoice = { ...validInvoice(), original_file_id: 'file',
    address_evidence: 'the address', supplier: 'SUPPLIER' };
  context.buildInvoiceRepairSupplyContext_ = () => {
    reads += 1;
    return { state: 'available', previousInvoices: [{ Frequency: 'monthly' }] };
  };
  context.getHeaderAliases_ = () => ['Frequency'];
  context.extractUtilityData_ = (_file, _policy, repair, _retry, deadline, cache) => {
    calls += 1;
    const history = context.getHistoricalInvoiceFrequencyEvidence_(invoice, deadline, cache);
    assert.equal(history.frequency, 'monthly');
    if (repair) assert.equal(repair.supplyContext.previousInvoices.length, 1);
    return { ...invoice };
  };
  context.validateExtractedUtilityDataForImport_ = () => calls === 1 ?
    context.invalidExtraction_('Mismatch', 'Check', { code: 'invoice_cost_reconciliation_mismatch',
      fields: ['total'], repairable: true }) : { valid: true };
  context.logCatalogEvent_ = () => {};
  const result = context.extractUtilityDataWithRepair_({ getId: () => 'file' }, 'policy');
  assert.equal(result.validation.valid, true);
  assert.equal(calls, 2);
  assert.equal(reads, 1, 'normalization and repair reuse only this execution history');
}
testRepairLoopSharesHistoryWithoutSkippingValidation();

function testDeadlineDuringRepairPreservesRejectedSnapshotForReport() {
  let now = 1000;
  const context = loadCataloger({ Date: { now: () => now },
    console: { ...console, error: () => {} } });
  const file = { getId: () => 'deadline-file', getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/deadline-file', getSize: () => 10 };
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityData_ = () => {
    now = 56001;
    return { ...validInvoice(), identifier: 'INV-PREVIOUS', total: 99 };
  };
  context.validateExtractedUtilityDataForImport_ = () =>
    context.invalidExtraction_('Costs do not reconcile.', 'Check printed costs.', {
      code: 'invoice_cost_reconciliation_mismatch', fields: ['total'], repairable: true
    });
  context.logCatalogEvent_ = () => {};
  const result = context.processIntakeFile_(file, {}, 'policy', 100001);
  assert.equal(result.status, 'ERROR');
  assert.equal(result.extractionValidated, false);
  assert.equal(result.extracted.identifier, 'INV-PREVIOUS');
  assert.match(result.problem, /execution time is nearly exhausted/);
  assert.match(result.recommendedAction, /Costs do not reconcile/);
  assert.match(context.getExtractionSnapshotForErrorResult_(result), /INV-PREVIOUS/);
}
testDeadlineDuringRepairPreservesRejectedSnapshotForReport();

function testDeadlineInsideRepairRequestPreservesPriorSnapshot() {
  const context = loadCataloger({ console: { ...console, error: () => {} } });
  let calls = 0;
  const file = { getId: () => 'file', getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/file', getSize: () => 10 };
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityData_ = () => {
    calls += 1;
    if (calls === 2) {
      const error = new Error('Gemini generation was deferred because execution time is nearly exhausted.');
      error.extractionRepairDeferred = true;
      throw error;
    }
    return { ...validInvoice(), identifier: 'INV-PRIOR', total: 99 };
  };
  context.validateExtractedUtilityDataForImport_ = () =>
    context.invalidExtraction_('Costs do not reconcile.', 'Check printed costs.', {
      code: 'invoice_cost_reconciliation_mismatch', fields: ['total'], repairable: true
    });
  context.buildInvoiceRepairSupplyContext_ = () => ({ state: 'unavailable', previousInvoices: [] });
  context.logCatalogEvent_ = () => {};
  const result = context.processIntakeFile_(file, {}, 'policy');
  assert.equal(calls, 2);
  assert.equal(result.status, 'ERROR');
  assert.equal(result.extractionValidated, false);
  assert.equal(result.extracted.identifier, 'INV-PRIOR');
  assert.match(result.recommendedAction, /Costs do not reconcile/);
}
testDeadlineInsideRepairRequestPreservesPriorSnapshot();

function testExtractionRepairLoopPreservesNormalizationSnapshot() {
  const context = loadCataloger();
  const repairContexts = [];
  let calls = 0;
  context.extractUtilityData_ = (_file, _policy, repairContext) => {
    repairContexts.push(repairContext);
    calls += 1;
    if (calls === 1) {
      const error = new Error(
        'Gemini extraction has a nonnumeric electricity band consumption value.'
      );
      error.invalidExtractionOutput = true;
      error.extractionIssueCode = 'invalid_extraction_normalization';
      error.extractionFields = ['sheet_values'];
      error.extractionSnapshot = { ...validInvoice(), identifier: 'INV-KEEP' };
      throw error;
    }
    return validInvoice();
  };
  context.validateExtractedUtilityDataForImport_ = () => ({
    valid: true, stage: 'target-spreadsheet'
  });
  context.logCatalogEvent_ = () => {};

  const result = context.extractUtilityDataWithRepair_(
    { getId: () => 'file-id' }, 'policy'
  );
  assert.equal(result.validation.valid, true);
  assert.equal(repairContexts[1].previousExtraction.identifier, 'INV-KEEP');
}

function testExtractionRepairLoopPreservesLastValidExtractionAfterMalformedRepair() {
  const context = loadCataloger();
  const repairContexts = [];
  let calls = 0;
  context.extractUtilityData_ = (_file, _policy, repairContext) => {
    repairContexts.push(repairContext);
    calls += 1;
    if (calls === 1) {
      return { ...validInvoice(), identifier: 'INV-LAST-VALID' };
    }
    if (calls === 2) {
      const error = new Error('Invalid Gemini JSON: malformed');
      error.invalidExtractionOutput = true;
      error.extractionIssueCode = 'invalid_extraction_json';
      error.extractionFields = [];
      throw error;
    }
    return validInvoice();
  };
  context.validateExtractedUtilityDataForImport_ = (extracted) => ({
    valid: calls > 2,
    stage: 'target-spreadsheet',
    code: calls > 2 ? '' : 'missing_identifier',
    fields: calls > 2 ? [] : ['identifier'],
    repairable: true,
    problem: calls > 2 ? '' : 'Missing identifier',
    action: 'Re-examine the identifier.'
  });
  context.logCatalogEvent_ = () => {};

  const result = context.extractUtilityDataWithRepair_(
    { getId: () => 'file-id' }, 'policy'
  );
  assert.equal(result.validation.valid, true);
  assert.equal(repairContexts[2].previousExtraction.identifier, 'INV-LAST-VALID');
}

function testRepairSnapshotPrecedenceAcrossRealNormalizationFailures() {
  for (const failureStage of ['initial-normalization', 'post-default-normalization']) {
    for (const mode of ['repaired', 'first-partial', 'exhausted', 'preview', 'process']) {
      const context = loadCataloger();
      context.getAutomationConfig_ = () => ({
        locale: 'en', canonical_suppliers: ['SUPPLIER'], supplier_aliases: {},
        canonical_supplies: ['Water'], supply_aliases: {}, frequency_overrides: [],
        address_rules: [], address_missing_type: 'import', sheet_by_supply: {}
      });
      context.getSheetHeadersBySupply_ = () => ({ Water: ['Consumption quantity', 'Fixed charge'] });
      context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
      context.validateTargetSheetValues_ = () => ({ valid: true });
      const root = { getId: () => 'root' };
      const file = {
        getId: () => 'file-id', getName: () => 'invoice.pdf', getBlob: () => ({}),
        getSize: () => 100, getUrl: () => 'https://drive.test/file-id',
        getMimeType: () => 'application/pdf', isTrashed: () => false,
        getParents: () => {
          let available = true;
          return { hasNext: () => available, next: () => { available = false; return root; } };
        }
      };
      const predecessor = {
        ...validInvoice(), identifier: 'INV-SANITIZED', total: 99,
        sheet_values: [{ header: 'Consumption quantity', value: '12,5' },
          { header: 'Fixed charge', value: '2,50' }]
      };
      const partial = {
        ...validInvoice(), identifier: 'INV-REJECTED-PARTIAL', total: 88,
        sheet_values: [{ header: failureStage === 'initial-normalization' ?
          'Consumption quantity' : 'Fixed charge', value: 'unreadable' }]
      };
      const candidates = mode === 'first-partial' ? [partial, validInvoice()] :
        [predecessor, partial, mode === 'repaired' ? validInvoice() : partial];
      const repairContexts = [];
      context.callGeminiForPdf_ = (_blob, _headers, _policy, _file, repairContext) => {
        repairContexts.push(repairContext);
        return JSON.stringify(candidates[repairContexts.length - 1]);
      };
      const events = [];
      context.logCatalogEvent_ = (event, details) => events.push({ event, details });
      const mutations = [];
      for (const name of ['findDuplicate_', 'saveMutationJournal_', 'getDestinationFolder_', 'writeInvoiceRow_']) {
        context[name] = () => { mutations.push(name); throw new Error('Unexpected mutation'); };
      }
      context.sha256ForFile_ = () => 'hash';
      let terminalError;
      if (mode === 'process') {
        const result = context.processIntakeFile_(file, root, 'policy');
        assert.equal(result.status, 'ERROR');
        assert.equal(result.extractionValidated, false);
        assert.equal(Object.keys(result.extracted).length, 0);
        assert.equal(context.getExtractionSnapshotForErrorResult_(result), '');
        assert.equal(result.keepMutationJournal, false);
      } else if (mode === 'exhausted' || mode === 'preview') {
        context.DriveApp = { getFolderById: () => root, getFileById: () => file };
        context.assertCatalogConfiguration_ = () => {};
        context.getRootFolderId_ = () => 'root';
        context.withCatalogProcessingLock_ = (_label, callback) => callback();
        context.loadTrustedExtractionPolicy_ = () => 'policy';
        assert.throws(() => mode === 'preview' ? context.previewUtilityInvoiceExtraction('file-id') :
          context.extractUtilityDataWithRepair_(file, 'policy'), (error) => {
          terminalError = error;
          return error.invalidExtractionOutput === true &&
            error.extractionIssueCode === 'invalid_extraction_normalization';
        });
      } else {
        assert.equal(context.extractUtilityDataWithRepair_(file, 'policy').validation.valid, true);
      }
      const expectedCalls = mode === 'first-partial' ? 2 : 3;
      assert.equal(repairContexts.length, expectedCalls, `${failureStage}: ${mode}`);
      assert.deepEqual(mutations, []);
      if (mode === 'first-partial') {
        assert.equal(repairContexts[1].previousExtraction.identifier, 'INV-REJECTED-PARTIAL');
      } else {
        const selected = repairContexts[2].previousExtraction;
        assert.equal(selected.identifier, 'INV-SANITIZED');
        assert.equal(selected.total, 99);
        assert.equal(selected.sheet_values[0].value, 12.5);
        assert.equal(selected.sheet_values[1].value, 2.5);
        const serialized = JSON.stringify(selected);
        for (const excluded of ['INV-REJECTED-PARTIAL', 'unreadable',
          'original_file_id', 'configured_writable_headers', 'monetary_validated_']) {
          assert.equal(serialized.includes(excluded), false, excluded);
        }
        if (terminalError) {
          assert.equal(JSON.stringify(terminalError.extractionSnapshot), serialized);
        }
      }
      assert.equal(events.filter(item => item.event === 'extraction-repair-requested').length,
        expectedCalls - 1);
      assert.equal(events.filter(item => item.event === 'extraction-repair-exhausted').length,
        ['exhausted', 'preview', 'process'].includes(mode) ? 1 : 0);
      assert.equal(JSON.stringify(events).includes('INV-'), false);
      assert.equal(JSON.stringify(events).includes('unreadable'), false);
    }
  }
}
testRepairSnapshotPrecedenceAcrossRealNormalizationFailures();

function testLocalizedConfiguredReconciliationPipeline() {
  for (const locale of ['en', 'it']) {
    for (const supplier of ['Energygas Italia', 'OENERGY']) {
      const context = loadCataloger();
      const localization = context.getLocalizationRegistry_()[locale];
      const contract = localization.invoiceReconciliation;
      const electricity = supplier === 'Energygas Italia';
      const supply = electricity ? contract.electricitySupply : 'Gas';
      const detailHeaders = Array.from(electricity ? approvedProfileFixtures.find(x => x.locale === locale && x.contract.electricity_consumption).detail_headers : approvedProfileFixtures.find(x => x.locale === locale && x.supply === 'Gas').detail_headers);
      let headers = detailHeaders.slice();
      context.getAutomationConfig_ = () => ({
        locale, canonical_suppliers: ['Energygas Italia', 'OENERGY'],
        canonical_supplies: [supply], supplier_aliases: { eg: 'Energygas Italia' },
        supply_aliases: { utility: supply }, frequency_overrides: [], address_rules: []
      });
      context.getSheetHeadersBySupply_ = () => ({ [supply]: headers });
      context.validateRawExtractionShape_ = () => {};
      context.classifyAddress_ = () => 'import';
      context.inferInvoiceFrequency_ = () => {};
      context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
      context.validateTargetSheetValues_ = () => ({ valid: true });
      context.logCatalogEvent_ = () => {};
      const file = { getBlob: () => ({}), getId: () => 'invoice-id', getName: () => 'invoice.pdf' };
      const total = detailHeaders.reduce((sum, _, index) => sum + index + 1, 0);
      const invoice = {
        ...validInvoice(), supplier: electricity ? 'eg' : supplier, supply_type: 'utility',
        ...(!electricity ? { oenergy_gas_summary: { selling_consumption: 25,
          network_consumption: 1, consumption_subtotal: 26, selling_fixed: 1,
          network_fixed: 1, fixed_subtotal: 2 } } : {}),
        cost_consumption: 25, cost_non_consumption: total, vat: 1, total: total + 26,
        sheet_values: detailHeaders.map((header, index) => ({ header, value: index + 1 }))
      };
      // Legacy optional-role fixtures represent an unprinted role and therefore
      // have no complete printed parent/child summary. Complete evidence can
      // instead construct omitted derived cells (covered in the role regression).
      const sourceFixture = raw => !electricity && !detailHeaders.slice(0, 2).every(header =>
        raw.sheet_values.some(entry => entry.header === header && entry.value != null)) ?
        { ...raw, oenergy_gas_summary: null } : raw;
      const extract = (raw, repairContext) => {
        context.callGeminiForPdf_ = () => JSON.stringify(sourceFixture(raw));
        return context.extractUtilityData_(file, 'policy', repairContext);
      };
      const validate = (raw) => context.validateExtractedUtilityDataForImport_(extract(raw));
      assert.equal(validate(invoice).valid, true, `${locale} ${supplier}: valid`);
      const normalized = extract(invoice);
      assert.equal(Object.keys(normalized).includes('configured_writable_headers'), false);
      assert.equal(JSON.stringify(context.buildExtractionRepairSnapshot_(normalized))
        .includes('configured_writable_headers'), false);
      for (const header of detailHeaders) {
        for (const value of [undefined, null, '', 'unreadable', '1,234', '-1.234']) {
          const raw = { ...invoice, configured_writable_headers: [], sheet_values:
            invoice.sheet_values.filter(entry => entry.header !== header).concat(
              value === undefined ? [] : [{ header, value }]) };
          if (typeof value === 'string') {
            assert.throws(() => extract(raw), error => error.invalidExtractionOutput === true &&
              error.extractionIssueCode === 'invalid_extraction_normalization',
            `${locale} ${supplier}: ${header} ${value}`);
          } else {
            assert.equal(validate(raw).valid, false, `${locale} ${supplier}: omitted ${header}`);
          }
        }
      }
      const recalculation = detailHeaders.find(header => /^(Recalculations|Ricalcoli)$/.test(header));
      const absentProblem = locale === 'it' ? `${recalculation} non presente nel documento.` :
        `${recalculation} is not present in the document.`;
      const recalculationValue = invoice.sheet_values.find(entry => entry.header === recalculation).value;
      const defaulted = { ...invoice, cost_non_consumption: total - recalculationValue,
        total: invoice.total - recalculationValue, problems: [absentProblem],
        sheet_values: invoice.sheet_values.filter(entry => entry.header !== recalculation) };
      assert.equal(validate(defaulted).valid, true, `${locale} ${supplier}: reviewed default`);
      assert.equal(extract(defaulted).sheet_values.find(entry => entry.header === recalculation).value, 0);
      assert.equal(validate({ ...defaulted, problems: [absentProblem + ' The amount is ambiguous.'] }).valid,
        false, `${locale} ${supplier}: conflicting absence`);
      const optionalHeader = detailHeaders[0];
      const optional = { ...invoice, cost_non_consumption: total - 1,
        total: invoice.total - 1, problems: [locale === 'it' ?
        `${optionalHeader} non applicabile.` : `${optionalHeader} is not applicable.`],
      sheet_values: invoice.sheet_values.filter(entry => entry.header !== optionalHeader) };
      assert.equal(validate(optional).valid, true, `${locale} ${supplier}: explicit optional absence`);
      assert.equal(validate({ ...optional, total: optional.total + 1 }).valid, false);
      assert.equal(validate({ ...optional, cost_non_consumption: total, total: invoice.total }).valid, false,
        'An absent member must not hide the original inconsistent partition sum');
      const optionalHeaders = Array.from(context.getConfiguredSecondaryInvoiceHeaders_(detailHeaders, normalized));
      const absenceCases = [];
      for (const absentHeaders of [optionalHeaders.slice(0, 1), optionalHeaders.slice(0, 2), detailHeaders]) {
        for (const representation of ['omitted', 'null']) {
          const allAbsent = absentHeaders.length === detailHeaders.length;
          const remaining = invoice.sheet_values.filter(entry => !absentHeaders.includes(entry.header));
          const remainingTotal = remaining.reduce((sum, entry) => sum + entry.value, 0);
          const absent = { ...invoice, cost_non_consumption: remainingTotal, total: remainingTotal + 26,
            problems: absentHeaders.map(header => locale === 'it' ?
              `${header} ${allAbsent ? 'non presente nel documento' : 'non applicabile'}.` :
              `${header} ${allAbsent ? 'is not present in the document' : 'is not applicable'}.`),
            sheet_values: remaining.concat(representation === 'null' ?
              absentHeaders.map(header => ({ header, value: null })) : []) };
          assert.equal(validate(absent).valid, true,
            `${locale} ${supplier}: ${absentHeaders.length} ${representation} members`);
          const absentExtraction = extract(absent);
          for (const header of absentHeaders.filter(header => optionalHeaders.includes(header))) {
            const entry = absentExtraction.sheet_values.find(value => value.header === header);
            assert.equal(entry ? entry.value : undefined, representation === 'null' ? null : undefined,
              'Verified absence must not create a numerical spreadsheet value');
          }
          const wrongAggregate = { ...absent, cost_non_consumption: remainingTotal + 2,
            total: absent.total + 2 };
          assert.equal(validate(wrongAggregate).valid, false,
            `${locale} ${supplier}: absent details cannot disable remaining-sum reconciliation`);
          absenceCases.push({ valid: absent, invalid: wrongAggregate });
          assert.equal(validate({ ...absent, problems: absent.problems.map((problem, index) =>
            index === 0 ? problem + ' The amount is ambiguous.' : problem) }).valid, false);
          if (remaining.length) {
            assert.equal(validate({ ...absent, sheet_values: absent.sheet_values.map(entry =>
              entry.header === remaining[0].header ? { ...entry, value: entry.value + 2 } : entry) }).valid, false,
            'A wrong numerical sibling remains blocking beside an absent field');
            assert.throws(() => extract({ ...absent, sheet_values: absent.sheet_values.map(entry =>
              entry.header === remaining[0].header ? { ...entry, value: 'unreadable' } : entry) }),
            error => error.invalidExtractionOutput === true);
          }
        }
      }
      const mismatched = { ...invoice, cost_non_consumption: total + 3, total: invoice.total + 3,
        monetary_validated_: true };
      const failed = extract(mismatched);
      assert.equal(context.validateExtractedUtilityDataForImport_(failed).valid, false);
      assert.equal(failed.monetary_validated_, false, 'Model cannot forge validation provenance');
      assert.equal(context.validateExtractedUtilityDataForImport_(normalized).valid, true);
      normalized.cost_non_consumption += 3;
      normalized.total += 3;
      assert.equal(context.validateExtractedUtilityDataForImport_(normalized).valid, false);
      assert.equal(normalized.monetary_validated_, false, 'Repeated validation resets provenance');
      let calls = 0;
      context.callGeminiForPdf_ = () => JSON.stringify(calls++ === 0 ? mismatched : invoice);
      const repaired = context.extractUtilityDataWithRepair_(file, 'policy');
      assert.equal(repaired.aiCallCount, 2);
      assert.equal(repaired.validation.valid, true);
      assert.equal(repaired.extracted.cost_non_consumption, total);
      let mutations = 0;
      context.callGeminiForPdf_ = () => { calls += 1; return JSON.stringify(mismatched); };
      context.sha256ForFile_ = () => 'hash';
      context.findDuplicate_ = () => { mutations += 1; throw new Error('Admission must block this'); };
      context.saveMutationJournal_ = () => { mutations += 1; };
      context.buildVerifyResult_ = () => ({ status: 'VERIFY' });
      const beforeExhaustion = calls;
      assert.equal(context.processIntakeFile_({ ...file, getSize: () => 100 }, {}, 'policy').status,
        'VERIFY');
      assert.equal(calls - beforeExhaustion,
        vm.runInContext('CONFIG.EXTRACTION_MAX_AI_CALLS', context));
      assert.equal(mutations, 0, 'Detail repair exhaustion cannot journal, write, move, or rename');
      for (const absenceCase of absenceCases) {
        let absenceCalls = 0;
        context.callGeminiForPdf_ = () => JSON.stringify(sourceFixture(absenceCalls++ === 0 ? absenceCase.invalid : absenceCase.valid));
        const absenceRepair = context.extractUtilityDataWithRepair_(file, 'policy');
        assert.equal(absenceRepair.aiCallCount, 2);
        assert.equal(absenceRepair.validation.valid, true);
        absenceCalls = 0;
        context.callGeminiForPdf_ = () => { absenceCalls += 1; return JSON.stringify(sourceFixture(absenceCase.invalid)); };
        assert.equal(context.processIntakeFile_({ ...file, getSize: () => 100 }, {}, 'policy').status, 'VERIFY');
        assert.equal(absenceCalls, vm.runInContext('CONFIG.EXTRACTION_MAX_AI_CALLS', context));
        assert.equal(mutations, 0, 'Unreconciled partition with absent members cannot reach a mutation');
      }
      headers = [detailHeaders[0]];
      assert.equal(validate({ ...invoice, sheet_values: invoice.sheet_values.slice(0, 1) }).valid, true,
        'Partial writable partition does not fabricate missing formula details');
      headers = [];
      assert.equal(validate({ ...invoice, sheet_values: [] }).valid, true, 'Simple installer sheet');
      headers = detailHeaders.slice();
      if (electricity) {
        headers = headers.concat(Array.from(contract.rates), contract.quantity);
        const withRates = { ...invoice, sheet_values: invoice.sheet_values.concat(
          Array.from(contract.rates).map(header => ({ header, value: '0.25' })),
          [{ header: contract.quantity, value: '100' }]) };
        assert.equal(validate(withRates).valid, true);
        assert.equal(validate({ ...withRates, sheet_values: withRates.sheet_values.map(entry =>
          contract.rates.includes(entry.header) ? { ...entry, value: '0.20' } : entry) }).valid, false);
        assert.equal(validate({ ...withRates, sheet_values: withRates.sheet_values.map(entry =>
          entry.header === contract.rates[1] ? { ...entry, value: '0.20' } : entry) }).valid, true,
        'Genuine multirate bills are excluded from common-rate arithmetic');
        assert.equal(validate({ ...withRates, sheet_values: withRates.sheet_values.filter(entry =>
          entry.header !== contract.rates[3]) }).valid, false);
      }
      const overlayFields = {
        consumptionCost: 'cost_consumption', nonConsumptionCosts: 'cost_non_consumption', vat: 'vat'
      };
      for (const [key, canonicalField] of Object.entries(overlayFields)) {
        for (const header of localization.headerAliases[key]) {
          headers = detailHeaders.concat(header);
          assert.equal(validate(invoice).valid, true, 'Canonical amount supplies omitted overlay');
          assert.equal(validate({ ...invoice, sheet_values: invoice.sheet_values.concat([
            { header, value: invoice[canonicalField] }
          ]) }).valid, true, 'Equal numerical overlay preserves validated amount');
          for (const value of [invoice[canonicalField] + 1, null]) {
            const overlay = { ...invoice, sheet_values: invoice.sheet_values.concat([{ header, value }]) };
            assert.equal(validate(overlay).valid, false,
              `${locale} ${supplier}: supplied overlay ${header} ${value}`);
            context.callGeminiForPdf_ = () => JSON.stringify(overlay);
            assert.equal(context.processIntakeFile_({ ...file, getSize: () => 100 }, {}, 'policy').status,
              'VERIFY');
            assert.equal(mutations, 0, 'Invalid overlay cannot reach row write or verification');
          }
        }
      }
    }
  }
}

function testNumericInvoiceBoundaryAndRepairProvenance() {
  const context = loadCataloger();
  const formats = ['General', '@', '0.00', 'yyyy-mm-dd'];
  for (const header of ['Fixed charge', 'Quota fissa', 'VAT', 'IVA', 'Excise duties']) {
    for (const value of ['1,234', '1.234', '+12,345', '-12.345', '1.23.456,78', 'unreadable']) {
      assert.equal(context.parseSheetMoneyValue_(value), null);
      assert.throws(() => context.normalizeSheetValues_([{ header, value }]), /nonnumeric monetary/);
      for (const format of formats) {
        assert.throws(() => context.normalizeSheetValueForCell_(
          { getNumberFormat: () => format }, value, header), /nonnumeric monetary/);
      }
    }
    for (const [value, expected] of [['1,234.56', 1234.56], ['-1.234,56 €', -1234.56],
      ['+1234,56', 1234.56], ['1,234,567', 1234567], ['0.123', 0.123]]) {
      assert.equal(context.normalizeSheetValues_([{ header, value }])[0].value, expected);
      for (const format of formats) {
        assert.equal(context.normalizeSheetValueForCell_(
          { getNumberFormat: () => format }, value, header), expected);
      }
    }
  }
  for (const field of ['cost_non_consumption', 'Other energy costs', 'Altri costi materia energia',
    'Consumption quantity', 'Costo unitario F2', 'VAT']) {
    const corrected = { ...validInvoice(), cost_non_consumption: 3, total: 15.64 };
    context.preserveUnimplicatedRepairFields_(corrected, {
      monetaryValidated: true, previousExtraction: validInvoice(),
      feedback: { issues: [{ stage: 'extraction', fields: [field] }] }
    });
    assert.equal(corrected.cost_non_consumption, 3, `${field}: reopens linked amounts`);
  }
  for (const monetaryValidated of [false, true]) {
    const corrected = { ...validInvoice(), cost_non_consumption: 3, total: 15.64 };
    context.preserveUnimplicatedRepairFields_(corrected, {
      monetaryValidated, previousExtraction: validInvoice(),
      feedback: { issues: [{ stage: 'service-identity', fields: ['service_street'] }] }
    });
    assert.equal(corrected.cost_non_consumption, monetaryValidated ? 2 : 3);
  }
  for (const format of formats) {
    testDetailedCostSheetValuesOverrideBroadReconciliationValues(format);
  }
}

testLocalizedConfiguredReconciliationPipeline();
testNumericInvoiceBoundaryAndRepairProvenance();

function testQuantityGroupingWriteAndVerificationContract() {
  const context = loadCataloger();
  context.getHeaderAliases_ = key => key === 'sourceFile' ? ['Source file'] : [];
  context.buildDrivePathLabel_ = () => 'invoice.pdf';
  const registry = context.getLocalizationRegistry_();
  const headers = ['Consumption quantity', 'Quantità consumi'].concat(
    ...Object.values(registry).map(locale => Array.from(locale.electricityBandHeaders)
      .filter((_, index) => index % 2 === 0)),
    ...Object.values(registry).flatMap(locale => Array.from(locale.electricityDashboard.bandAliases)
      .map(aliases => Array.from(aliases))),
    [1, 2, 3].flatMap(band => ['consumption quantity f' + band,
      'consumption f' + band + ' quantity', 'quantity consumption f' + band]),
    ...Object.values(registry).map(locale => Array.from(locale.headerAliases.unitCost)
      .concat(Array.from(locale.electricityBandHeaders).filter((_, index) => index % 2 === 1))));
  for (const header of [...new Set(headers)].flatMap(alias => [alias, ' ' + alias.toUpperCase() + ' '])) {
    const suffix = context.isUnitCostHeader_(header) ? ' EUR/month' : ' kWh';
    const representations = ['1,234.567', '1.234,567', '1,234.567' + suffix, '1.234,567' + suffix]
      .concat([' ', '\u00a0', '\u202f'].flatMap(space => [
        '1' + space + '234.567' + suffix, '1' + space + '234,567' + suffix
      ])).map(value => [value, 1234.567]).concat(
        ['0.123', '0,123', '+0.123', '+0,123', '00.123', '00,123', '001.234', '001,234',
          '.123', ',123', '0.1234'].flatMap(value => [
          [value, Number(value.replace(',', '.'))],
          [value + suffix, Number(value.replace(',', '.'))]
        ]), [[0.123, 0.123], [0, 0]]);
    if (context.isConsumptionQuantityHeader_(header)) {
      for (const value of ['1,234 kWh', '1.234 kWh', '0.123 EUR', 'EUR 0.123 kWh',
        '-0.123 kWh', -0.123, '0.123 Smc', '0.123 kW', 'about 0.123 kWh',
        '1 23,45 kWh', '1.23.456,78 kWh', NaN, Infinity]) {
        assert.throws(() => context.normalizeSheetValues_([{ header, value }]), /nonnumeric/);
      }
    }
    for (const [value, expected] of representations) {
      assert.equal(context.normalizeSheetValues_([{ header, value }])[0].value, expected);
      for (const format of ['General', '@', '0.00', 'yyyy-mm-dd']) {
        const values = ['', '', ''];
        const formulas = ['', '', ''];
        const layout = { headerRow: 1, headers: [header, 'PDR', 'Source file'],
          lookup: { [context.normalizeHeader_(header)]: 1, pdr: 2, 'source file': 3 } };
        const sheet = {
          getLastRow: () => 3,
          getParent: () => ({ getSpreadsheetLocale: () => 'en_US' }),
          getRange: (_row, column, _rows, width) => width === 3 ?
            { getFormulas: () => [formulas] } : {
              setValue: v => { values[column - 1] = v; },
              setRichTextValue: v => { values[column - 1] = v.text; },
              setFormula: v => { formulas[column - 1] = v; },
              getValue: () => values[column - 1],
              getDisplayValue: () => String(values[column - 1]),
              getFormula: () => formulas[column - 1],
              getRichTextValue: () => null,
              getNumberFormat: () => format
            }
        };
        const extracted = { ...validInvoice(), sheet_values: [
          { header, value }, { header: 'PDR', value: '001234' }
        ] };
        const file = { getUrl: () => 'https://drive.test/file' };
        context.writeInvoiceRow_(sheet, 3, layout, file, extracted);
        assert.equal(values[0], expected);
        assert.equal(typeof values[0], 'number');
        assert.equal(values[1], '001234');
        assert.doesNotThrow(() => context.verifyImportedRow_(sheet, 3, layout, file, extracted));
        values[0] = 1234567;
        assert.throws(() => context.verifyImportedRow_(sheet, 3, layout, file, extracted), /verification failed/);
      }
    }
  }
}
testQuantityGroupingWriteAndVerificationContract();

function testUnitRateAmbiguityAcrossEveryAliasAndSuffix() {
  const context = loadCataloger();
  const registry = context.getLocalizationRegistry_();
  const headers = Object.values(registry).flatMap(locale => Array.from(locale.headerAliases.unitCost)
    .concat(Array.from(locale.electricityBandHeaders).filter((_, index) => index % 2 === 1)));
  const suffixes = ['', ' EUR/kWh', ' €/Smc', ' EUR/m³', ' €/m3', ' EUR/mc', ' €/mese', ' EUR/month'];
  for (const alias of headers) {
    for (const header of [alias, ' ' + alias.toUpperCase() + ' ']) {
      for (const suffix of suffixes) {
        for (const amount of ['1,234', '1.234', '+12,345', '-12.345']) {
          const value = amount + suffix;
          assert.throws(() => context.normalizeSheetValues_([{ header, value }]),
            /nonnumeric unit cost/, `${header}: ${value}`);
          for (const format of ['General', '@', '0.00', 'yyyy-mm-dd']) {
            assert.throws(() => context.normalizeSheetValueForCell_(
              { getNumberFormat: () => format }, value, header), /nonnumeric unit cost/);
          }
        }
        for (const amount of ['0.123', '0,135338', '1.23456', '1234,56']) {
          assert.equal(context.normalizeSheetValues_([{ header, value: amount + suffix }])[0].value,
            Number(amount.replace(',', '.')));
        }
      }
      for (const value of [1.234, -1.234, 0.135338]) {
        assert.equal(context.normalizeSheetValues_([{ header, value }])[0].value, value);
      }
    }
  }
}
testUnitRateAmbiguityAcrossEveryAliasAndSuffix();

function testStrictSpacedGroupingAcrossNumericContracts() {
  const context = loadCataloger();
  const registry = context.getLocalizationRegistry_();
  const headers = [...new Set(Object.values(registry).flatMap(locale =>
    Array.from(locale.numericSupplementaryHeaders).concat(
      Array.from(locale.electricityBandHeaders), Array.from(locale.headerAliases.unitCost),
      ...['consumptionCost', 'nonConsumptionCosts', 'vat', 'total'].map(key =>
        Array.from(locale.headerAliases[key])))))];
  for (const header of headers) {
    const quantity = context.isConsumptionQuantityHeader_(header);
    const suffix = quantity ? ' kWh' : context.isUnitCostHeader_(header) ? ' EUR/month' : ' EUR';
    for (const space of [' ', '\u00a0', '\u202f']) {
      for (const [digits, expected] of [
        ['1' + space + '234,56', 1234.56], ['1' + space + '234.567', 1234.567],
        ['12' + space + '345' + space + '678', 12345678],
        ['+1' + space + '234,56', 1234.56]
      ]) {
        const value = digits + suffix;
        assert.equal(context.normalizeSheetValues_([{ header, value }])[0].value, expected,
          `${header}: ${JSON.stringify(value)}`);
      }
      const negative = '-1' + space + '234,56' + suffix;
      if (quantity) {
        assert.throws(() => context.normalizeSheetValues_([{ header, value: negative }]), /nonnumeric/);
      } else {
        assert.equal(context.normalizeSheetValues_([{ header, value: negative }])[0].value, -1234.56);
      }
    }
    for (const digits of ['1 23,45', '12 34 567', '1  234,56', '1\t234,56', '1\n234,56',
      '1 234,5 6', '1 234.567,89', '1,234 567', '1,234', '1.234']) {
      assert.throws(() => context.normalizeSheetValues_([{ header, value: digits + suffix }]),
        /nonnumeric/, `${header}: malformed ${JSON.stringify(digits)}`);
    }
  }
  assert.equal(context.parseSheetMoneyValue_('€ 1\u202f234,56'), 1234.56);
  assert.equal(context.normalizeSheetValues_([{ header: 'PDR', value: '001234' }])[0].value, '001234');
  assert.equal(context.normalizeSheetValues_([{ header: 'PDR', value: '1 234,56' }])[0].value, '1 234,56');
  assert.equal(context.parseUnambiguousSheetNumber_(0.135338), 0.135338);
}
testStrictSpacedGroupingAcrossNumericContracts();

function testSpacedGroupingThroughExtractionAdmissionWriteAndRepair() {
  const cases = [' ', '\u00a0', '\u202f'].map(space => ['1' + space + '234,56', 1234.56])
    .concat(['0.123', '0,123', '+0.123', '00.123', '001.234'].map(value =>
      [value, Number(value.replace(',', '.'))]));
  for (const locale of ['en', 'it']) {
    for (const [representation, expected] of cases) {
      const fixture = createInvoiceVerificationFixture(locale);
      const { context, localization, layout, invoice, sheet, values } = fixture;
      context.getAutomationConfig_ = () => ({ locale, canonical_suppliers: ['SUPPLIER'],
        canonical_supplies: ['Water'], supplier_aliases: {}, supply_aliases: {},
        frequency_overrides: [], sheet_by_supply: { Water: 'Water' }, address_rules: [] });
      context.getSpreadsheetId_ = () => 'spreadsheet-id';
      context.getSheetLayout_ = () => layout;
      context.SpreadsheetApp.openById = () => ({ getSheetByName: () => sheet });
      context.classifyAddress_ = () => 'import';
      context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
      context.logCatalogEvent_ = () => {};
      const quantityHeader = localization.invoiceReconciliation.quantity;
      const rateHeader = localization.invoiceReconciliation.rates[0];
      const moneyHeader = localization.headerAliases.consumptionCost[0];
      const raw = { ...invoice, cost_consumption: expected, cost_non_consumption: 2,
        vat: 1, total: expected + 3, sheet_values: invoice.sheet_values.map(entry =>
          entry.header === quantityHeader ? { ...entry, value: representation + ' kWh' } :
            entry.header === rateHeader ? { ...entry, value: representation + ' EUR/month' } : entry)
          .concat([{ header: moneyHeader, value: representation + ' EUR' }]) };
      context.callGeminiForPdf_ = () => JSON.stringify(raw);
      const file = { ...fixture.file, getBlob: () => ({}), getName: () => 'invoice.pdf', getSize: () => 100 };
      const firstAttempt = context.extractUtilityDataWithRepair_(file, 'policy');
      assert.equal(firstAttempt.aiCallCount, 1);
      const extracted = firstAttempt.extracted;
      assert.equal(context.validateExtractedUtilityDataForImport_(extracted).valid, true);
      context.writeInvoiceRow_(sheet, 2, layout, file, extracted);
      assert.doesNotThrow(() => context.verifyImportedRow_(sheet, 2, layout, file, extracted));
      for (const header of [quantityHeader, rateHeader, moneyHeader]) {
        const column = layout.lookup[context.normalizeHeader_(header)];
        assert.equal(typeof values[column - 1], 'number');
        assert.equal(values[column - 1], expected);
      }
      const invalid = { ...raw, sheet_values: raw.sheet_values.map(entry =>
        entry.header === quantityHeader ? { ...entry, value: '1 23,45 kWh' } : entry) };
      let calls = 0;
      context.callGeminiForPdf_ = () => JSON.stringify(calls++ === 0 ? invalid : raw);
      const repaired = context.extractUtilityDataWithRepair_(file, 'policy');
      assert.equal(repaired.aiCallCount, 2);
      assert.equal(repaired.validation.valid, true);
      calls = 0;
      context.callGeminiForPdf_ = () => { calls += 1; return JSON.stringify(invalid); };
      context.sha256ForFile_ = () => 'hash';
      context.buildErrorResult_ = () => ({ status: 'ERROR' });
      let mutations = 0;
      context.findDuplicate_ = () => { mutations += 1; throw new Error('Unexpected admission'); };
      context.saveMutationJournal_ = () => { mutations += 1; };
      file.moveTo = () => { mutations += 1; };
      file.setName = () => { mutations += 1; };
      assert.equal(context.processIntakeFile_(file, {}, 'policy').status, 'ERROR');
      assert.equal(calls, vm.runInContext('CONFIG.EXTRACTION_MAX_AI_CALLS', context));
      assert.equal(mutations, 0);
    }
  }
}
testSpacedGroupingThroughExtractionAdmissionWriteAndRepair();

function testElectricityRateReconciliationUsesActualInstallerSchemas() {
  for (const locale of ['en', 'it']) {
    const context = loadCataloger({ console: { ...console, error: () => {} } });
    vm.runInContext(fs.readFileSync(path.join(projectRoot, 'Installer.gs'), 'utf8'), context,
      { filename: 'Installer.gs' });
    const localization = context.getLocalizationRegistry_()[locale];
    const contract = localization.invoiceReconciliation;
    const supply = contract.electricitySupply;
    const installerHeaders = Array.from(context.getInstallerSheetHeaders_(locale, true));
    const bandHeaders = Array.from(localization.electricityBandHeaders);
    assert.equal(installerHeaders.includes(contract.quantity), false);
    assert.equal(installerHeaders.includes(contract.rates[0]), false);
    assert.equal(bandHeaders.every(header => installerHeaders.includes(header)), true);
    context.getAutomationConfig_ = () => ({
      locale, canonical_suppliers: ['Energygas Italia'], canonical_supplies: [supply],
      supplier_aliases: { eg: 'Energygas Italia' }, supply_aliases: { power: supply },
      frequency_overrides: [], address_rules: []
    });
    context.validateRawExtractionShape_ = () => {};
    context.classifyAddress_ = () => 'import';
    context.inferInvoiceFrequency_ = () => {};
    context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
    context.validateTargetSheetValues_ = () => ({ valid: true });
    context.logCatalogEvent_ = () => {};
    context.sha256ForFile_ = () => 'hash';
    context.buildVerifyResult_ = () => ({ status: 'VERIFY' });
    context.buildErrorResult_ = () => ({ status: 'ERROR' });
    let mutations = 0;
    context.findDuplicate_ = () => { mutations += 1; throw new Error('Unexpected admission'); };
    context.saveMutationJournal_ = () => { mutations += 1; };
    const file = { getBlob: () => ({}), getId: () => 'file-id', getName: () => 'invoice.pdf',
      getSize: () => 100, moveTo: () => { mutations += 1; }, setName: () => { mutations += 1; } };
    const schemas = {
      installer: installerHeaders,
      base: Array.from(localization.installerSheetHeaders).concat(contract.rates[0], contract.quantity),
      mixed: installerHeaders.concat(contract.rates[0], contract.quantity),
      partialBandsWithBase: Array.from(localization.installerSheetHeaders)
        .concat(contract.rates[0], contract.quantity, bandHeaders.slice(0, 2))
    };
    for (const [name, headers] of Object.entries(schemas)) {
      context.getSheetHeadersBySupply_ = () => ({ [supply]: headers });
      const quantities = [20, 30, 50];
      const values = [
        { header: contract.quantity, value: 100 }, { header: contract.rates[0], value: 0.25 }
      ].concat(bandHeaders.map((header, index) => ({ header,
        value: index % 2 ? 0.25 : quantities[index / 2] })));
      const invoice = { ...validInvoice(), supplier: 'eg', supply_type: 'power',
        cost_consumption: 25, cost_non_consumption: 2, vat: 1, total: 28,
        sheet_values: values.filter(entry => headers.includes(entry.header)) };
      const validate = raw => {
        context.callGeminiForPdf_ = () => JSON.stringify(raw);
        return context.validateExtractedUtilityDataForImport_(context.extractUtilityData_(file, 'policy'));
      };
      assert.equal(validate(invoice).valid, true, `${locale}: ${name}`);
      const wrongRate = { ...invoice, sheet_values: invoice.sheet_values.map(entry =>
        context.isUnitCostHeader_(entry.header) ? { ...entry, value: 0.2 } : entry) };
      assert.equal(validate(wrongRate).valid, false, `${locale}: ${name} wrong common rate`);
      for (const missing of invoice.sheet_values) {
        assert.equal(validate({ ...invoice, sheet_values: invoice.sheet_values.filter(entry =>
          entry.header !== missing.header) }).valid, false, `${name}: missing ${missing.header}`);
      }
      if (name === 'installer' || name === 'mixed') {
        const mappingNote = locale === 'it' ?
          'Il Costo unitario F1/F2/F3 è stato popolato con il costo unitario di vendita del consumo come previsto per un contratto monorario.' :
          'Unit cost F1/F2/F3 populated from selling unit cost for monorate.';
        const mappedInvoice = { ...invoice, problems: [mappingNote] };
        assert.equal(validate(mappedInvoice).valid, true,
          `${locale} ${name}: configured band evidence supports mapping note without a base rate`);
        for (const value of [null, 0.2, Infinity]) {
          assert.equal(validate({ ...mappedInvoice, sheet_values: invoice.sheet_values.map(entry =>
            entry.header === bandHeaders[1] ? { ...entry, value } : entry) }).valid, false,
          `${locale} ${name}: mapping note cannot hide invalid band rate ${value}`);
        }
        assert.equal(validate({ ...mappedInvoice, sheet_values: invoice.sheet_values.filter(entry =>
          entry.header !== bandHeaders[1]) }).valid, false,
        `${locale} ${name}: mapping note requires every claimed band`);
        assert.equal(validate({ ...mappedInvoice, problems: [mappingNote + ' Invoice number is missing.'] }).valid,
          false, `${locale} ${name}: retain conflicting diagnostic suffix`);
        assert.equal(validate({ ...invoice, sheet_values: invoice.sheet_values.map(entry =>
          entry.header === bandHeaders[1] ? { ...entry, value: 0.2 } : entry) }).valid, false,
        `${name}: distinct rates must reconcile weighted consumption cost`);
        assert.equal(validate({ ...invoice, cost_consumption: 24, total: 27,
          sheet_values: invoice.sheet_values.map(entry => entry.header === bandHeaders[1] ?
            { ...entry, value: 0.2 } : entry.header === contract.rates[0] ?
              { ...entry, value: 0.24 } : entry) }).valid, true,
        `${name}: genuine multirate with matching weighted and aggregate costs`);
        assert.equal(validate({ ...invoice, sheet_values: invoice.sheet_values.map(entry =>
          entry.header === bandHeaders[0] ? { ...entry, value: 25 } : entry) }).valid, false,
        `${name}: inconsistent linked quantities`);
      }
      if (name === 'mixed') {
        assert.equal(validate({ ...invoice, cost_consumption: 0, total: 3,
          sheet_values: invoice.sheet_values.map(entry => context.isUnitCostHeader_(entry.header) ?
            { ...entry, value: 0 } : entry.header === contract.quantity ? { ...entry, value: 99 } : entry)
        }).valid, false, 'Zero rate cannot hide inconsistent total and band quantities');
      }
      let calls = 0;
      context.callGeminiForPdf_ = () => JSON.stringify(calls++ === 0 ? wrongRate : invoice);
      assert.equal(context.extractUtilityDataWithRepair_(file, 'policy').aiCallCount, 2);
      const ambiguousRate = { ...invoice, sheet_values: invoice.sheet_values.map(entry =>
        context.isUnitCostHeader_(entry.header) ? { ...entry, value: '1,234 EUR/month' } : entry) };
      calls = 0;
      context.callGeminiForPdf_ = () => { calls += 1; return JSON.stringify(ambiguousRate); };
      assert.equal(context.processIntakeFile_(file, {}, 'policy').status, 'ERROR');
      assert.equal(calls, vm.runInContext('CONFIG.EXTRACTION_MAX_AI_CALLS', context));
      assert.equal(mutations, 0, 'Ambiguous unit rate exhausts repair before any mutation');
      calls = 0;
      context.callGeminiForPdf_ = () => { calls += 1; return JSON.stringify(wrongRate); };
      assert.equal(context.processIntakeFile_(file, {}, 'policy').status, 'VERIFY');
      assert.equal(calls, vm.runInContext('CONFIG.EXTRACTION_MAX_AI_CALLS', context));
      assert.equal(mutations, 0, 'Rate mismatch exhausts repair before any mutation');
    }
  }
}
testElectricityRateReconciliationUsesActualInstallerSchemas();

function testElectricityAggregateAndWeightedRepresentations() {
  for (const locale of ['en', 'it']) {
    const fixture = createInvoiceVerificationFixture(locale);
    const { context, localization, layout, sheet, values, formats, formulas } = fixture;
    vm.runInContext(fs.readFileSync(path.join(projectRoot, 'Installer.gs'), 'utf8'), context);
    const contract = localization.invoiceReconciliation;
    const supply = contract.electricitySupply;
    const installer = Array.from(context.getInstallerSheetHeaders_(locale, true));
    const bands = Array.from(localization.electricityBandHeaders);
    const setHeaders = headers => {
      layout.headers.splice(0, layout.headers.length, ...headers);
      Object.keys(layout.lookup).forEach(key => delete layout.lookup[key]);
      headers.forEach((header, index) => { layout.lookup[context.normalizeHeader_(header)] = index + 1; });
      for (const array of [values, formulas]) array.splice(0, array.length, ...headers.map(() => ''));
      formats.splice(0, formats.length, ...headers.map(() => 'General'));
    };
    setHeaders(installer);
    context.getAutomationConfig_ = () => ({ locale, canonical_suppliers: ['Energygas Italia'],
      canonical_supplies: [supply], supplier_aliases: { eg: 'Energygas Italia' }, supply_aliases: {},
      frequency_overrides: [], sheet_by_supply: { [supply]: 'Water' }, address_rules: [] });
    context.getSpreadsheetId_ = () => 'spreadsheet-id';
    context.getSheetLayout_ = () => layout;
    context.SpreadsheetApp.openById = () => ({ getSheetByName: () => sheet });
    context.classifyAddress_ = () => 'import';
    context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
    context.logCatalogEvent_ = () => {};
    const absence = header => header + (locale === 'it' ? ': non presente nel documento.' :
      ': not present in the document.');
    const file = { ...fixture.file, getBlob: () => ({}), getName: () => 'invoice.pdf', getSize: () => 100 };
    const raw = { ...validInvoice(), supplier: 'eg', supply_type: supply,
      electricity_consumption_quantity: 100, electricity_selling_unit_rate: 0.25,
      cost_consumption: 25, cost_non_consumption: 2, vat: 1, total: 28,
      sheet_values: [], problems: bands.map(absence),
      problem_details:bands.map(header=>({code:'missing',fields:[header],message:absence(header)})) };
    const extract = invoice => {
      // Supply model diagnostic metadata so these cases reach numeric validation.
      context.callGeminiForPdf_ = () => JSON.stringify({...invoice,
        problem_details:invoice.problems.map(message=>({code:'missing',fields:['sheet_values'],message}))});
      return context.extractUtilityData_(file, 'policy');
    };
    const validate = invoice => context.validateExtractedUtilityDataForImport_(extract(invoice));
    const assertValid = (invoice, message) => assert.equal(validate(invoice).valid, true, locale + ': ' + message);
    const assertInvalid = (invoice, message) => assert.equal(validate(invoice).valid, false, locale + ': ' + message);
    for (const nullCells of [false, true]) {
      const invoice = { ...raw, sheet_values: nullCells ? bands.map(header => ({ header, value: null })) : [] };
      const extracted = extract(invoice);
      assert.equal(context.validateExtractedUtilityDataForImport_(extracted).valid, true);
      assert.deepEqual(Array.from(extracted.configured_writable_headers),
        installer.filter((_, index) => !formulas[index]));
      assert.equal(installer.includes(contract.quantity), false);
      assert.equal(installer.includes(contract.rates[0]), false);
      context.writeInvoiceRow_(sheet, 2, layout, file, extracted);
      assert.doesNotThrow(() => context.verifyImportedRow_(sheet, 2, layout, file, extracted));
      for (const header of bands) assert.ok(values[layout.lookup[context.normalizeHeader_(header)] - 1] == null ||
        values[layout.lookup[context.normalizeHeader_(header)] - 1] === '', 'No invented band value');
      assert.equal(values.length, installer.length, 'Aggregate evidence creates no cells');
      assert.equal(typeof values[layout.lookup[context.normalizeHeader_(localization.headerAliases.consumptionCost[0])] - 1], 'number');
      assert.equal(context.buildExtractionRepairSnapshot_(extracted).electricity_selling_unit_rate, 0.25);
      assert.match(context.formatExtractionSnapshot_(extracted), /electricity_consumption_quantity/);
    }
    assertValid({ ...raw, electricity_consumption_quantity: 0, cost_consumption: 0, total: 3 }, 'zero quantity');
    assertValid({ ...raw, electricity_consumption_quantity: 0.123, electricity_selling_unit_rate: 1,
      cost_consumption: 0.123, total: 3.123 }, 'native aggregate sub-unit quantity');
    assertValid({ ...raw, electricity_selling_unit_rate: 0, cost_consumption: 0, total: 3 }, 'zero rate');
    assertValid({ ...raw, electricity_selling_unit_rate: -0.25, cost_consumption: -25, total: -22 }, 'signed rate');
    const precise = extract({ ...raw, electricity_selling_unit_rate: 0.135338,
      cost_consumption: 13.53, total: 16.53 });
    assert.equal(precise.electricity_selling_unit_rate, 0.135338);
    assert.equal(context.validateExtractedUtilityDataForImport_(precise).valid, true);
    for (const field of ['electricity_consumption_quantity', 'electricity_selling_unit_rate']) {
      for (const value of [undefined, null]) assertInvalid({ ...raw, [field]: value }, 'partial aggregate ' + field);
      for (const value of ['1,234', '0.25', true, {}, Infinity, NaN]) {
        assert.throws(() => context.validateRawExtractionShape_({ ...raw, [field]: value }), /invalid type/);
      }
      const schema = context.buildExtractionResponseSchema_();
      assert.deepEqual(Array.from(schema.properties[field].type), ['number', 'null']);
      assert.equal(schema.required.includes(field), false);
      const vertex = context.buildVertexExtractionResponseSchema_().properties[field];
      assert.equal(vertex.type, 'NUMBER');
      assert.equal(vertex.nullable, true);
    }
    assert.throws(() => context.validateRawExtractionShape_({ ...raw, electricity_consumption_quantity: -1 }), /invalid type/);
    assertInvalid({ ...raw, electricity_consumption_quantity: null, electricity_selling_unit_rate: null }, 'no aggregate evidence');
    assertInvalid({ ...raw, electricity_selling_unit_rate: 0.2 }, 'wrong aggregate product');
    assertInvalid({ ...raw, problems: [] }, 'silent band omission');
    for (const [index, header] of bands.entries()) {
      assertInvalid({ ...raw, problems: raw.problems.filter((_, i) => i !== index) }, 'one unproven absent band');
      for (const suffix of [' VAT is missing.', '; Invoice number is missing.', ' but the value is ambiguous.']) {
        assertInvalid({ ...raw, problems: raw.problems.map((p, i) => i === index ? p.replace(/[.]$/, '') + suffix : p) },
          'conflicting absence suffix');
      }
      assertInvalid({ ...raw, problems: raw.problems.map((p, i) => i === index ? 'VAT is missing ' + p : p) },
        'conflicting absence prefix');
      for (const value of [0, 1]) assertInvalid({ ...raw, sheet_values: [{ header, value }] }, 'populated absence');
      assertInvalid({ ...raw, sheet_values: [{ header, value: null }, { header, value: null }] }, 'duplicate absent entry');
    }
    const bandValues = bands.map((header, index) => ({ header,
      value: index % 2 ? [0.2, 0.3, 0.4][(index - 1) / 2] : [20, 30, 50][index / 2] }));
    const weighted = { ...raw, electricity_consumption_quantity: null, electricity_selling_unit_rate: null,
      cost_consumption: 33, total: 36, sheet_values: bandValues, problems: [] };
    assertValid(weighted, 'distinct weighted band rates');
    for (const representation of ['0.123', '0,123', '+0.123', '00.123', '001.234']) {
      const quantity = Number(representation.replace(',', '.'));
      const small = { ...weighted, cost_consumption: quantity * 3, total: quantity * 3 + 3,
        sheet_values: bands.map((header, index) => ({ header,
          value: index % 2 ? 1 : representation + ' kWh' })) };
      const normalized = extract(small);
      assert.equal(context.validateExtractedUtilityDataForImport_(normalized).valid, true);
      context.writeInvoiceRow_(sheet, 2, layout, file, normalized);
      assert.doesNotThrow(() => context.verifyImportedRow_(sheet, 2, layout, file, normalized));
      for (const header of bands.filter((_, index) => index % 2 === 0)) {
        assert.equal(values[layout.lookup[context.normalizeHeader_(header)] - 1], quantity);
      }
      assertInvalid({ ...small, cost_consumption: quantity * 3 + 1, total: quantity * 3 + 4 },
        'sub-unit band quantities still reconcile');
    }
    const weightedExtraction = extract(weighted);
    context.writeInvoiceRow_(sheet, 2, layout, file, weightedExtraction);
    assert.doesNotThrow(() => context.verifyImportedRow_(sheet, 2, layout, file, weightedExtraction));
    for (const entry of bandValues) {
      assert.equal(values[layout.lookup[context.normalizeHeader_(entry.header)] - 1], entry.value);
      assert.equal(typeof values[layout.lookup[context.normalizeHeader_(entry.header)] - 1], 'number');
    }
    assertValid({ ...weighted, electricity_consumption_quantity: undefined, electricity_selling_unit_rate: undefined },
      'optional aggregate omitted on band document');
    assertInvalid({ ...weighted, cost_consumption: 25, total: 28 }, 'wrong weighted cost');
    assertValid({ ...weighted, electricity_consumption_quantity: 100, electricity_selling_unit_rate: 0.33 }, 'matching aggregate and bands');
    assertInvalid({ ...weighted, electricity_consumption_quantity: 110, electricity_selling_unit_rate: 0.3 },
      'equal costs cannot conceal quantity mismatch');
    for (const entry of bandValues) assertInvalid({ ...weighted,
      sheet_values: bandValues.filter(item => item !== entry) }, 'partial band representation');
    const zero = { ...weighted, cost_consumption: 0, total: 3,
      sheet_values: bandValues.map(entry => ({ ...entry, value: 0 })) };
    assertValid(zero, 'complete zero bands are reported values');
    assertValid({ ...weighted, cost_consumption: -33, total: -30, sheet_values: bandValues.map(entry =>
      context.isUnitCostHeader_(entry.header) ? { ...entry, value: -entry.value } : entry) }, 'signed weighted rates');
    setHeaders(installer.concat(contract.quantity, contract.rates[0]));
    assertValid({ ...weighted, problems: [contract.quantity, contract.rates[0]].map(absence) },
      'generic secondary absence admits absent aggregate headers with complete weighted bands');
    const otherLocale = context.getLocalizationRegistry_()[locale === 'en' ? 'it' : 'en'];
    const rateAlias = otherLocale.invoiceReconciliation.rates[1];
    setHeaders(installer.concat(rateAlias));
    assertInvalid({ ...weighted, sheet_values: bandValues.concat({ header: rateAlias, value: 0.2 }) },
      'duplicate semantic band aliases');
    for (const headers of [Array.from(localization.installerSheetHeaders),
      installer.concat(contract.quantity, contract.rates[0]),
      Array.from(localization.installerSheetHeaders).concat(contract.quantity, contract.rates[0], bands.slice(0, 2))]) {
      setHeaders(headers);
      const mixed = { ...raw, sheet_values: [{ header: contract.quantity, value: 100 },
        { header: contract.rates[0], value: 0.25 }].filter(entry => headers.includes(entry.header)),
      problems: bands.filter(header => headers.includes(header)).map(absence) };
      assertValid(mixed, 'aggregate across configured topologies');
      if (headers.includes(contract.quantity)) {
        assertInvalid({ ...mixed, sheet_values: mixed.sheet_values.map(entry => entry.header === contract.quantity ?
          { ...entry, value: 99 } : entry) }, 'conflicting aggregate sheet quantity');
        assertInvalid({ ...mixed, sheet_values: mixed.sheet_values.map(entry => entry.header === contract.rates[0] ?
          { ...entry, value: 0.2 } : entry) }, 'conflicting aggregate sheet rate');
      }
    }
    setHeaders(installer);
    formulas[layout.lookup[context.normalizeHeader_(bands[5])] - 1] = '=0.4';
    assertValid({ ...weighted, sheet_values: bandValues.filter(entry => entry.header !== bands[5]) },
      'formula-owned partial representation does not invent writable evidence');
    assertInvalid(weighted, 'formula-owned band values cannot be supplied as writable evidence');
    setHeaders(installer);
    let calls = 0;
    let repair;
    const wrong = { ...raw, electricity_selling_unit_rate: 0.2 };
    context.callGeminiForPdf_ = (_blob, _headers, _policy, _file, feedback) => {
      repair = feedback || repair;
      return JSON.stringify(calls++ === 0 ? wrong : raw);
    };
    assert.equal(context.extractUtilityDataWithRepair_(file, 'policy').aiCallCount, 2);
    assert.equal(repair.previousExtraction.electricity_selling_unit_rate, 0.2);
    assert.equal(repair.feedback.issues[0].fields.includes('electricity_selling_unit_rate'), true);
    calls = 0;
    context.callGeminiForPdf_ = () => calls++ === 0 ? JSON.stringify(wrong) : '{';
    assert.throws(() => context.extractUtilityDataWithRepair_(file, 'policy'), error =>
      error.extractionSnapshot.electricity_consumption_quantity === 100 &&
      error.extractionSnapshot.electricity_selling_unit_rate === 0.2);
    let mutations = 0;
    context.sha256ForFile_ = () => 'hash';
    context.buildVerifyResult_ = () => ({ status: 'VERIFY' });
    context.findDuplicate_ = () => { mutations += 1; throw new Error('Unexpected admission'); };
    context.saveMutationJournal_ = () => { mutations += 1; };
    file.moveTo = () => { mutations += 1; };
    file.setName = () => { mutations += 1; };
    calls = 0;
    context.callGeminiForPdf_ = () => { calls += 1; return JSON.stringify(wrong); };
    assert.equal(context.processIntakeFile_(file, {}, 'policy').status, 'VERIFY');
    assert.equal(calls, vm.runInContext('CONFIG.EXTRACTION_MAX_AI_CALLS', context));
    assert.equal(mutations, 0);
  }
}
testElectricityAggregateAndWeightedRepresentations();

function testQuantityGroupingCannotBeSilentlyScaled() {
  const context = loadCataloger();
  context.getHeaderAliases_ = () => [];
  for (const header of ['Consumption quantity', 'Quantità consumi']) {
    for (const value of ['1,234', '1.234']) {
      assert.throws(() => context.normalizeSheetValues_([{ header, value }]),
        /nonnumeric consumption quantity/);
      assert.throws(() => context.normalizeSheetValueForCell_(
        { getNumberFormat: () => '0.000' }, value, header),
      /nonnumeric consumption quantity/);
    }
    assert.equal(context.normalizeSheetValues_([{ header, value: '1234,56' }])[0].value,
      1234.56);
  }
  assert.equal(context.normalizeSheetValues_([{ header: 'Unit cost', value: '0.123' }])[0].value, 0.123);
}
testQuantityGroupingCannotBeSilentlyScaled();

function testMalformedRepairDoesNotFreezeInvalidFields() {
  const context = loadCataloger();
  let calls = 0;
  context.callGeminiForPdf_ = () => [
    JSON.stringify({ ...validInvoice(), identifier: '' }),
    'not JSON', JSON.stringify(validInvoice())
  ][calls++];
  context.getSheetHeadersBySupply_ = () => ({ Water: [] });
  context.normalizeExtraction_ = (value) => value;
  context.validateRawExtractionShape_ = () => {};
  context.inferInvoiceFrequency_ = () => {};
  context.applyApprovedProfileFieldDefaults_ = () => {};
  context.getConfiguredSecondaryInvoiceHeaders_ = () => [];
  context.validateExtractedUtilityDataForImport_ = (value) => context.validateExtraction_(value);
  context.logCatalogEvent_ = () => {};
  const result = context.extractUtilityDataWithRepair_({
    getBlob: () => ({}), getId: () => 'test-file', getName: () => 'invoice.pdf'
  }, 'policy');
  assert.equal(calls, 3);
  assert.equal(result.extracted.identifier, 'INV-1');
  assert.equal(result.validation.valid, true);
}
testMalformedRepairDoesNotFreezeInvalidFields();

function testGeminiEmptyStopResponseIsRepairableOutput() {
  const context = loadCataloger({
    UrlFetchApp: {
      fetch: () => mockedInteractionsResponse('', 'completed', 'done')
    }
  });
  context.getGeminiModel_ = () => 'gemini-3.7-flash';
  context.getScriptProperty_ = () => 'developer-secret';
  context.buildExtractionPrompt_ = () => 'prompt';
  context.logCatalogEvent_ = () => {};
  context.logGeminiUsage_ = () => {};

  assert.throws(
    () => context.callGeminiForPdfWithBackend_(
      { getBytes: () => [1, 2, 3] }, [], 'policy',
      { getId: () => 'file-id' }, 'gemini_api', ''
    ),
    (error) => error.invalidExtractionOutput === true &&
      error.extractionIssueCode === 'invalid_extraction_json'
  );
}

function testExtractionRepairLoopExhaustsMalformedOutputs() {
  const context = loadCataloger();
  const events = [];
  let calls = 0;
  context.extractUtilityData_ = () => {
    calls += 1;
    const error = new Error('Invalid Gemini JSON: malformed');
    error.invalidExtractionOutput = true;
    error.extractionIssueCode = 'invalid_extraction_json';
    error.extractionFields = [];
    throw error;
  };
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  assert.throws(
    () => context.extractUtilityDataWithRepair_(
      { getId: () => 'file-id' }, 'policy'
    ),
    /Invalid Gemini JSON: malformed/
  );
  assert.equal(calls, 3);
  assert.equal(events.filter((entry) =>
    entry.event === 'extraction-repair-requested').length, 2);
  const exhausted = events.at(-1);
  assert.equal(exhausted.event, 'extraction-repair-exhausted');
  assert.equal(exhausted.details.aiCallCount, 3);
  assert.equal(exhausted.details.issueStage, 'raw-output');
  assert.equal(exhausted.details.issueCode, 'invalid_extraction_json');
  assert.equal(JSON.stringify(events).includes('malformed'), false);
}

function testExtractionRepairLoopTracksChangingFeedback() {
  const context = loadCataloger();
  const repairContexts = [];
  const candidates = [
    { ...validInvoice(), identifier: '' },
    { ...validInvoice(), identifier: 'INV-2', total: 99 },
    { ...validInvoice(), identifier: 'INV-2' }
  ];
  context.extractUtilityData_ = (_file, _policy, repairContext) => {
    repairContexts.push(repairContext);
    return candidates[repairContexts.length - 1];
  };
  context.validateExtractedUtilityDataForImport_ = (candidate) => {
    if (!candidate.identifier) {
      return context.invalidExtraction_('Missing identifier.', 'Find it.', {
        code: 'invoice_identifier_missing', fields: ['identifier'], repairable: true
      });
    }
    if (candidate.total === 99) {
      return context.invalidExtraction_('Mismatch.', 'Reconcile it.', {
        code: 'monetary_reconciliation_mismatch', fields: ['total'], repairable: true
      });
    }
    return { valid: true, stage: 'target-spreadsheet' };
  };
  context.logCatalogEvent_ = () => {};

  const result = context.extractUtilityDataWithRepair_(
    { getId: () => 'file-id' }, 'policy'
  );
  assert.equal(result.validation.valid, true);
  assert.equal(repairContexts[2].feedback.issues[0].code,
    'monetary_reconciliation_mismatch');
  assert.deepEqual(JSON.parse(JSON.stringify(
    repairContexts[2].history.map((entry) => entry.code)
  )), ['invoice_identifier_missing', 'monetary_reconciliation_mismatch']);
  assert.equal(repairContexts[2].previousExtraction.total, 99);
  assert.equal(context.buildExtractionRepairPromptLines_(repairContexts[2])
    .join('\n').includes('persisted across'), false);
}

function testModelNormalizationFailureIsRepairable() {
  const context = loadCataloger();
  assert.equal(context.isModelExtractionNormalizationError_(new Error(
    'Gemini extraction has a nonnumeric unit cost value.'
  )), true);
  const feedback = context.buildExtractionRepairFeedback_({
    code: 'model_reported_blocking_problems', fields: ['problems'],
    problem: 'Gemini reported a policy mapping note.',
    action: 'Manually verify the PDF.'
  }, 1);
  assert.match(feedback.issues[0].requested_action, /Remove explanatory notes/);
  assert.match(feedback.issues[0].requested_action, /Retain unresolved/);
  assert.equal(context.isModelExtractionNormalizationError_(new Error(
    'Gemini extraction has a nonnumeric electricity band consumption value.'
  )), true);
  assert.equal(context.isModelExtractionNormalizationError_(new Error(
    'Configured sheet was not found: Electricity'
  )), false);
}

function testExtractionValidationPipelineStopsAtTheFailingBoundary() {
  const context = loadCataloger();
  const calls = [];
  context.validateExtraction_ = () => {
    calls.push('extraction');
    return { valid: true };
  };
  context.validateServiceIdentityForInvoice_ = () => {
    calls.push('identity');
    return context.invalidExtraction_(
      'Identity mismatch.', 'Recheck identity.',
      {
        code: 'service_identity_mismatch',
        fields: ['account_holder'],
        repairable: true
      }
    );
  };
  context.validateTargetSheetValues_ = () => {
    calls.push('target');
    return { valid: true };
  };

  const invoice = { ...validInvoice(), address_type: 'unknown' };
  const result = context.validateExtractedUtilityDataForImport_(invoice);

  assert.equal(result.valid, false);
  assert.equal(result.stage, 'service-identity');
  assert.deepEqual(calls, ['extraction', 'identity']);
  assert.equal(invoice.address_type, 'unknown');
}

function testExhaustedExtractionRepairDoesNotStartMutations() {
  const context = loadCataloger();
  const mutationCalls = [];
  const extracted = { ...validInvoice(), identifier: '' };
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityDataWithRepair_ = () => ({
    extracted,
    validation: {
      valid: false,
      stage: 'extraction',
      code: 'invoice_identifier_missing',
      problem: 'Invoice identifier is missing.',
      action: 'Verify the invoice number.',
      repairable: true
    },
    aiCallCount: 3,
    repairAttemptCount: 2
  });
  context.findDuplicate_ = () => {
    mutationCalls.push('duplicate');
    return { status: 'none' };
  };
  context.saveMutationJournal_ = () => mutationCalls.push('journal');
  context.getDestinationFolder_ = () => {
    mutationCalls.push('destination');
    return {};
  };

  const result = context.processIntakeFile_({
    getId: () => 'file-id',
    getName: () => 'invoice.pdf',
    getSize: () => 100,
    getUrl: () => 'https://drive.test/file-id'
  }, {}, 'policy');

  assert.equal(result.status, 'BLOCKED NEEDS REVIEW');
  assert.equal(result.problem, 'Invoice identifier is missing.');
  assert.deepEqual(mutationCalls, []);
}

function testExtractionRepairPromptRequiresCompleteReplacementWithMemory() {
  const context = loadCataloger();
  context.getLocalization_ = () => ({ promptLanguage: 'English' });
  context.getAutomationConfig_ = () => ({
    address_rules: [],
    frequency_overrides: [],
    canonical_suppliers: ['SUPPLIER'],
    canonical_supplies: ['Water'],
    supply_aliases: {},
    supplier_aliases: {}
  });
  const prompt = context.buildExtractionPrompt_({ Water: [] }, 'policy', {
    attempt: 3,
    previousExtraction: { identifier: null, supplier: 'SUPPLIER' },
    feedback: {
      version: 1,
      failed_attempt: 2,
      max_ai_calls: 3,
      issues: [{
        stage: 'extraction',
        code: 'invoice_identifier_missing',
        fields: ['identifier'],
        problem: 'Invoice identifier is missing.',
        requested_action: 'Verify the invoice number.'
      }]
    },
    history: [
      { attempt: 1, stage: 'extraction', code: 'invoice_identifier_missing' },
      { attempt: 2, stage: 'extraction', code: 'invoice_identifier_missing' }
    ]
  });

  assert.match(prompt, /attempt 3 of 3/);
  assert.match(prompt, /do not add a problem merely because cadence is not printed/);
  assert.match(prompt, /not an offer-validity, cumulative spending, or historical period/);
  assert.match(prompt, /Structured deterministic validator feedback/);
  assert.match(prompt, /Prior repair history/);
  assert.match(prompt, /Keep previously extracted fields unchanged/);
  assert.match(prompt, /Return the complete JSON object/);
  assert.match(prompt, /Do not return a partial patch/);
  assert.match(prompt, /may not decide whether the document is importable/);
  assert.match(prompt, /invoice_identifier_missing/);
  assert.match(prompt, /Inspect alternative labels, tables, summaries/);
}

function testAmbiguousAddressRulesFailClosed() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({
    address_rules: [
      { match: 'CENTRAL AVENUE', type: 'import' },
      { match: 'OFFICE CENTRAL AVENUE', type: 'archive_only' }
    ]
  });

  assert.equal(
    context.classifyAddress_('Office Central Avenue 1'),
    'unknown'
  );
}

function testHiddenPdfsAreExcludedFromIntake() {
  const context = loadCataloger();
  const rootFolder = { getId: () => 'root-folder-id' };
  const makeFile = (name) => ({
    getMimeType: () => 'application/pdf',
    isTrashed: () => false,
    getName: () => name,
    getParents: () => {
      let available = true;
      return {
        hasNext: () => available,
        next: () => {
          available = false;
          return rootFolder;
        }
      };
    }
  });

  assert.equal(
    context.isDirectIntakePdf_(makeFile('.hidden.pdf'), rootFolder),
    false
  );
  assert.equal(
    context.isDirectIntakePdf_(makeFile('visible.pdf'), rootFolder),
    true
  );
}

function testDeveloperApiKeyUsesHeader() {
  const requests = [];
  const usageRecords = [];
  const context = loadCataloger({
    UrlFetchApp: {
      fetch: (url, options) => {
        requests.push({ url, options });
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({
            model: 'gemini-3.8-flash',
            status: 'completed',
            steps: [{
              type: 'model_output',
              content: [{ type: 'text', text: '{}' }]
            }],
            usage: {
              total_input_tokens: 11,
              total_output_tokens: 7,
              total_thought_tokens: 3,
              total_tokens: 21
            }
          })
        };
      }
    }
  });
  context.getGeminiModel_ = () => 'gemini-3.5-flash-lite';
  context.getScriptProperty_ = () => 'developer-secret';
  context.buildExtractionPrompt_ = () => 'prompt';
  context.logCatalogEvent_ = () => {};
  context.logGeminiUsage_ = (usage) => usageRecords.push(usage);
  const file = { getId: () => 'file-id' };
  const blob = { getBytes: () => [1, 2, 3] };

  const output = context.callGeminiForPdfWithBackend_(
    blob,
    [],
    'policy',
    file,
    'gemini_api',
    ''
  );

  // Current REST responses use steps and may omit per-step status.
  // https://ai.google.dev/api/interactions-api#creating-an-interaction
  assert.equal(output, '{}');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.includes('?key='), false);
  assert.equal(requests[0].options.headers['x-goog-api-key'], 'developer-secret');
  const payload = JSON.parse(requests[0].options.payload);
  assert.equal(payload.model, 'gemini-3.5-flash-lite');
  assert.equal(payload.store, false);
  assert.equal(
    payload.generation_config.max_output_tokens,
    vm.runInContext('CONFIG.GEMINI_MAX_OUTPUT_TOKENS', context)
  );
  assert.equal(
    payload.generation_config.thinking_level,
    vm.runInContext('CONFIG.GEMINI_FLASH_LITE_THINKING_LEVEL', context)
  );
  assert.equal(payload.response_format.length, 1);
  assert.equal(payload.response_format[0].type, 'text');
  assert.equal(payload.response_format[0].mime_type, 'application/json');
  assert.equal(payload.response_format[0].schema.type, 'object');
  assert.deepEqual(
    payload.response_format[0].schema.required,
    [
      'document_type',
      'supplier',
      'supply_type',
      'address_type',
      'address_evidence',
      'account_holder',
      'service_street',
      'service_civic_number',
      'service_city',
      'service_postal_code',
      'issue_date',
      'identifier',
      'contract_number',
      'customer_code',
      'contract_object',
      'reference_year',
      'reference_month',
      'frequency',
      'billing_cycle_kind',
      'frequency_source_evidence',
      'period_start',
      'period_end',
      'consumption_description',
      'cost_consumption',
      'cost_non_consumption',
      'vat',
      'total',
      'sheet_values',
      'problems',
      'problem_details'
    ]
  );
  assert.deepEqual(
    payload.response_format[0].schema.properties.document_type.enum,
    ['Invoice', 'Contract', 'Report', 'unknown']
  );
  assert.deepEqual(
    payload.response_format[0].schema.properties.sheet_values
      .items.properties.value.type,
    ['string', 'number', 'boolean', 'null']
  );
  assert.deepEqual(
    payload.response_format[0].schema.properties.sheet_values
      .items.properties.source_evidence.enum,
    ['printed']
  );
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].options.headers)), {
    'x-goog-api-key': 'developer-secret'
  });
  assert.deepEqual(JSON.parse(JSON.stringify(usageRecords[0])), {
    promptTokenCount: 11,
    candidatesTokenCount: 7,
    thoughtsTokenCount: 3,
    totalTokenCount: 21
  });
}

function testProviderFinishReasonsStayBackendSpecific() {
  for (const [backend, body, reason] of [
    ['gemini_api', { status: 'STOP', steps: [{ type: 'model_output',
      content: [{ type: 'text', text: '{}' }] }] }, 'STOP'],
    ['vertex_ai', { candidates: [{ finishReason: 'COMPLETED',
      content: { parts: [{ text: '{}' }] } }] }, 'COMPLETED']
  ]) {
    const context = loadCataloger({ UrlFetchApp: { fetch: () => ({
      getResponseCode: () => 200, getContentText: () => JSON.stringify(body)
    }) } });
    context.getGeminiModel_ = () => 'gemini-flash-latest';
    context.getScriptProperty_ = () => 'test-project';
    context.buildExtractionPrompt_ = () => 'prompt';
    context.logCatalogEvent_ = () => {};
    context.logGeminiUsage_ = () => {};
    assert.throws(() => context.callGeminiForPdfWithBackend_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, backend, ''
    ), new RegExp('incomplete \\(finish reason: ' + reason + '\\)'));
  }
}
testProviderFinishReasonsStayBackendSpecific();

function testVertexFlashLiteUsesSupportedThinkingLevel() {
  const requests = [];
  const context = loadCataloger({
    UrlFetchApp: {
      fetch: (url, options) => {
        requests.push({ url, options });
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({
            candidates: [{
              finishReason: 'STOP',
              content: { parts: [{ text: '{}' }] }
            }]
          })
        };
      }
    }
  });
  context.getGeminiModel_ = () => 'gemini-3.5-flash-lite';
  context.getScriptProperty_ = (key) => key === 'GOOGLE_CLOUD_PROJECT_ID' ?
    'vertex-project' : '';
  context.buildExtractionPrompt_ = () => 'prompt';
  context.logCatalogEvent_ = () => {};
  context.logGeminiUsage_ = () => {};
  const file = { getId: () => 'file-id' };
  const blob = { getBytes: () => [1, 2, 3] };

  context.callGeminiForPdfWithBackend_(
    blob,
    [],
    'policy',
    file,
    'vertex_ai',
    ''
  );

  const payload = JSON.parse(requests[0].options.payload);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer oauth-token');
  assert.equal(payload.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      payload.generationConfig.thinkingConfig, 'thinkingBudget'
    ),
    false
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(payload.generationConfig, 'responseJsonSchema'),
    false
  );
  assert.equal(payload.generationConfig.responseSchema.type, 'OBJECT');
  assert.equal(payload.generationConfig.responseSchema.properties.supplier.type, 'STRING');
  assert.equal(payload.generationConfig.responseSchema.properties.supplier.nullable, true);
  const schema = payload.generationConfig.responseSchema;
  assert.deepEqual(schema.properties.frequency_source_evidence, {
    type: 'STRING', nullable: true, enum: ['printed']
  });
  assert.deepEqual(schema.properties.sheet_values.items.properties.value, {
    anyOf: [{ type: 'STRING' }, { type: 'NUMBER' }, { type: 'BOOLEAN' }],
    nullable: true
  });
  assert.equal(schema.properties.reference_month.pattern, '^(0[1-9]|1[0-2])$');
  function assertVertexEnums(node) {
    if (node && typeof node === 'object') {
      if (Array.isArray(node.enum)) {
        assert.ok(node.enum.every((value) => typeof value === 'string'));
      }
      Object.values(node).forEach(assertVertexEnums);
    }
  }
  assertVertexEnums(schema);
  assert.deepEqual(
    payload.generationConfig.responseSchema.propertyOrdering,
    Object.keys(payload.generationConfig.responseSchema.properties)
  );
  assert.equal(payload.generationConfig.maxOutputTokens,
    vm.runInContext('CONFIG.GEMINI_MAX_OUTPUT_TOKENS', context));
}

function testProviderReasoningPayloadPreservesExplicitModelCapabilities() {
  const models = [
    ['gemini-flash-latest', 'medium', null],
    ['gemini-2.5-pro', 'medium', { thinkingBudget: 4096 }],
    ['gemini-2.5-flash', 'medium', { thinkingBudget: 4096 }],
    ['gemini-2.5-flash-lite', 'medium', { thinkingBudget: 4096 }],
    ['gemini-3.6-flash', 'medium', { thinkingLevel: 'MEDIUM' }],
    ['gemini-3.7-flash', 'medium', { thinkingLevel: 'MEDIUM' }],
    ['gemini-3.8-flash', 'medium', { thinkingLevel: 'MEDIUM' }],
    ['gemini-3.5-flash', 'medium', { thinkingLevel: 'MEDIUM' }],
    ['gemini-3.5-flash-lite', 'low', { thinkingLevel: 'LOW' }],
    ['gemini-3-flash-preview', 'medium', { thinkingLevel: 'MEDIUM' }],
    ['gemini-3.1-pro-preview', 'high', { thinkingLevel: 'HIGH' }],
    ['gemini-3-pro-preview', 'high', { thinkingLevel: 'HIGH' }],
    ['gemini-unverified-model', null, null]
  ];
  for (const [model, level, vertexThinkingConfig] of models) {
    for (const backend of ['gemini_api', 'vertex_ai']) {
      const requests = [];
      const usageEvents = [];
      const properties = {
        GEMINI_MODEL: model,
        GEMINI_API_KEY: 'developer-secret',
        GOOGLE_CLOUD_PROJECT_ID: 'vertex-project'
      };
      const context = loadCataloger({ UrlFetchApp: { fetch: (url, options) => {
        requests.push({ url, options });
        return backend === 'gemini_api' ? mockedInteractionsResponse() : {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ candidates: [{
            finishReason: 'STOP', content: { parts: [{ text: '{}' }] }
          }] })
        };
      } } });
      context.getScriptProperty_ = (key) => properties[key] || '';
      context.buildExtractionPrompt_ = () => 'prompt';
      context.logCatalogEvent_ = (event, details) => {
        if (event === 'gemini-generation-usage') usageEvents.push(details);
      };
      assert.equal(context.callGeminiForPdfWithBackend_(
        { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, backend, ''
      ), '{}');
      assert.equal(requests.length, 1, model + ': ' + backend);
      assert.equal(properties.GEMINI_MODEL, model);
      assert.equal(usageEvents.length, 1);
      assert.equal(usageEvents[0].model, model);
      if (model === 'gemini-3.6-flash' || model === 'gemini-3.7-flash') {
        assert.equal(Object.hasOwn(usageEvents[0], 'estimatedCostUsd'), false);
      }
      const payload = JSON.parse(requests[0].options.payload);
      if (backend === 'gemini_api') {
        assert.equal(payload.model, model);
        assert.equal(payload.store, false);
        assert.equal(Object.hasOwn(payload, 'previous_interaction_id'), false);
        assert.deepEqual(payload.generation_config, Object.assign(
          { max_output_tokens: 16384 }, level ? { thinking_level: level } : {}
        ), model);
        assert.equal(Object.hasOwn(payload, 'generationConfig'), false);
      } else {
        assert.ok(requests[0].url.endsWith('/' + model + ':generateContent'));
        assert.equal(payload.generationConfig.maxOutputTokens, 16384);
        assert.deepEqual(payload.generationConfig.thinkingConfig,
          vertexThinkingConfig || undefined, model);
        assert.deepEqual(Object.keys(payload.generationConfig).sort(),
          ['maxOutputTokens', 'responseMimeType', 'responseSchema']
            .concat(vertexThinkingConfig ? ['thinkingConfig'] : []).sort());
        assert.equal(Object.hasOwn(payload, 'generation_config'), false);
        assert.equal(Object.hasOwn(payload, 'cachedContent'), false);
      }
    }
  }
}

function testConfigureGeminiModelUpdatesTheSharedRuntimeModel() {
  const properties = {};
  const overrides = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => properties[key] || '',
        setProperty: (key, value) => {
          properties[key] = value;
        }
      })
    }
  };
  const context = loadCataloger(overrides);

  assert.equal(context.getGeminiModel_(), 'gemini-3.5-flash-lite');
  properties.GEMINI_MODEL = '  ';
  assert.equal(context.getGeminiModel_(), 'gemini-3.5-flash-lite');
  assert.equal(properties.GEMINI_MODEL, '  ');
  for (const model of ['gemini-3.6-flash', 'gemini-3.7-flash',
    'gemini-2.5-flash', 'gemini-unverified-model']) {
    properties.GEMINI_MODEL = ' ' + model + ' ';
    assert.equal(context.getGeminiModel_(), model);
    assert.equal(context.getSetupStatus().geminiModel, model);
    assert.equal(loadCataloger(overrides).getGeminiModel_(), model);
    assert.equal(properties.GEMINI_MODEL, ' ' + model + ' ');
    const result = context.configureGeminiModel(' ' + model + ' ');
    assert.equal(properties.GEMINI_MODEL, model);
    assert.equal(result.geminiModel, model);
    assert.equal(context.configureGeminiBackend('vertex_ai').geminiModel, model);
    assert.equal(properties.GEMINI_MODEL, model);
    const before = { ...properties };
    for (const invalid of ['', ' ', 'models/' + model, model + '/bad']) {
      assert.throws(() => context.configureGeminiModel(invalid),
        /must be a Gemini model identifier/);
      assert.deepEqual(properties, before);
    }
  }
  const result = context.configureGeminiModel('gemini-flash-latest');
  assert.equal(properties.GEMINI_MODEL, 'gemini-flash-latest');
  assert.equal(result.geminiModel, 'gemini-flash-latest');
  assert.throws(
    () => context.configureGeminiModel('models/gemini-3.7-flash'),
    /must be a Gemini model identifier/
  );

  const backendResult = context.configureGeminiBackend('vertex_ai');
  assert.equal(properties.GEMINI_BACKEND, 'vertex_ai');
  assert.equal(backendResult.geminiModel, 'gemini-flash-latest');
  assert.throws(
    () => context.configureGeminiBackend('paid_backend'),
    /must be gemini_api or vertex_ai/
  );
}

function testEnergygasMigrationRejectsAmbiguityBeforeOrderingOrMutation() {
  const cases = [
    { names: ['Energygas Italia', 'ENERGYGAS'], ambiguous: true },
    { names: ['ENERGYGAS', 'Energygas Italia'], ambiguous: true },
    { names: [' Energygas Italia ', 'energygas'], ambiguous: true },
    { names: ['energygas', ' Energygas Italia '], ambiguous: true },
    { names: ['Energygas-Italia', 'ENERGYGAS'], ambiguous: true },
    { names: ['ENERGYGAS', 'Energygas-Italia'], ambiguous: true },
    { names: ['ENERGYGAS', 'energygas'], duplicate: true },
    { names: ['Energygas Italia'], updated: false },
    { names: ['ENERGYGAS'], updated: true },
    { names: ['ENERGYGAS ITALIA'], updated: true },
    { names: [], updated: false }
  ];
  for (const entry of cases) {
    const config = JSON.parse(fs.readFileSync(path.join(projectRoot, 'config.example.json'), 'utf8'));
    config.canonical_suppliers.push(...entry.names);
    const properties = {
      AUTOMATION_CONFIG_JSON: JSON.stringify(config),
      NOTIFICATION_RECIPIENT: 'owner@example.test', ROOT_FOLDER_ID: 'root-id',
      SPREADSHEET_ID: 'sheet-id', GEMINI_API_KEY: 'fixture-secret'
    };
    const before = { ...properties };
    let writes = 0;
    const context = loadCataloger({ PropertiesService: { getScriptProperties: () => ({
      getProperty: key => properties[key] || '',
      setProperty: (key, value) => { writes += 1; properties[key] = value; }
    }) } });
    context.withCatalogLifecycleLock_ = (_operation, callback) => callback();
    if (entry.ambiguous || entry.duplicate) {
      assert.throws(() => context.renameCatalogerSupplierIdentity('ENERGYGAS', 'Energygas Italia'),
        entry.duplicate ? /normalized duplicates/ : /Supplier identities are ambiguous/,
        JSON.stringify(entry.names));
      assert.equal(writes, 0);
      assert.deepEqual(properties, before);
    } else {
      const result = context.renameCatalogerSupplierIdentity('ENERGYGAS', 'Energygas Italia');
      assert.equal(result.updated, entry.updated);
      assert.equal(writes, entry.updated ? 1 : 0);
      if (!entry.updated) assert.deepEqual(properties, before);
      if (entry.updated) {
        const saved = JSON.parse(properties.AUTOMATION_CONFIG_JSON);
        assert.equal(saved.canonical_suppliers.filter(name => name === 'Energygas Italia').length, 1);
        assert.deepEqual(context.renameCatalogerSupplierIdentity('ENERGYGAS', 'Energygas Italia').updated, false);
        assert.equal(writes, 1, 'Repeated migration must not write again');
      }
    }
  }
}
testEnergygasMigrationRejectsAmbiguityBeforeOrderingOrMutation();

function testEnergygasCanonicalSpellingMigrationUpdatesConfigReferences() {
  const properties = {};
  const context = loadCataloger({
    PropertiesService: {
      getScriptProperties: () => ({
        setProperty: (key, value) => { properties[key] = value; }
      })
    }
  });
  const config = {
    canonical_supplies: ['Electricity'],
    sheet_by_supply: { Electricity: 'Electricity' },
    canonical_suppliers: ['ENERGYGAS', 'OENERGY'],
    supplier_aliases: { 'ENERGYGAS ITALIA SRL': 'ENERGYGAS' },
    destination_templates: {
      'Electricity|ENERGYGAS': 'Energia Elettrica/ENERGYGAS/{year}',
      'Gas|OENERGY': 'Gas/OENERGY/{year}'
    },
    frequency_overrides: [{
      supplier: 'ENERGYGAS', supply_type: 'Electricity', frequency: 'monthly'
    }]
  };
  context.assertCatalogConfiguration_ = () => {};
  context.withCatalogLifecycleLock_ = (_label, callback) => callback();
  context.getAutomationConfig_ = () => config;
  context.validateAutomationConfig_ = (value) => {
    assert.ok(value.canonical_suppliers.includes('Energygas Italia'));
  };

  const result = context.renameCatalogerSupplierIdentity('ENERGYGAS', 'Energygas Italia');

  assert.equal(result.updated, true);
  assert.deepEqual(config.canonical_suppliers, ['Energygas Italia', 'OENERGY']);
  assert.equal(config.supplier_aliases['ENERGYGAS ITALIA SRL'],
    'Energygas Italia');
  assert.equal(config.destination_templates[
    'Electricity|Energygas Italia'
  ], 'Energia Elettrica/ENERGYGAS/{year}');
  assert.equal(config.frequency_overrides[0].supplier, 'Energygas Italia');
  assert.ok(properties.AUTOMATION_CONFIG_JSON);

  // Read the persisted configuration and unchanged historical cells through
  // both consumers of supplier identity after the actual migration producer.
  const migrated = JSON.parse(properties.AUTOMATION_CONFIG_JSON);
  context.getAutomationConfig_ = () => migrated;
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  const headers = ['Supplier', 'Frequency', 'Issue date', 'Account holder',
    'Service address', 'Source file', 'Invoice number', 'VAT', 'Total', 'Net'];
  context.getHeaderAliases_ = (key) => ({
    supplier: ['Supplier'], frequency: ['Frequency'], issueDate: ['Issue date'],
    accountHolder: ['Account holder'], serviceAddress: ['Service address'],
    sourceFile: ['Source file'], identifier: ['Invoice number'], vat:['VAT'], total:['Total'], netCosts:['Net']
  })[key] || [];
  const layout = { headerRow: 1, headers,
    lookup: Object.fromEntries(headers.map((header, index) => [header.toLowerCase(), index + 1])) };
  context.getSheetLayout_ = () => layout;
  const invoice = { ...validInvoice(), supplier: context.normalizeSupplier_('ENERGYGAS'),
    supply_type: 'Electricity', issue_date: '2026-06-16', original_file_id: 'current-file' };
  let rows = [['ENERGYGAS', 'monthly', '2026-06-16', invoice.account_holder,
    invoice.address_evidence, 'old-file', invoice.identifier, 2, 12, 10]];
  const sheet = {
    getLastRow: () => rows.length + 1,
    getRange: (row) => ({ getValues: () => rows, getFormulas:()=>[headers.map(()=> '')], row })
  };
  context.SpreadsheetApp = { openById: () => ({
    getSpreadsheetTimeZone: () => 'Etc/UTC',
    getSheetByName: (name) => name === 'Electricity' ? sheet : null
  }) };
  context.getFileFromSourceCell_ = (cell) => {
    const id = rows[cell.row - 2][5];
    return id ? { getId: () => id, isTrashed:()=>false } : null;
  };
  context.sha256ForFile_ = () => 'same-hash';
  context.getServiceIdentityControls_ = () => ({account_holder:invoice.account_holder});
  context.getRootFolderId_ = () => 'root';
  context.DriveApp = {getFolderById:()=>({getId:()=> 'root'})};
  context.isFileInFolder_ = () => false;
  context.hasMutationJournal_ = () => false;
  context.PropertiesService = {getScriptProperties:()=>({getProperty:()=> 'IMPORTED'})};
  for (const historicalSupplier of ['ENERGYGAS', ' energygas ',
    'ENERGYGAS ITALIA SRL', 'Energygas Italia']) {
    rows[0][0] = historicalSupplier;
    const before = JSON.stringify(rows);
    assert.equal(context.findDuplicate_(invoice, 'same-hash', 'current-file').status, 'duplicate');
    assert.equal(context.findDuplicate_(invoice, 'different-hash', 'current-file').status, 'conflict');
    const later = { ...invoice, issue_date: '2026-07-16' };
    assert.equal(context.getHistoricalInvoiceFrequencyEvidence_(later).frequency, 'monthly');
    assert.equal(JSON.stringify(rows), before);
  }
  rows[0][0] = 'OENERGY';
  assert.equal(context.findDuplicate_(invoice, 'same-hash', 'current-file').status, 'none');
  assert.equal(context.getHistoricalInvoiceFrequencyEvidence_({
    ...invoice, issue_date: '2026-07-16'
  }).state, 'empty');
  rows[0][0] = 'ENERGYGAS';
  for (const [column, differentValue] of [[2, '2026-08-16'],
    [3, 'Other Holder'], [4, 'Other Street 1, Rivermouth']]) {
    const originalValue = rows[0][column];
    rows[0][column] = differentValue;
    assert.equal(context.getHistoricalInvoiceFrequencyEvidence_({
      ...invoice, issue_date: '2026-07-16'
    }).state, 'empty');
    rows[0][column] = originalValue;
  }
  for (const [column, differentValue] of [[2, '2026-08-16'], [6, 'OTHER-INVOICE']]) {
    const originalValue = rows[0][column];
    rows[0][column] = differentValue;
    assert.equal(context.findDuplicate_(invoice, 'same-hash', 'current-file').status, 'none');
    rows[0][column] = originalValue;
  }
  assert.equal(context.getHistoricalInvoiceFrequencyEvidence_({
    ...invoice, supply_type: 'Gas', issue_date: '2026-07-16'
  }).state, 'empty');
  rows[0][5] = 'current-file';
  assert.equal(context.findDuplicate_(invoice, 'same-hash', 'current-file').status, 'none');
  assert.equal(context.getHistoricalInvoiceFrequencyEvidence_({
    ...invoice, issue_date: '2026-07-16'
  }).state, 'empty');
  rows[0][5] = 'old-file';
  rows.push([...rows[0]]);
  assert.equal(context.findDuplicate_(invoice, 'same-hash', 'current-file').status, 'conflict');
  rows[1][1] = 'quarterly';
  rows[1][5] = 'other-old-file';
  rows[1][6] = 'OTHER-INVOICE';
  assert.equal(context.getHistoricalInvoiceFrequencyEvidence_({
    ...invoice, issue_date: '2026-07-16'
  }).state, 'conflict');
  rows = [rows[0]];
  rows[0][5] = '';
  assert.equal(context.findDuplicate_(invoice, 'same-hash', 'current-file').status, 'conflict');
  assert.equal(context.getHistoricalInvoiceFrequencyEvidence_({
    ...invoice, issue_date: '2026-07-16'
  }).state, 'empty');
  assert.equal(migrated.destination_templates['Electricity|Energygas Italia'],
    'Energia Elettrica/ENERGYGAS/{year}');

  for (const [left, right] of [['', ''], [null, 'Energygas Italia'],
    ['ENERGYGAS OTHER', 'Energygas Italia']]) {
    assert.equal(context.supplierIdentitiesMatch_(left, right, migrated), false);
  }
  assert.equal(context.supplierIdentitiesMatch_('ENERGYGAS', 'Energygas Italia', {
    canonical_suppliers: ['ENERGYGAS', 'Energygas Italia'], supplier_aliases: {}
  }), false);
  assert.equal(context.supplierIdentitiesMatch_('ENERGYGAS', 'Energygas Italia', {
    canonical_suppliers: ['OTHER'], supplier_aliases: {}
  }), false);
}

function testVertexCostEstimateDoesNotReusePricingForGeminiLatest() {
  const context = loadCataloger();
  const usage = {
    promptTokenCount: 1000000,
    candidatesTokenCount: 1000000,
    thoughtsTokenCount: 0
  };

  assert.equal(
    context.estimateGeminiUsageCostUsd_('vertex_ai', 'gemini-flash-latest', usage),
    null
  );
  assert.equal(
    JSON.stringify(context.estimateGeminiUsageCostUsd_(
      'vertex_ai', 'gemini-2.5-flash', usage
    )),
    JSON.stringify({
      pricingSource: 'vertex-ai-standard-list-price-2026-07',
      estimatedInputCostUsd: 0.3,
      estimatedOutputCostUsd: 2.5,
      estimatedCostUsd: 2.8
    })
  );
}

function testGeminiLatestUsageTelemetryOmitsUnpricedEstimate() {
  const events = [];
  const context = loadCataloger();
  context.getGeminiModel_ = () => 'gemini-flash-latest';
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });
  context.logGeminiUsage_({
    promptTokenCount: 1,
    candidatesTokenCount: 2,
    thoughtsTokenCount: 3,
    totalTokenCount: 6
  }, { getId: () => 'file-id' }, 'vertex_ai', '', 1);

  const payload = events[0].details;
  assert.equal(events[0].event, 'gemini-generation-usage');
  assert.equal(payload.model, 'gemini-flash-latest');
  assert.equal(payload.promptTokenCount, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, 'estimatedCostUsd'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, 'pricingSource'), false);

  context.getGeminiModel_ = () => 'unpriced-model';
  context.logGeminiUsage_({ promptTokenCount: 1 }, { getId: () => 'file-id' },
    'vertex_ai', '', 1);
  const unknownPayload = events[1].details;
  assert.equal(Object.prototype.hasOwnProperty.call(unknownPayload, 'estimatedCostUsd'), false);
}

function testProviderUsagePresenceAndCostSufficiencyThroughCaller() {
  const fields = { promptTokenCount: 'total_input_tokens', candidatesTokenCount: 'total_output_tokens',
    thoughtsTokenCount: 'total_thought_tokens', totalTokenCount: 'total_tokens',
    cachedContentTokenCount: 'total_cached_tokens' };
  const zero = Object.fromEntries(Object.keys(fields).map(field => [field, 0]));
  const cases = [
    ['missing', undefined, false, false], ['null', null, false, false],
    ['empty', {}, false, false], ['array', [], false, false],
    ['array with record', [{ promptTokenCount: 2 }], false, false],
    ['string', 'usage unavailable', false, false], ['boolean', true, false, false],
    ['scalar zero', 0, false, false], ['scalar positive', 4, false, false],
    ['unknown fields', { total_tool_use_tokens: 2 }, false, false],
    ['invalid counters', { promptTokenCount: '2', candidatesTokenCount: -1,
      thoughtsTokenCount: true, totalTokenCount: null }, false, false],
    ['zero', zero, true, true],
    ['populated', { promptTokenCount: 11, candidatesTokenCount: 7, thoughtsTokenCount: 3,
      totalTokenCount: 21, cachedContentTokenCount: 5 }, true, true],
    ['partial with invalid siblings', { promptTokenCount: 2, candidatesTokenCount: '3',
      thoughtsTokenCount: -1 }, true, false],
    ...Object.keys(fields).flatMap(field => [
      [field + ' only', { [field]: 2 }, true, false],
      [field + ' explicit zero only', { [field]: 0 }, true, false]
    ])
  ];
  for (const backend of ['gemini_api', 'vertex_ai']) {
    for (const model of ['gemini-2.5-flash', 'gemini-flash-latest']) {
      for (const [name, metadata, present, sufficient] of cases) {
        const events = [];
        let calls = 0;
        const usage = backend === 'gemini_api' && metadata && typeof metadata === 'object' &&
          !Array.isArray(metadata) ? Object.fromEntries(Object.entries(metadata)
            .map(([key, value]) => [fields[key] || key, value])) : metadata;
        const body = backend === 'gemini_api' ? {
          status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: '{}' }] }], usage
        } : { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }],
          usageMetadata: usage };
        const context = loadCataloger({ UrlFetchApp: { fetch: () => {
          calls += 1;
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
        } } });
        context.getGeminiModel_ = () => model;
        context.getScriptProperty_ = key => key === 'GOOGLE_CLOUD_PROJECT_ID' ? 'vertex-project' : 'test-key';
        context.buildExtractionPrompt_ = () => 'prompt';
        context.logCatalogEvent_ = (event, payload) => {
          if (event === 'gemini-generation-usage') events.push(payload);
        };
        assert.equal(context.callGeminiForPdfWithBackend_(
          { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, backend, '', { attempt: 2 }
        ), '{}', name);
        assert.equal(calls, 1, name + ': accounting does not retry generation');
        assert.equal(events.length, 1);
        const payload = events[0];
        assert.equal(payload.usageMetadataPresent, present, name + ': ' + backend);
        assert.equal(payload.backend, backend);
        assert.equal(payload.model, model);
        assert.equal(payload.extractionAttempt, 2);
        for (const field of Object.keys(fields)) {
          const value = metadata && metadata[field];
          assert.equal(payload[field], typeof value === 'number' && value >= 0 ? value : 0, name + ': ' + field);
        }
        const priced = backend === 'vertex_ai' && model === 'gemini-2.5-flash' && sufficient;
        for (const key of ['pricingSource', 'estimatedCostUsd', 'estimatedInputCostUsd', 'estimatedOutputCostUsd']) {
          assert.equal(Object.hasOwn(payload, key), priced, name + ': ' + key);
        }
        const directEstimate = context.estimateGeminiUsageCostUsd_(backend, model, metadata);
        if (priced) {
          assert.equal(payload.estimatedCostUsd, directEstimate.estimatedCostUsd);
          assert.equal(payload.estimatedCostUsd,
            Math.round((metadata.promptTokenCount * 0.3 +
              (metadata.candidatesTokenCount + metadata.thoughtsTokenCount) * 2.5) * 100) / 100000000);
        } else {
          assert.equal(directEstimate, null, name + ': pure estimate rejects insufficient accounting');
        }
      }
    }
  }
  const context = loadCataloger();
  for (const field of ['promptTokenCount', 'candidatesTokenCount', 'thoughtsTokenCount']) {
    for (const value of [undefined, null, NaN, Infinity, -1, true, '0']) {
      assert.equal(context.estimateGeminiUsageCostUsd_('vertex_ai', 'gemini-2.5-flash',
        { ...zero, [field]: value }), null);
    }
  }
}
testProviderUsagePresenceAndCostSufficiencyThroughCaller();

function testIncompleteGeminiResponseReportsFinishReason() {
  const events = [];
  const context = loadCataloger({
    UrlFetchApp: {
      fetch: () => mockedInteractionsResponse('{"partial":', 'max_tokens',
        'done')
    }
  });
  context.getGeminiModel_ = () => 'gemini-2.5-flash';
  context.getScriptProperty_ = () => 'developer-secret';
  context.buildExtractionPrompt_ = () => 'prompt';
  context.logGeminiUsage_ = () => {};
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  assert.throws(
    () => context.callGeminiForPdfWithBackend_(
      { getBytes: () => [1, 2, 3] },
      [],
      'policy',
      { getId: () => 'file-id' },
      'gemini_api',
      ''
    ),
    /finish reason: MAX_TOKENS/
  );
  assert.equal(
    events.find((entry) => entry.event === 'gemini-generation-response')
      .details.finishReason,
    'MAX_TOKENS'
  );
}

function testGeminiResponseWithoutFinishReasonFailsClosed() {
  const context = loadCataloger({
    UrlFetchApp: {
      fetch: () => ({
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          model: 'gemini-3.8-flash',
          status: 'completed',
          steps: []
        })
      })
    }
  });
  context.getGeminiModel_ = () => 'gemini-3.7-flash';
  context.getScriptProperty_ = () => 'developer-secret';
  context.buildExtractionPrompt_ = () => 'prompt';
  context.logGeminiUsage_ = () => {};
  context.logCatalogEvent_ = () => {};

  assert.throws(
    () => context.callGeminiForPdfWithBackend_(
      { getBytes: () => [1, 2, 3] },
      [],
      'policy',
      { getId: () => 'file-id' },
      'gemini_api',
      ''
    ),
    /finish reason: UNSPECIFIED/
  );
}

function testDepletedPrepaymentCreditsSwitchToVertexForOneHour(model = 'gemini-2.5-flash') {
  const requests = [];
  const events = [];
  const properties = {
    GEMINI_API_KEY: 'developer-secret',
    GEMINI_MODEL: model,
    GEMINI_BACKEND: 'gemini_api',
    GEMINI_AUTO_VERTEX_FALLBACK: 'true',
    GOOGLE_CLOUD_PROJECT_ID: 'cataloger-project'
  };
  const responses = [
    {
      getResponseCode: () => 429,
      getContentText: () => JSON.stringify({
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: 'Your prepayment credits are depleted. Please go to AI Studio at ' +
            'https://ai.studio/projects to manage your project and billing. Learn more at ' +
            'https://ai.google.dev/gemini-api/docs/billing#prepay.'
        }
      })
    },
    {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: '{}' }] }
        }]
      })
    },
    {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: '{}' }] }
        }]
      })
    },
    mockedInteractionsResponse()
  ];
  const context = loadCataloger({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => properties[key] || '',
        setProperty: (key, value) => {
          properties[key] = value;
        }
      })
    },
    UrlFetchApp: {
      fetch: (url, options) => {
        requests.push({ url, options });
        return responses.shift();
      }
    }
  });
  context.getVertexAiLocation_ = () => 'global';
  context.getScriptProperty_ = (key) => properties[key] || '';
  context.buildExtractionPrompt_ = () => 'prompt';
  context.logCatalogEvent_ = (event, details) => {
    events.push({ event, details });
  };

  const blob = { getBytes: () => [1, 2, 3] };
  const firstResult = context.callGeminiForPdf_(
    blob,
    {},
    'policy',
    { getId: () => 'first-file-id' }
  );

  assert.equal(firstResult, '{}');
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /generativelanguage\.googleapis\.com/);
  assert.match(requests[1].url, /aiplatform\.googleapis\.com/);
  const fallbackSchema = JSON.parse(requests[1].options.payload)
    .generationConfig.responseSchema;
  assert.deepEqual(fallbackSchema.properties.frequency_source_evidence, {
    type: 'STRING', nullable: true, enum: ['printed']
  });
  assert.deepEqual(fallbackSchema.properties.sheet_values.items.properties.value, {
    anyOf: [{ type: 'STRING' }, { type: 'NUMBER' }, { type: 'BOOLEAN' }],
    nullable: true
  });
  assert.ok(Number(properties.GEMINI_VERTEX_FALLBACK_UNTIL) > Date.now());
  assert.equal(
    events.find((entry) => entry.event === 'gemini-vertex-fallback-activated')
      .details.reason,
    'gemini-api-prepayment-credits-depleted'
  );

  const secondResult = context.callGeminiForPdf_(
    blob,
    {},
    'policy',
    { getId: () => 'second-file-id' }
  );
  assert.equal(secondResult, '{}');
  assert.match(requests[2].url, /aiplatform\.googleapis\.com/);

  properties.GEMINI_VERTEX_FALLBACK_UNTIL = String(Date.now() - 1);
  const thirdResult = context.callGeminiForPdf_(
    blob,
    {},
    'policy',
    { getId: () => 'third-file-id' }
  );
  assert.equal(thirdResult, '{}');
  assert.match(requests[3].url, /generativelanguage\.googleapis\.com/);
  for (const index of [0, 3]) {
    const payload = JSON.parse(requests[index].options.payload);
    assert.equal(payload.model, model);
    assert.equal(payload.store, false);
    assert.deepEqual(payload.generation_config, {
      max_output_tokens: 16384, thinking_level: 'medium'
    });
  }
  for (const index of [1, 2]) {
    assert.ok(requests[index].url.endsWith('/' + model + ':generateContent'));
    const payload = JSON.parse(requests[index].options.payload);
    assert.equal(payload.generationConfig.maxOutputTokens, 16384);
    assert.deepEqual(payload.generationConfig.thinkingConfig,
      model === 'gemini-2.5-flash' ? { thinkingBudget: 4096 } : { thinkingLevel: 'MEDIUM' });
    assert.equal(Object.hasOwn(payload, 'generation_config'), false);
  }
  assert.equal(properties.GEMINI_MODEL, model);
  const usage = events.filter((entry) => entry.event === 'gemini-generation-usage');
  assert.equal(usage.length, 3);
  assert.ok(usage.every((entry) => entry.details.model === model));
}

function testFormerDefaultPinsSurviveFallbackAndCooldown() {
  for (const model of ['gemini-3.6-flash', 'gemini-3.7-flash']) {
    testDepletedPrepaymentCreditsSwitchToVertexForOneHour(model);
  }
}

function testRepairContextSurvivesAutomaticVertexFallback() {
  const requests = [];
  const events = [];
  const usageAttempts = [];
  const responses = [
    {
      getResponseCode: () => 429,
      getContentText: () => JSON.stringify({
        error: {
          code: 'quota_exceeded',
          message: 'Quota exhausted.'
        }
      })
    },
    {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: '{}' }] }
        }],
        usageMetadata: { promptTokenCount: 1 }
      })
    }
  ];
  const context = loadCataloger({
    UrlFetchApp: {
      fetch: (url, options) => {
        requests.push({ url, payload: JSON.parse(options.payload) });
        return responses.shift();
      }
    }
  });
  context.getGeminiModel_ = () => 'gemini-2.5-flash';
  context.getVertexAiLocation_ = () => 'global';
  context.getScriptProperty_ = (key) => key === 'GEMINI_API_KEY' ?
    'developer-secret' : 'cataloger-project';
  context.isAutomaticVertexFallbackEnabled_ = () => true;
  context.activateTemporaryVertexFallback_ = () => {};
  context.buildExtractionPrompt_ = (_headers, _policy, repairContext) =>
    'repair-attempt:' + repairContext.attempt;
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });
  context.logGeminiUsage_ = (_usage, _file, _backend, _reason,
    extractionAttempt) => usageAttempts.push(extractionAttempt);
  const repairContext = {
    attempt: 2,
    previousExtraction: { identifier: '' },
    feedback: { issues: [{ code: 'invoice_identifier_missing' }] },
    history: []
  };

  assert.equal(context.callGeminiForPdfWithBackend_(
    { getBytes: () => [1, 2, 3] }, {}, 'policy',
    { getId: () => 'file-id' }, 'gemini_api', '', repairContext
  ), '{}');
  assert.equal(requests.length, 2);
  requests.forEach((request) => {
    const prompt = request.url.includes('aiplatform.googleapis.com') ?
      request.payload.contents[0].parts[0].text : request.payload.input[0].text;
    assert.equal(prompt, 'repair-attempt:2');
  });
  assert.equal(events.filter((entry) =>
    ['gemini-generation-request', 'gemini-generation-response']
      .includes(entry.event)).every((entry) =>
    entry.details.extractionAttempt === 2), true);
  assert.deepEqual(usageAttempts, [2]);
  assert.equal(JSON.stringify(events).includes('invoice_identifier_missing'), false);
}

function testEmailReportIncludesSoftwareVersion() {
  const context = loadCataloger();
  vm.runInContext(
    fs.readFileSync(path.join(projectRoot, 'locales/en.gs'), 'utf8'),
    context,
    { filename: 'locales/en.gs' }
  );
  context.getLocalization_ = () => context.getEnglishLocalization_();

  const report = context.formatResult_({
    status: 'ERROR',
    originalName: 'invoice.pdf',
    assignedName: '',
    fileUrl: 'https://drive.test/file-id',
    destination: '',
    supplySupplier: '',
    extracted: {},
    actions: 'No changes.',
    problem: 'Provider unavailable.',
    recommendedAction: 'Retry later.'
  });

  assert.equal(
    report.startsWith(
      'Software version: ' + context.getApplicationVersion() + '\nSTATUS: ERROR\n'
    ),
    true
  );
  assert.match(report, /Failure stage: not available/);
  assert.match(report, /Persistence: not available/);

  const linkedReport = context.formatResult_(Object.assign({}, {
    status: 'ERROR', originalName: 'invoice.pdf', fileUrl: 'https://drive.test/file-id',
    extracted: {}, actions: 'No changes.', problem: 'Provider unavailable.',
    recommendedAction: 'Retry later.', supplierProfilesUrl: 'https://drive.test/profiles',
    retryUrl: 'https://script.google.com/home/projects/script-id/edit?function=retryFailedUtilitiesCataloging'
  }));
  assert.match(linkedReport, /Supplier profiles and proposals: https:\/\/drive\.test\/profiles/);
  assert.match(linkedReport, /Retry import: https:\/\/script\.google\.com\/home\/projects\/script-id/);
}

function testPostExtractionSpreadsheetErrorReportPreservesDiagnostics() {
  const cloudPayloads = [];
  const consoleErrors = [];
  const extraction = validInvoice();
  extraction.contract_number = 'CONTRACT-RECOVERY';
  extraction.customer_code = 'CUSTOMER-RECOVERY';
  extraction.frequency = 'monthly';
  extraction.sheet_values = [
    { header: 'Consumption quantity F1', value: 368.74 },
    { header: 'Unit cost F1', value: 0.12 }
  ];
  const file = {
    getId: () => 'file-id',
    getName: () => 'invoice.pdf',
    getSize: () => 10,
    getUrl: () => 'https://drive.test/file-id'
  };
  const context = loadCataloger({
    Logger: { log: (payload) => cloudPayloads.push(payload) },
    console: { error: (message) => consoleErrors.push(message) }
  });
  vm.runInContext(
    fs.readFileSync(path.join(projectRoot, 'locales/en.gs'), 'utf8'),
    context,
    { filename: 'locales/en.gs' }
  );
  context.getLocalization_ = () => context.getEnglishLocalization_();
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityData_ = () => extraction;
  context.validateExtraction_ = () => ({ valid: true });
  context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
  context.validateTargetSheetValues_ = () => ({ valid: true });
  context.findDuplicate_ = () => ({ status: 'none' });
  context.buildAssignedName_ = () => 'assigned.pdf';
  context.saveMutationJournal_ = () => {};
  context.updateMutationJournal_ = () => {};
  context.getDestinationFolder_ = () => ({ folder: {}, path: 'Water/2026' });
  context.getDestinationCollision_ = () => ({ status: 'none' });
  context.importUtilityInvoiceToSheet_ = () => {
    const error = new Error('Spreadsheet formula total verification failed for: Total cost');
    error.verificationDiscrepancies = [{
      field: 'Total cost',
      expected: 14.64,
      actual: 12.34,
      valueType: 'money',
      tolerance: 0.02
    }];
    throw error;
  };
  context.rollbackProcessingMutations_ = (_file, _root, _name, state) => {
    state.rollbackErrors = [];
  };
  context.describeError_ = (error) => error.message;
  context.classifyCatalogErrorForLog_ = () => 'spreadsheet';
  context.attachMutationJournal_ = (result) => result;

  const result = context.processIntakeFile_(file, {}, 'policy');
  const report = context.formatResult_(result);

  assert.equal(result.status, 'ERROR');
  assert.deepEqual(JSON.parse(JSON.stringify(result.extracted)), extraction);
  assert.equal(result.supplySupplier, 'Water / SUPPLIER');
  assert.equal(result.failureStage, 'spreadsheet-write-and-verify');
  assert.equal(result.extractionValidated, true);
  assert.match(report, /Failure stage: Writing and verifying spreadsheet row/);
  assert.match(report, /Gemini extracted data: available, not imported/);
  assert.ok(report.includes('Extracted snapshot: ' + JSON.stringify(extraction)));
  assert.match(report, /Persistence: no import persisted; rollback completed/);
  assert.match(report, /Supply \/ supplier: Water \/ SUPPLIER/);
  assert.match(report, /Total: 14\.64 EUR/);
  assert.match(report, /Reconciliation check: passed: 14\.64 EUR \/ 14\.64 EUR/);
  assert.match(report,
    /Detected discrepancy: field Total cost; expected 14\.64 EUR; observed 12\.34 EUR; tolerance 0\.02 EUR/);
  const blocked = { ...result, status: 'BLOCKED NEEDS REVIEW' };
  assert.ok(context.formatResult_(blocked).includes('Extracted snapshot: ' + JSON.stringify(extraction)),
    'A blocked extraction must retain its evidence for review');
  assert.deepEqual(JSON.parse(JSON.stringify(cloudPayloads)), [
    {
      message: 'extraction-validation-completed',
      component: 'drive-utilities-cataloger',
      applicationVersion: vm.runInContext('CONFIG.APP_VERSION', context),
      event: 'extraction-validation-completed',
      fileId: 'file-id',
      extractionAttempt: 1,
      valid: true,
      stage: 'target-spreadsheet',
      issueCode: ''
    },
    {
      message: 'catalog-file-processing-error',
      component: 'drive-utilities-cataloger',
      applicationVersion: vm.runInContext('CONFIG.APP_VERSION', context),
      event: 'catalog-file-processing-error',
      fileId: 'file-id',
      errorType: 'Error',
      errorCategory: 'spreadsheet',
      failureStage: 'spreadsheet-write-and-verify'
    }
  ]);
  assert.deepEqual(consoleErrors, [
    'Catalog file processing failed for file ID file-id (spreadsheet).'
  ]);
  const cloudText = JSON.stringify({ cloudPayloads, consoleErrors });
  [
    extraction.supplier,
    extraction.identifier,
    extraction.period_start,
    String(extraction.total),
    '12.34',
    'Spreadsheet formula total verification failed for: Total cost'
  ].forEach((sensitiveValue) => {
    assert.equal(cloudText.includes(sensitiveValue), false);
  });

  vm.runInContext(
    fs.readFileSync(path.join(projectRoot, 'locales/it.gs'), 'utf8'),
    context,
    { filename: 'locales/it.gs' }
  );
  context.getLocalization_ = () => context.getItalianLocalization_();
  const italianReport = context.formatResult_(result);
  assert.match(italianReport, /Fase errore: Scrittura e verifica riga del foglio/);
  assert.match(italianReport, /Dati estratti da Gemini: disponibili, non importati/);
  assert.ok(italianReport.includes('Snapshot estrazione: ' +
    JSON.stringify(extraction)));
  assert.match(italianReport,
    /Stato importazione: nessun import persistito; rollback completato/);
  assert.match(italianReport,
    /Verifica quadratura: superata: 14\.64 EUR \/ 14\.64 EUR/);
  assert.match(italianReport,
    /Discrepanza rilevata: campo Total cost; atteso 14\.64 EUR; riscontrato 12\.34 EUR; tolleranza 0\.02 EUR/);

  context.rollbackProcessingMutations_ = (_file, _root, _name, state) => {
    state.rollbackErrors = ['Spreadsheet rollback failed: service unavailable'];
  };
  const incompleteRollbackResult = context.processIntakeFile_(file, {}, 'policy');
  assert.equal(incompleteRollbackResult.rollbackCompleted, false);
  assert.equal(incompleteRollbackResult.keepMutationJournal, true);
  assert.match(context.formatResult_(incompleteRollbackResult),
    /Stato importazione: rollback incompleto; verifica manuale necessaria/);
}

function testFailedFirstImportRestoresServiceIdentityControls() {
  const context = loadCataloger();
  const cells = {
    holder: 'Avery North',
    address: 'Cedar Meridian Boulevard 125 99991 Rivermouth'
  };
  const sheet = {
    getName: () => 'Water',
    getRange: (_row, column) => ({
      setRichTextValue: (value) => {
        if (column === 5) {
          cells.holder = value.text;
        } else if (column === 6) {
          cells.address = value.text;
        }
      }
    })
  };
  const bootstrap = {
    sheet,
    metadataRow: 1,
    holderColumn: 5,
    addressColumn: 6,
    previousAccountHolder: 'Enter account holder here',
    previousServiceAddress: 'Enter service address here',
    started: true,
    completed: true
  };
  const file = {
    getId: () => 'file-id',
    getName: () => 'invoice.pdf',
    getSize: () => 100,
    getUrl: () => 'https://drive.test/file-id',
    setName: () => { throw new Error('Drive rename failed'); }
  };
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityDataWithRepair_ = () => ({
    extracted: validInvoice(),
    validation: { valid: true, stage: 'target-spreadsheet' }
  });
  context.findDuplicate_ = () => ({ status: 'none' });
  context.buildAssignedName_ = () => 'assigned.pdf';
  context.saveMutationJournal_ = () => {};
  context.updateMutationJournal_ = () => {};
  context.getDestinationFolder_ = () => ({ folder: {}, path: 'Water/2026' });
  context.getDestinationCollision_ = () => ({ status: 'none' });
  context.importUtilityInvoiceToSheet_ = () => ({
    link: 'https://sheets.test',
    sheet,
    row: 3,
    created: true,
    serviceIdentityBootstrap: bootstrap
  });
  context.rollbackImportedRow_ = () => {};
  context.refreshElectricityDashboardAfterRollback_ = () => {};
  context.logCatalogEvent_ = () => {};
  context.classifyCatalogErrorForLog_ = () => 'drive';

  const result = context.processIntakeFile_(file, {}, 'policy');

  assert.equal(result.status, 'ERROR');
  assert.equal(cells.holder, 'Enter account holder here');
  assert.equal(cells.address, 'Enter service address here');
}

function testPreExtractionErrorReportKeepsDataUnavailable() {
  const file = {
    getId: () => 'file-id',
    getName: () => 'invoice.pdf',
    getSize: () => 10,
    getUrl: () => 'https://drive.test/file-id'
  };
  const context = loadCataloger({ Logger: { log: () => {} } });
  vm.runInContext(
    fs.readFileSync(path.join(projectRoot, 'locales/en.gs'), 'utf8'),
    context,
    { filename: 'locales/en.gs' }
  );
  context.getLocalization_ = () => context.getEnglishLocalization_();
  context.sha256ForFile_ = () => {
    throw new Error('Gemini network error');
  };
  context.attachMutationJournal_ = (result) => result;

  const result = context.processIntakeFile_(file, {}, 'policy');
  const report = context.formatResult_(result);

  assert.equal(result.status, 'ERROR');
  assert.deepEqual(JSON.parse(JSON.stringify(result.extracted)), {});
  assert.equal(result.extractionValidated, false);
  assert.equal(result.failureStage, 'extracting-document-data');
  assert.match(report, /Gemini extracted data: not available/);
  assert.match(report, /Reconciliation check: not applicable/);
}

function testErrorResultMarksRetainedDestinationFoldersAsIncomplete() {
  const context = loadCataloger();
  const file = {
    getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/file-id'
  };

  const result = context.buildErrorResult_(
    file,
    'Drive destination creation failed.',
    'Inspect the intake folder before retrying.',
    'invoice.pdf',
    { createdFolderPath: 'Water/2026', rollbackErrors: [] }
  );

  assert.equal(result.rollbackCompleted, false);
  assert.match(result.actions, /Automatic rollback was incomplete/);
  assert.match(result.actions, /empty destination folders may remain at Water\/2026/);
  assert.doesNotMatch(result.actions, /Any partial Drive or spreadsheet mutation was rolled back/);
}

function testDestinationFolderCreationCheckpointsEachCreatedPath() {
  const context = loadCataloger();
  const fileId = 'destination-checkpoint-file-id';
  const { store } = installScriptPropertyStore(context);
  const journalKey = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX', context
  ) + fileId;
  const file = {
    getId: () => fileId,
    getName: () => 'invoice.pdf',
    getSize: () => 10,
    getUrl: () => 'https://drive.test/destination-checkpoint-file-id'
  };
  const failingChild = {
    getFoldersByName: () => {
      const journal = JSON.parse(store[journalKey]);
      assert.equal(journal.createdFolderPath, 'Water');
      assert.equal(journal.failureStage, 'preparing-drive-destination');
      throw new Error('second destination folder lookup failed');
    }
  };
  const rootFolder = {
    getFoldersByName: () => driveIterator([]),
    createFolder: (name) => {
      assert.equal(name, 'Water');
      return failingChild;
    }
  };
  context.getAutomationConfig_ = () => ({
    destination_templates: {},
    canonical_suppliers: []
  });
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityData_ = () => validInvoice();
  context.validateExtraction_ = () => ({ valid: true });
  context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
  context.validateTargetSheetValues_ = () => ({ valid: true });
  context.findDuplicate_ = () => ({ status: 'none' });
  context.buildAssignedName_ = () => 'assigned.pdf';
  context.rollbackProcessingMutations_ = (_file, _root, _name, state) => {
    state.rollbackErrors = [];
  };
  context.describeError_ = (error) => error.message;
  context.classifyCatalogErrorForLog_ = () => 'drive';
  context.logCatalogEvent_ = () => {};

  const result = context.processIntakeFile_(file, rootFolder, 'policy');

  assert.equal(result.rollbackCompleted, false);
  assert.match(result.actions, /empty destination folders may remain at Water/);
  assert.equal(JSON.parse(store[journalKey]).createdFolderPath, 'Water');
}

function testTerminalQuotaClassificationAndPaidRouting() {
  const violation = (quotaId, metric = 'generativelanguage.googleapis.com/generate_content_free_tier_requests') =>
    ({ quotaMetric: metric, quotaId });
  const daily = violation('GenerateRequestsPerDayPerProjectPerModel-FreeTier');
  const minute = violation('GenerateRequestsPerMinutePerProjectPerModel-FreeTier');
  const legacy = (violations, extra = {}) => ({ error: { code: 429, status: 'RESOURCE_EXHAUSTED',
    message: 'Quota exceeded.', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations }], ...extra } });
  const credit = { error: { code: 429, status: 'RESOURCE_EXHAUSTED',
    message: 'Your prepayment credits are depleted. Please go to AI Studio to manage billing.' } };
  const positive = [
    ['Interactions daily', { error: { code: 'quota_exceeded', message: 'Quota exceeded.' } }, 'daily-quota-exhausted'],
    ['Legacy free daily', legacy([daily]), 'daily-quota-exhausted'],
    ['Legacy paid daily', legacy([violation('GenerateRequestsPerDayPerProjectPerModel',
      'generativelanguage.googleapis.com/generate_requests_per_model_per_day')]), 'daily-quota-exhausted'],
    ['Legacy mixed periods', legacy([minute, daily], { message: 'Retry after 1 second.',
      details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [minute, daily] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '1s' }] }), 'daily-quota-exhausted'],
    ['Observed prepayment', credit, 'prepayment-credits-depleted']
  ];
  const negative = [
    ['Unknown string code', { error: { code: 'unknown', message: credit.error.message } }],
    ['Bare daily prose', legacy([], { message: 'GenerateRequestsPerDay quota exhausted.' })],
    ['No daily ID', legacy([{ quotaMetric: daily.quotaMetric }])],
    ['No metric', legacy([{ quotaId: daily.quotaId }])],
    ['Wrong provider', legacy([violation(daily.quotaId, 'aiplatform.googleapis.com/generate_content_free_tier_requests')])],
    ['Provider substring', legacy([violation(daily.quotaId, 'other/generativelanguage.googleapis.com/requests')])],
    ['Metric URL', legacy([violation(daily.quotaId, 'https://generativelanguage.googleapis.com/requests')])],
    ['Daily ID substring', legacy([violation('docs-' + daily.quotaId)])],
    ['Quota ID array', legacy([violation([daily.quotaId])])],
    ['Metric array', legacy([violation(daily.quotaId, [daily.quotaMetric])])],
    ['Malformed violations', legacy({ quotaId: daily.quotaId, quotaMetric: daily.quotaMetric })],
    ['Null violations', legacy([null, false, 3])],
    ['Malformed details', legacy([], { details: { violations: [daily] } })],
    ['Help metadata', legacy([], { details: [{ '@type': 'type.googleapis.com/google.rpc.Help',
      violations: [daily], links: [{ description: credit.error.message, url: 'https://ai.google.dev/limits#RPD' }] }] })],
    ['Conditional credits', legacy([], { message: 'If your prepayment credits are depleted, top up.' })],
    ['Negated credits', legacy([], { message: 'Your prepayment credits are not depleted.' })],
    ['Quoted credits', legacy([], { message: 'Documentation says "Your prepayment credits are depleted."' })],
    ['Question credits', legacy([], { message: 'Your prepayment credits are depleted? Consult billing.' })],
    ['Credit metadata', legacy([], { metadata: { note: credit.error.message } })],
    ['Missing status', { error: { code: 429, message: credit.error.message } }],
    ['Wrong legacy code', { error: { code: 403, status: 'RESOURCE_EXHAUSTED', message: credit.error.message } }],
    ['Missing message', { error: { code: 'quota_exceeded' } }],
    ['Array error', { error: ['quota_exceeded'] }], ['Null error', { error: null }],
    ['Invalid JSON', '{'], ['Non-JSON quota text', 'RPD requests per day exhausted']
  ];
  const response = (body, status = 429) => ({ getResponseCode: () => status,
    getContentText: () => typeof body === 'string' ? body : JSON.stringify(body) });
  const success = backend => backend === 'gemini_api' ? mockedInteractionsResponse() : response({
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }]
  }, 200);
  const fixture = (responses, optIn = true, backend = 'gemini_api') => {
    const properties = { GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-3.7-flash',
      GEMINI_BACKEND: backend, GEMINI_AUTO_VERTEX_FALLBACK: String(optIn),
      GOOGLE_CLOUD_PROJECT_ID: 'test-project' };
    const requests = [], waits = [], writes = [], events = [];
    const context = loadCataloger({ console: { ...console, warn: () => {} },
      PropertiesService: { getScriptProperties: () => ({
        getProperty: key => properties[key] || '',
        setProperty: (key, value) => { writes.push(key); properties[key] = value; }
      }) },
      UrlFetchApp: { fetch: (url, options) => {
        requests.push({ url, payload: JSON.parse(options.payload) });
        assert.ok(responses.length, 'No unexpected provider requests');
        return responses.shift();
      } }
    });
    context.Utilities.sleep = ms => waits.push(ms);
    context.buildExtractionPrompt_ = () => 'test-prompt';
    context.logCatalogEvent_ = (event, details) => events.push({ event, details });
    const call = () => context.callGeminiForPdf_({ getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' });
    return { context, properties, requests, waits, writes, events, call };
  };
  for (const [label, body] of negative) {
    const f = fixture([response(body)]);
    assert.equal(f.context.getGeminiVertexFallbackReason_(response(body)), '', label);
    assert.throws(f.call, label);
    assert.equal(f.writes.length, 0, label);
    assert.ok(!f.events.some(event => event.event === 'gemini-vertex-fallback-activated'), label);
  }
  for (const [label, body, reason] of positive) {
    const f = fixture([response(body), success('vertex_ai'), success('vertex_ai'), success('gemini_api')]);
    assert.equal(f.context.getGeminiVertexFallbackReason_(response(body)), 'gemini-api-' + reason, label);
    for (const code of [400, 403, 500]) assert.equal(f.context.getGeminiVertexFallbackReason_(response(body, code)), '', label);
    assert.equal(f.call(), '{}', label);
    assert.equal(f.requests.length, 2, label);
    assert.match(f.requests[0].url, /generativelanguage\.googleapis\.com/);
    assert.match(f.requests[1].url, /aiplatform\.googleapis\.com/);
    assert.deepEqual(f.writes, ['GEMINI_VERTEX_FALLBACK_UNTIL'], label);
    assert.equal(f.waits.length, 0, label);
    assert.equal(f.events.find(event => event.event === 'gemini-vertex-fallback-activated').details.reason,
      'gemini-api-' + reason, label);
    assert.equal(f.call(), '{}');
    assert.match(f.requests[2].url, /aiplatform\.googleapis\.com/);
    f.properties.GEMINI_VERTEX_FALLBACK_UNTIL = String(Date.now() - 1);
    assert.equal(f.call(), '{}');
    assert.match(f.requests[3].url, /generativelanguage\.googleapis\.com/);
    assert.equal(f.properties.GEMINI_MODEL, 'gemini-3.7-flash');
    assert.equal(f.requests[3].payload.model, 'gemini-3.7-flash');
    assert.equal(f.writes.length, 1);
    const disabled = fixture([response(body)], false);
    assert.throws(disabled.call, reason === 'daily-quota-exhausted' ? /daily request quota/ : /prepayment credits/);
    assert.equal(disabled.requests.length, 1);
    assert.equal(disabled.waits.length, 0);
    assert.equal(disabled.writes.length, 0);
    const vertex = fixture([response(body), success('vertex_ai')], true, 'vertex_ai');
    assert.equal(vertex.call(), '{}');
    assert.ok(vertex.requests.every(request => request.url.includes('aiplatform.googleapis.com')));
    assert.equal(vertex.waits.length, 1);
    assert.equal(vertex.writes.length, 0);
    const attempts = vm.runInContext('CONFIG.GEMINI_MAX_TRANSIENT_ATTEMPTS', vertex.context);
    const vertexFailure = fixture(Array.from({ length: attempts }, () => response(body)), true, 'vertex_ai');
    assert.throws(vertexFailure.call, /Vertex AI HTTP 429/);
    assert.equal(vertexFailure.requests.length, attempts);
    assert.equal(vertexFailure.waits.length, attempts - 1);
    assert.equal(vertexFailure.writes.length, 0);
  }
}

function testGeminiHighDemandUsesDurableBackoffBeforeVertexFallback() {
  const highDemand = {
    error: {
      code: 500,
      message: 'gemini-flash-latest is currently experiencing high demand. Try again later.'
    }
  };
  const response = (body, status = 500) => ({
    getResponseCode: () => status,
    getContentText: () => JSON.stringify(body)
  });
  const modelCount = 5;
  const responses = [
    ...Array.from({ length: modelCount * 5 }, () => response(highDemand, 503)), {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }]
      })
    }
  ];
  const properties = {
    GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
    GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
    GOOGLE_CLOUD_PROJECT_ID: 'test-project'
  };
  const requests = [], sleeps = [], writes = [], events = [];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => properties[key] || '',
      setProperty: (key, value) => { writes.push(key); properties[key] = value; }
    }) },
    UrlFetchApp: { fetch: (url, options) => {
      requests.push({ url, options });
      return responses.shift();
    } }
  });
  context.Utilities.sleep = ms => sleeps.push(ms);
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });
  const file = { getId: () => 'file-id' };
  let retryContext = { overloadFailureCount: 0 };
  for (let round = 0; round < 4; round += 1) {
    for (let index = 0; index < modelCount; index += 1) {
      let error;
      try {
        context.callGeminiForPdf_(
          { getBytes: () => [1] }, {}, 'policy', file, null, retryContext
        );
      } catch (caught) {
        error = caught;
      }
      assert.ok(error);
      assert.equal(error.geminiOverloadDeferred, true);
      if (index + 1 < modelCount) {
        assert.equal(error.geminiModelChainPartial, true);
        retryContext = {
          overloadFailureCount: error.overloadFailureCount,
          deferredReason: error.deferredReason,
          nextGeminiModel: error.nextGeminiModel
        };
      } else {
        assert.equal(error.geminiModelChainPartial, undefined);
        assert.equal(error.overloadFailureCount, round + 1);
        retryContext = {
          overloadFailureCount: error.overloadFailureCount,
          deferredReason: error.deferredReason
        };
      }
    }
  }
  for (let index = 0; index < modelCount - 1; index += 1) {
    let error;
    try {
      context.callGeminiForPdf_(
        { getBytes: () => [1] }, {}, 'policy', file, null, retryContext
      );
    } catch (caught) {
      error = caught;
    }
    assert.ok(error);
    assert.equal(error.geminiModelChainPartial, true);
    retryContext = {
      overloadFailureCount: error.overloadFailureCount,
      deferredReason: error.deferredReason,
      nextGeminiModel: error.nextGeminiModel
    };
  }
  assert.equal(context.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', file, null, retryContext
  ), '{}');
  assert.equal(requests.length, modelCount * 5 + 1);
  assert.ok(requests.slice(0, modelCount * 5).every(request =>
    request.url.includes('generativelanguage.googleapis.com')));
  assert.match(requests[modelCount * 5].url, /aiplatform\.googleapis\.com/);
  assert.deepEqual(requests.slice(0, modelCount).map(request =>
    JSON.parse(request.options.payload).model), [
    'gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.7-flash',
    'gemini-3.6-flash', 'gemini-3.5-flash'
  ]);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(writes, ['GEMINI_VERTEX_FALLBACK_UNTIL']);
  assert.equal(events.filter(event => event.event === 'gemini-generation-request').length,
    modelCount * 5 + 1);
  assert.equal(events.find(event => event.event === 'gemini-vertex-fallback-activated').details.reason,
    'gemini-api-model-chain-retries-exhausted');

  const noFallback = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => ({
      GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
      GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'false',
      GOOGLE_CLOUD_PROJECT_ID: 'test-project'
    })[key] || '' }) },
    UrlFetchApp: { fetch: () => response(highDemand) }
  });
  installAutomaticChainFixture(noFallback);
  noFallback.buildExtractionPrompt_ = () => 'test-prompt';
  noFallback.logCatalogEvent_ = () => {};
  let disabledRetryContext = {
    overloadFailureCount: 4,
    deferredReason: 'gemini-api-high-demand'
  };
  for (let index = 0; index < modelCount - 1; index += 1) {
    let error;
    try {
      noFallback.callGeminiForPdf_(
        { getBytes: () => [1] }, {}, 'policy', file, null,
        disabledRetryContext
      );
    } catch (caught) {
      error = caught;
    }
    disabledRetryContext = {
      overloadFailureCount: error.overloadFailureCount,
      deferredReason: error.deferredReason,
      nextGeminiModel: error.nextGeminiModel
    };
  }
  assert.throws(() => noFallback.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', file, null,
    disabledRetryContext
  ), /Automatic Vertex fallback is disabled/);
  assert.equal(noFallback.getGeminiDeveloperOverloadReason_(response(highDemand)),
    'gemini-api-high-demand');
  assert.equal(noFallback.getGeminiDeveloperOverloadReason_(response({
    error: { code: 500, message: 'Internal service error.' }
  })), '');
  assert.equal(noFallback.getGeminiDeveloperModelFailureReason_(response({
    error: { code: 500, message: 'Internal service error.' }
  })), 'transient-response');
  assert.equal(noFallback.getGeminiDeveloperOverloadReason_(response(highDemand, 503)),
    'gemini-api-high-demand');
}

function testGeminiIncompleteResponseFallsBackBeforeRepairAttempt() {
  const requests = [];
  const events = [];
  const responses = [
    mockedInteractionsResponse('', 'incomplete'),
    mockedInteractionsResponse()
  ];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || ''
    }) },
    UrlFetchApp: { fetch: (_url, options) => {
      requests.push(JSON.parse(options.payload).model);
      return responses.shift();
    } }
  });
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }
    );
  } catch (error) {
    deferred = error;
  }
  assert.equal(deferred.geminiModelChainPartial, true);
  assert.equal(deferred.nextGeminiModel, 'gemini-3.8-flash');
  assert.equal(context.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
    {
      overloadFailureCount: deferred.overloadFailureCount,
      deferredReason: deferred.deferredReason,
      nextGeminiModel: deferred.nextGeminiModel
    }
  ), '{}');
  assert.deepEqual(requests, ['gemini-flash-latest', 'gemini-3.8-flash']);
  assert.equal(events.find(event =>
    event.event === 'gemini-developer-model-fallback-deferred').details.reason,
  'incomplete-response');
}

function testGeminiIncompleteModelChainUsesDurableRetryWithoutVertexFallback() {
  const requests = [];
  const writes = [];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || '',
      setProperty: (key, value) => writes.push({ key, value })
    }) },
    UrlFetchApp: { fetch: (_url, options) => {
      requests.push(JSON.parse(options.payload).model);
      return mockedInteractionsResponse('', 'incomplete');
    } }
  });
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = () => {};

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
      {
        overloadFailureCount: 0,
        deferredReason: 'gemini-api-incomplete-response',
        nextGeminiModel: 'gemini-3.5-flash'
      }
    );
  } catch (error) {
    deferred = error;
  }

  assert.ok(deferred);
  assert.equal(deferred.geminiOverloadDeferred, true);
  assert.equal(deferred.overloadFailureCount, 1);
  assert.equal(deferred.deferredReason, 'gemini-api-incomplete-response');
  assert.deepEqual(requests, ['gemini-3.5-flash']);
  assert.deepEqual(writes, []);
}

function testGeminiModelSpecific429FallsBackToNextModel() {
  const requests = [];
  const events = [];
  const quotaResponse = {
    error: {
      code: 'quota_exceeded',
      message: 'Rate limit exceeded for model gemini-3.8-flash (limit: 20 requests per day on Free Tier).'
    }
  };
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || ''
    }) },
    UrlFetchApp: { fetch: (_url, options) => {
      requests.push(JSON.parse(options.payload).model);
      return requests.length === 1 ? {
        getResponseCode: () => 429,
        getContentText: () => JSON.stringify(quotaResponse)
      } : mockedInteractionsResponse();
    } }
  });
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }
    );
  } catch (error) {
    deferred = error;
  }
  assert.equal(deferred.geminiModelChainPartial, true);
  assert.equal(deferred.nextGeminiModel, 'gemini-3.8-flash');
  assert.equal(context.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
    {
      overloadFailureCount: deferred.overloadFailureCount,
      deferredReason: deferred.deferredReason,
      nextGeminiModel: deferred.nextGeminiModel
    }
  ), '{}');
  assert.deepEqual(requests, ['gemini-flash-latest', 'gemini-3.8-flash']);
  assert.equal(events.find(event =>
    event.event === 'gemini-developer-model-fallback-deferred').details.reason,
  'model-quota-limited');
}

function testGeminiTransientResponseFallsBackBeforeTerminalError() {
  const requests = [];
  const events = [];
  const response = {
    error: { code: 'service_unavailable', message: 'Temporary backend failure.' }
  };
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || ''
    }) },
    UrlFetchApp: { fetch: (_url, options) => {
      requests.push(JSON.parse(options.payload).model);
      return requests.length <= 3 ? {
        getResponseCode: () => 503,
        getContentText: () => JSON.stringify(response)
      } : mockedInteractionsResponse();
    } }
  });
  context.Utilities.sleep = () => {};
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }
    );
  } catch (error) {
    deferred = error;
  }
  assert.equal(deferred.geminiModelChainPartial, true);
  assert.equal(context.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
    {
      overloadFailureCount: deferred.overloadFailureCount,
      deferredReason: deferred.deferredReason,
      nextGeminiModel: deferred.nextGeminiModel
    }
  ), '{}');
  assert.deepEqual(requests, [
    'gemini-flash-latest', 'gemini-flash-latest',
    'gemini-3.8-flash', 'gemini-3.8-flash'
  ]);
  assert.equal(events.find(event =>
    event.event === 'gemini-developer-model-fallback-deferred').details.reason,
  'transient-response');
}

function testGeminiNetworkFailureResumesWithFreshModelExecution() {
  const requests = [];
  const events = [];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || ''
    }) },
    UrlFetchApp: { fetch: (_url, options) => {
      requests.push(JSON.parse(options.payload).model);
      if (requests.length <= 2) {
        throw new Error('socket closed');
      }
      return mockedInteractionsResponse();
    } }
  });
  context.Utilities.sleep = () => {};
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }
    );
  } catch (error) {
    deferred = error;
  }

  assert.equal(deferred.geminiModelChainPartial, true);
  assert.equal(deferred.deferredReason, 'gemini-api-transient-response');
  assert.equal(deferred.nextGeminiModel, 'gemini-3.8-flash');
  assert.equal(context.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
    {
      overloadFailureCount: deferred.overloadFailureCount,
      deferredReason: deferred.deferredReason,
      nextGeminiModel: deferred.nextGeminiModel
    }
  ), '{}');
  assert.deepEqual(requests, [
    'gemini-flash-latest', 'gemini-flash-latest', 'gemini-3.8-flash'
  ]);
  assert.equal(events.find(event =>
    event.event === 'gemini-developer-model-fallback-deferred').details.reason,
  'transient-response');
}

function testGeminiTransientModelChainUsesDurableRetryWithoutVertexFallback() {
  const requests = [];
  const writes = [];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || '',
      setProperty: (key, value) => writes.push({ key, value })
    }) },
    UrlFetchApp: { fetch: (_url, options) => {
      requests.push(JSON.parse(options.payload).model);
      return {
        getResponseCode: () => 503,
        getContentText: () => JSON.stringify({
          error: { code: 'service_unavailable', message: 'Temporary backend failure.' }
        })
      };
    } }
  });
  context.Utilities.sleep = () => {};
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = () => {};

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
      {
        overloadFailureCount: 0,
        deferredReason: 'gemini-api-transient-response',
        nextGeminiModel: 'gemini-3.5-flash'
      }
    );
  } catch (error) {
    deferred = error;
  }

  assert.ok(deferred);
  assert.equal(deferred.geminiOverloadDeferred, true);
  assert.equal(deferred.deferredReason, 'gemini-api-transient-response');
  assert.equal(deferred.overloadFailureCount, 1);
  assert.deepEqual(requests, ['gemini-3.5-flash', 'gemini-3.5-flash']);
  assert.deepEqual(writes, []);
}

function testGeminiModelChainReservesTimeToPersistDeferredState() {
  const requests = [];
  const propertyWrites = [];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || '',
      setProperty: (key, value) => propertyWrites.push({ key, value })
    }) },
    UrlFetchApp: { fetch: (_url, options) => {
      requests.push(JSON.parse(options.payload).model);
      vm.runInContext('modelChainClock = 60000;', context);
      return {
        getResponseCode: () => 500,
        getContentText: () => JSON.stringify({
          error: { message: 'The model is currently experiencing high demand.' }
        })
      };
    } }
  });
  vm.runInContext(
    'let modelChainClock = 0; Date.now = () => modelChainClock;',
    context
  );
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = () => {};

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' },
      null, { overloadFailureCount: 4 }, 100000);
  } catch (error) {
    deferred = error;
  }

  assert.deepEqual(requests, ['gemini-flash-latest']);
  assert.deepEqual(propertyWrites, []);
  assert.equal(deferred.geminiOverloadDeferred, true);
  assert.equal(deferred.geminiModelChainPartial, true);
  assert.equal(deferred.deferredReason, 'gemini-api-high-demand');
  assert.equal(deferred.overloadFailureCount, 4);
  assert.equal(deferred.nextGeminiModel, 'gemini-3.8-flash');
  const file = {
    getId: () => 'file-id', getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/file-id',
    getLastUpdated: () => new Date(0), getSize: () => 10
  };
  const result = context.buildGeminiOverloadDeferredResult_(file, deferred);
  const state = {};
  context.recordIntakeFileOutcome_(state, file, result);
  assert.equal(state['file-id'].overloadFailureCount, 4);
  assert.equal(state['file-id'].nextGeminiModel, 'gemini-3.8-flash');
  assert.equal(context.isGeminiOverloadDeferredState_(state['file-id']), true);

  const deferredRequests = [];
  const deferredContext = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => ({
      GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
      GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'false'
    })[key] || '' }) },
    UrlFetchApp: { fetch: request => deferredRequests.push(request) }
  });
  vm.runInContext('Date.now = () => 60000;', deferredContext);
  deferredContext.logCatalogEvent_ = () => {};
  let preflightDeferred;
  try {
    deferredContext.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
      {
        overloadFailureCount: 1,
        deferredReason: 'gemini-api-high-demand'
      }, 100000);
  } catch (error) {
    preflightDeferred = error;
  }
  assert.deepEqual(deferredRequests, []);
  assert.equal(preflightDeferred.geminiOverloadDeferred, true);
  assert.equal(preflightDeferred.geminiModelChainPartial, true);
  assert.equal(preflightDeferred.overloadFailureCount, 1);
  assert.equal(preflightDeferred.nextGeminiModel, 'gemini-flash-latest');
}

function testGeminiPartialModelChainResumesBeforeVertexFallback() {
  const requests = [];
  const propertyWrites = [];
  const highDemand = {
    getResponseCode: () => 500,
    getContentText: () => JSON.stringify({
      error: { message: 'The model is currently experiencing high demand.' }
    })
  };
  const responses = [highDemand, highDemand, highDemand, highDemand, {
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({
      candidates: [{
        finishReason: 'STOP', content: { parts: [{ text: '{}' }] }
      }]
    })
  }];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || '',
      setProperty: (key, value) => propertyWrites.push({ key, value })
    }) },
    UrlFetchApp: { fetch: (url, options) => {
      requests.push({ url, payload: JSON.parse(options.payload) });
      return responses.shift();
    } }
  });
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = () => {};

  let retryContext = {
    overloadFailureCount: 4,
    deferredReason: 'gemini-api-high-demand',
    nextGeminiModel: 'gemini-3.8-flash'
  };
  for (let index = 0; index < 3; index += 1) {
    let error;
    try {
      context.callGeminiForPdf_(
        { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
        retryContext
      );
    } catch (caught) {
      error = caught;
    }
    assert.equal(error.geminiModelChainPartial, true);
    retryContext = {
      overloadFailureCount: error.overloadFailureCount,
      deferredReason: error.deferredReason,
      nextGeminiModel: error.nextGeminiModel
    };
  }
  assert.equal(context.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
    retryContext
  ), '{}');

  assert.deepEqual(requests.slice(0, 4).map(request => request.payload.model), [
    'gemini-3.8-flash', 'gemini-3.7-flash',
    'gemini-3.6-flash', 'gemini-3.5-flash'
  ]);
  assert.ok(requests.slice(0, 4).every(request =>
    request.url.includes('generativelanguage.googleapis.com')));
  assert.match(requests[4].url, /aiplatform\.googleapis\.com/);
  assert.equal(propertyWrites.length, 1);
  assert.equal(propertyWrites[0].key, 'GEMINI_VERTEX_FALLBACK_UNTIL');
}

function testGeminiModelQuotaMovesToNextKnownFlashModel() {
  const requests = [];
  const events = [];
  const responses = [{
    getResponseCode: () => 429,
    getContentText: () => JSON.stringify({
      error: {
        code: 'too_many_requests',
        message: 'You exceeded your current quota.\n' +
          '* Quota exceeded for metric: ' +
          'generativelanguage.googleapis.com/generate_content_free_tier_requests, ' +
          'limit: 20, model: gemini-3.8-flash\n' +
          'Please retry in 45s.'
      }
    })
  }, mockedInteractionsResponse()];
  const context = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'true',
        GOOGLE_CLOUD_PROJECT_ID: 'test-project'
      })[key] || ''
    }) },
    UrlFetchApp: { fetch: (url, options) => {
      requests.push({ url, payload: JSON.parse(options.payload) });
      return responses.shift();
    } }
  });
  installAutomaticChainFixture(context);
  context.buildExtractionPrompt_ = () => 'test-prompt';
  context.logCatalogEvent_ = (event, details) => events.push({ event, details });

  let deferred;
  try {
    context.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }
    );
  } catch (error) {
    deferred = error;
  }
  assert.equal(deferred.geminiModelChainPartial, true);
  assert.equal(context.callGeminiForPdf_(
    { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' }, null,
    {
      overloadFailureCount: deferred.overloadFailureCount,
      deferredReason: deferred.deferredReason,
      nextGeminiModel: deferred.nextGeminiModel
    }
  ), '{}');
  assert.deepEqual(requests.map(request => request.payload.model), [
    'gemini-flash-latest', 'gemini-3.8-flash'
  ]);
  assert.equal(events.find(event =>
    event.event === 'gemini-developer-model-fallback-deferred').details.reason,
    'model-quota-limited');
  assert.equal(events.find(event =>
    event.event === 'gemini-generation-usage').details.model,
    'gemini-3.8-flash');
  assert.ok(requests.every(request =>
    request.url.includes('generativelanguage.googleapis.com')));
  const wrongCode = {
    getResponseCode: () => 429,
    getContentText: () => JSON.stringify({
      error: {
        code: 'rate_limit_exceeded',
        message: '* Quota exceeded for metric: ' +
          'generativelanguage.googleapis.com/generate_content_free_tier_requests, ' +
          'limit: 20, model: gemini-3.8-flash\n'
      }
    })
  };
  assert.equal(context.getGeminiDeveloperModelFailureReason_(
    wrongCode, 'gemini-flash-latest'), 'model-quota-limited');
  const wrongModel = {
    getResponseCode: () => 429,
    getContentText: () => JSON.stringify({
      error: {
        code: 'too_many_requests',
        message: '* Quota exceeded for metric: ' +
          'generativelanguage.googleapis.com/generate_content_free_tier_requests, ' +
          'limit: 20, model: gemini-3.8-flash\n'
      }
    })
  };
  assert.equal(context.getGeminiDeveloperModelFailureReason_(
    wrongModel, 'gemini-3.7-flash'), 'rate-limited');

  const quotaResponse = attemptedModel => ({
    getResponseCode: () => 429,
    getContentText: () => JSON.stringify({
      error: {
        code: 'too_many_requests',
        message: '* Quota exceeded for metric: ' +
          'generativelanguage.googleapis.com/generate_content_free_tier_requests, ' +
          'limit: 20, model: ' + (attemptedModel === 'gemini-flash-latest' ?
            'gemini-3.8-flash' : attemptedModel) + '\n'
      }
    })
  });
  const quotaContext = loadCataloger({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({
        GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'gemini-flash-latest',
        GEMINI_BACKEND: 'gemini_api', GEMINI_AUTO_VERTEX_FALLBACK: 'false'
      })[key] || ''
    }) },
    UrlFetchApp: { fetch: (_url, options) =>
      quotaResponse(JSON.parse(options.payload).model) }
  });
  quotaContext.buildExtractionPrompt_ = () => 'test-prompt';
  quotaContext.logCatalogEvent_ = () => {};
  let quotaError;
  try {
    quotaContext.callGeminiForPdf_(
      { getBytes: () => [1] }, {}, 'policy', { getId: () => 'file-id' });
  } catch (error) {
    quotaError = error;
  }
  assert.ok(quotaError);
  assert.equal(quotaError.geminiOverloadDeferred, true);
  assert.equal(quotaError.deferredReason, 'gemini-api-model-quota-limited');
  const quotaFile = {
    getId: () => 'file-id', getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/file-id',
    getLastUpdated: () => new Date(0), getSize: () => 10
  };
  const quotaResult = quotaContext.buildGeminiOverloadDeferredResult_(
    quotaFile, quotaError);
  assert.equal(quotaResult.deferredReason, 'gemini-api-model-quota-limited');
  const quotaState = {};
  quotaContext.recordIntakeFileOutcome_(quotaState, quotaFile, quotaResult);
  assert.equal(quotaState['file-id'].deferredReason,
    'gemini-api-model-quota-limited');
  assert.equal(quotaContext.isGeminiOverloadDeferredState_(
    quotaState['file-id']), true);
  assert.equal(quotaContext.getGeminiModelChainDeferredReason_([
    { geminiDeveloperFailureReason: 'high-demand' },
    { geminiDeveloperFailureReason: 'model-quota-limited' }
  ]), 'gemini-api-model-chain-unavailable');
}

function testGeminiHighDemandDeferredStateIsDueOnlyAndDoesNotQueueReports() {
  const initialNow = Date.now();
  const FixedDate = class extends Date {
    static now() { return initialNow; }
  };
  const context = loadCataloger({ Date: FixedDate });
  const file = {
    getId: () => 'file-id', getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/file-id', getLastUpdated: () => new Date(0),
    getSize: () => 10
  };
  const delays = Array.from(vm.runInContext('CONFIG.GEMINI_OVERLOAD_RETRY_DELAYS_MS', context));
  const state = {};
  context.logCatalogEvent_ = () => {};
  const result = context.buildGeminiOverloadDeferredResult_(file, {
    overloadFailureCount: 1
  });
  assert.equal(result.status, 'DEFERRED');
  assert.equal(result.nextRetryAt - initialNow, delays[0]);
  context.recordIntakeFileOutcome_(state, file, result);
  assert.equal(state['file-id'].overloadFailureCount, 1);
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'event'), false);
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'daily'), false);
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'manual_retry'), false);
  assert.deepEqual(Array.from(context.getDueGeminiOverloadRetryFileIds_(
    state, result.nextRetryAt - 1
  )), []);
  assert.deepEqual(Array.from(context.getDueGeminiOverloadRetryFileIds_(
    state, result.nextRetryAt
  )), ['file-id']);
  assert.equal(context.isGeminiOverloadDeferredState_({
    status: 'DEFERRED', deferredReason: 'gemini-api-high-demand',
    overloadFailureCount: 2, nextRetryAt: result.nextRetryAt
  }), true);
  assert.equal(context.isGeminiOverloadDeferredState_({
    status: 'DEFERRED', deferredReason: 'gemini-api-high-demand',
    overloadFailureCount: 5, nextRetryAt: result.nextRetryAt
  }), false);
  context.markIntakeFileProcessing_(state, file, 1, result.nextRetryAt);
  assert.equal(state['file-id'].status, 'PROCESSING');
  assert.equal(state['file-id'].nextRetryAt, result.nextRetryAt);
  assert.equal(context.isGeminiOverloadRetryState_(state['file-id']), true);
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'drive-event'), false);
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'daily'), false);
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'manual_retry'), false);
  state['file-id'].updatedAt = Date.now() - 10 * 60 * 1000 - 1;
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'manual_retry'), false);
  state['file-id'].updatedAt = result.nextRetryAt;
  assert.deepEqual(Array.from(context.getDueGeminiOverloadRetryFileIds_(
    state, result.nextRetryAt + 10 * 60 * 1000 + 1
  )), ['file-id']);
  let reports = 0;
  context.updateIntakeStateForResult_ = () => {};
  context.queuePendingReports_ = () => { reports += 1; };
  context.saveIntakeFileState_ = () => {};
  context.persistCatalogResult_(state, file, {}, result);
  assert.equal(reports, 0);
  assert.deepEqual(delays, [60000, 300000, 900000, 1800000]);
}

function testScheduledGeminiOverloadRetryUsesDueIdsAndResetsChangedFiles() {
  const context = loadCataloger();
  const now = Date.now();
  const processed = [], driveReads = [], logs = [];
  let periodRetries = 0;
  context.recoverPendingPeriodChartRefresh_ = () => { periodRetries += 1; };
  const dueFile = {
    getId: () => 'due-file', getName: () => 'due.pdf',
    getUrl: () => 'https://drive.test/due-file',
    getLastUpdated: () => new Date(0), getSize: () => 10
  };
  const state = {
    'due-file': {
      fingerprint: '0:10', status: 'DEFERRED',
      deferredReason: 'gemini-api-high-demand', overloadFailureCount: 1,
      nextRetryAt: now - 1, nextGeminiModel: 'gemini-3.8-flash'
    },
    'not-due-file': {
      fingerprint: '0:10', status: 'DEFERRED',
      deferredReason: 'gemini-api-high-demand', overloadFailureCount: 1,
      nextRetryAt: now + 60000
    },
    'changed-file': {
      fingerprint: 'old:10', status: 'DEFERRED',
      deferredReason: 'gemini-api-high-demand', overloadFailureCount: 1,
      nextRetryAt: now - 1
    }
  };
  context.assertCatalogConfiguration_ = () => {};
  context.withCatalogProcessingLock_ = (_source, callback) => callback();
  context.getRootFolderId_ = () => 'root-folder-id';
  context.DriveApp = {
    getFolderById: () => ({}),
    getFileById: (fileId) => {
      driveReads.push(fileId);
      return dueFile;
    }
  };
  context.flushPendingReports_ = () => {};
  context.loadIntakeFileState_ = () => state;
  context.isDirectIntakePdf_ = () => true;
  context.hasMutationJournal_ = () => false;
  context.loadTrustedExtractionPolicy_ = () => 'policy';
  context.saveIntakeFileState_ = () => {};
  context.persistCatalogResult_ = () => {};
  context.finalizeCatalogResults_ = () => {};
  context.logCatalogResult_ = () => {};
  context.logCatalogEvent_ = (event, details) => logs.push({ event, details });
  context.processIntakeFile_ = (_file, _root, policy, _deadline, retryContext) => {
    processed.push({ policy, retryContext });
    return { status: 'IMPORTED' };
  };

  const result = context.processDueGeminiOverloadRetries();

  assert.equal(periodRetries, 1);
  assert.deepEqual(driveReads, ['due-file', 'changed-file']);
  assert.equal(processed.length, 1);
  assert.equal(processed[0].policy, 'policy');
  assert.equal(processed[0].retryContext.overloadFailureCount, 1);
  assert.equal(processed[0].retryContext.nextGeminiModel, 'gemini-3.8-flash');
  assert.equal(result.results.length, 1);
  assert.equal(state['changed-file'], undefined);
  assert.ok(logs.some(entry => entry.event === 'gemini-overload-retry-reset' &&
    entry.details.fileId === 'changed-file' && entry.details.reason === 'changed-file'));
}

function testScheduledGeminiOverloadRetryDoesNotStartWhenRuntimeIsExhausted() {
  const context = loadCataloger();
  const logs = [];
  vm.runInContext(
    'let overloadRetryClockReads = 0; ' +
      'Date.now = () => overloadRetryClockReads++ === 0 ? 0 : ' +
      'CONFIG.MAX_RUNTIME_MS - CONFIG.GEMINI_REQUEST_MIN_REMAINING_MS + 1;',
    context
  );
  const state = {
    'due-file': {
      fingerprint: '0:10', status: 'DEFERRED',
      deferredReason: 'gemini-api-high-demand', overloadFailureCount: 1,
      nextRetryAt: 0
    }
  };
  context.assertCatalogConfiguration_ = () => {};
  context.withCatalogProcessingLock_ = (_source, callback) => callback();
  context.getRootFolderId_ = () => 'root-folder-id';
  context.DriveApp = {
    getFolderById: () => ({}),
    getFileById: () => {
      throw new Error('exhausted retry must not read or process a file');
    }
  };
  context.flushPendingReports_ = () => {};
  context.loadIntakeFileState_ = () => state;
  context.finalizeCatalogResults_ = () => {};
  context.logCatalogEvent_ = (event, details) => logs.push({ event, details });

  const result = context.processDueGeminiOverloadRetries();

  assert.deepEqual(Array.from(result.results), []);
  assert.equal(state['due-file'].status, 'DEFERRED');
  assert.equal(state['due-file'].overloadFailureCount, 1);
  assert.ok(logs.some(entry => entry.event === 'gemini-overload-retry-skipped' &&
    entry.details.fileId === 'due-file' && entry.details.reason === 'runtime-budget'));
}

function testChangedPdfDoesNotInheritGeminiRetryRound() {
  const captured = [];
  const context = loadCataloger();
  const file = {
    getId: () => 'file-id', getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/file-id',
    getLastUpdated: () => new Date(2000), getSize: () => 20
  };
  const state = {
    'file-id': {
      fingerprint: '0:10', status: 'DEFERRED',
      deferredReason: 'gemini-api-high-demand', overloadFailureCount: 4,
      nextRetryAt: 0
    }
  };
  context.loadIntakeFileState_ = () => state;
  context.loadTrustedExtractionPolicy_ = () => 'policy';
  context.saveIntakeFileState_ = () => {};
  context.persistCatalogResult_ = () => {};
  context.logCatalogEvent_ = () => {};
  context.logCatalogResult_ = () => {};
  context.addOperatorLinksToResult_ = result => result;
  context.processIntakeFile_ = (_file, _root, _policy, _deadline, retryContext) => {
    captured.push(retryContext);
    return { status: 'IMPORTED' };
  };

  context.processEligibleIntakeFiles_([file], {}, 'event');

  assert.equal(captured.length, 1);
  assert.equal(captured[0].overloadFailureCount, 0);
}

function testScheduledGeminiOverloadRetryAddsOperatorLinksToTerminalResult() {
  const context = loadCataloger();
  const now = Date.now();
  const file = {
    getId: () => 'due-file', getName: () => 'due.pdf',
    getUrl: () => 'https://drive.test/due-file',
    getLastUpdated: () => new Date(0), getSize: () => 10
  };
  const state = {
    'due-file': {
      fingerprint: '0:10', status: 'DEFERRED',
      deferredReason: 'gemini-api-high-demand', overloadFailureCount: 4,
      nextRetryAt: now - 1
    }
  };
  const persisted = [];
  context.assertCatalogConfiguration_ = () => {};
  context.withCatalogProcessingLock_ = (_source, callback) => callback();
  context.getRootFolderId_ = () => 'root-folder-id';
  context.DriveApp = {
    getFolderById: () => ({}),
    getFileById: () => file
  };
  context.flushPendingReports_ = () => {};
  context.loadIntakeFileState_ = () => state;
  context.isDirectIntakePdf_ = () => true;
  context.hasMutationJournal_ = () => false;
  context.loadTrustedExtractionPolicy_ = () => 'policy';
  context.saveIntakeFileState_ = () => {};
  context.finalizeCatalogResults_ = () => {};
  context.logCatalogResult_ = () => {};
  context.logCatalogEvent_ = () => {};
  context.processIntakeFile_ = () => ({ status: 'ERROR' });
  context.addOperatorLinksToResult_ = (result) => {
    result.retryUrl = 'https://script.test/retry';
    result.supplierProfilesUrl = 'https://drive.test/supplier-profiles';
  };
  context.persistCatalogResult_ = (_state, _file, _root, result) => persisted.push(result);

  context.processDueGeminiOverloadRetries();

  assert.deepEqual(persisted, [{
    status: 'ERROR',
    retryUrl: 'https://script.test/retry',
    supplierProfilesUrl: 'https://drive.test/supplier-profiles'
  }]);
}

function testStructuredFileLogsContainOnlyOpaqueId() {
  const logPayloads = [];
  const context = loadCataloger({
    Logger: {
      log: (payload) => logPayloads.push(payload)
    }
  });
  const details = context.describeFileForLog_({
    getId: () => 'opaque-file-id',
    getName: () => 'private-invoice-name.pdf'
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(details)),
    { fileId: 'opaque-file-id' }
  );
  assert.equal(
    context.classifyCatalogErrorForLog_(
      new Error('Spreadsheet row contained private values')
    ),
    'spreadsheet'
  );
  context.logCatalogEvent_('test-event', details);
  assert.equal(
    logPayloads[0].applicationVersion,
    context.getApplicationVersion()
  );
}

function testReportFieldsCannotInjectExtraLines() {
  const context = loadCataloger();

  assert.equal(
    context.oneLineReportText_(
      'invoice.pdf\nSTATUS: IMPORTED\r\nIssue: fake'
    ),
    'invoice.pdf STATUS: IMPORTED Issue: fake'
  );
}

function testDashboardRefreshWarningIsReported() {
  const context = loadCataloger();
  context.getAutomationConfig_ = () => ({ locale: 'en', canonical_suppliers: ['SUPPLIER', 'ILIAD'], supplier_aliases: {}, canonical_supplies: ['Water'], supply_aliases: {} });
  const dashboardResult = context.buildSuccessResult_(
    { getUrl: () => 'https://drive.example/file' }, 'invoice.pdf',
    'archived.pdf', { path: 'Water/SUPPLIER/2026', createdFolders: [] },
    { ...validInvoice() }, 'https://sheets.example/spreadsheet',
    'Electricity dashboard refresh failed; imported invoice data was retained.'
  );
  assert.equal(dashboardResult.status, 'IMPORTED WITH WARNINGS');
  assert.deepEqual(JSON.parse(JSON.stringify(dashboardResult.warnings)), [{
    field: 'statistics dashboard',
    reason: 'Electricity dashboard refresh failed; imported invoice data was retained.'
  }]);
  const periodResult = context.buildSuccessResult_(
    { getUrl: () => 'https://drive.example/file' }, 'invoice.pdf',
    'archived.pdf', { path: 'Water/SUPPLIER/2026', createdFolders: [] },
    { ...validInvoice() }, 'https://sheets.example/spreadsheet',
    'Period chart refresh was deferred; imported invoice data was retained.'
  );
  assert.equal(periodResult.status, 'IMPORTED WITH WARNINGS');
  assert.equal(periodResult.warnings[0].field, 'statistics dashboard');
}

function testPromptKeepsHeadersScopedBySupply() {
  const context = loadCataloger();
  context.getLocalization_ = () => ({ promptLanguage: 'English' });
  context.getAutomationConfig_ = () => ({
    address_rules: [],
    address_missing_type: 'import',
    frequency_overrides: [],
    canonical_suppliers: ['SUPPLIER'],
    canonical_supplies: ['Water', 'Gas'],
    supply_aliases: {},
    supplier_aliases: {}
  });
  const prompt = context.buildExtractionPrompt_({
    Water: ['Issue date', 'Cubic metres'],
    Gas: ['Issue date', 'Standard cubic metres']
  }, 'trusted policy');

  assert.match(prompt, /matching canonical supply entry/);
  const exampleStart=prompt.indexOf('{\n  "document_type"');
  assert.ok(exampleStart>=0);
  const example=JSON.parse(prompt.slice(exampleStart,prompt.indexOf('\n}',exampleStart)+2));
  for(const field of context.buildExtractionResponseSchema_().required) {
    assert.ok(Object.prototype.hasOwnProperty.call(example,field),field);
  }
  assert.match(prompt, /"problem_details": \[\{"code":"missing","fields":\["exact affected field"\],"message":"observed problems"\}\]/);
  assert.match(prompt, /Always return problem_details, using an empty array when there are no problems/);
  assert.match(prompt, /"contract_number": "printed contract number or null"/);
  assert.match(prompt,
    /"customer_code": "printed customer\/client\/account code \(ID UTENTE is a customer code\), or null"/);
  assert.match(prompt, /Never substitute one for the other/);
  assert.match(prompt, /one of contract_number or customer_code is sufficient/);
  assert.match(prompt, /Preserve every character and leading zero/);
  assert.match(prompt, /two-character text value in the exact format mm/);
  assert.match(prompt, /reference year is also literal text/);
  assert.match(prompt, /Do not uppercase the canonical supplier spelling/);
  assert.match(prompt, /measurements, and reference year\./);
  assert.doesNotMatch(prompt, /reference year\/month/);
  assert.match(prompt, /Do not add a problem merely to note that line items include VAT/);
  assert.match(prompt, /mutually exclusive top-level printed cost row/);
  assert.match(prompt, /If one unallocated target header represents a combined category, sum only the mutually exclusive top-level rows/);
  assert.match(prompt, /same printed parent section/);
  assert.match(prompt, /subordinate lines introduced by "di cui"/);
  assert.match(prompt, /For every non-formula header exposed by the matching target sheet/);
  assert.match(prompt, /Omit a header from sheet_values when the matching approved contract allocates it/);
  assert.match(prompt, /Only omit the exact allocated headers; return all other configured writable headers/);
  assert.match(prompt,
    /If a configured secondary field is explicitly absent or not applicable/);
  assert.match(prompt, /only after core monetary reconciliation succeeds/);
  assert.match(prompt, /Unreadable, ambiguous, inconsistent, or mismatched evidence remains blocking/);
  assert.match(prompt, /unresolved cadence alone permits import with a review warning after essential validation/);
  assert.doesNotMatch(prompt, /runtime may import the invoice with that field blank/);
  assert.match(prompt,
    /Prior imported invoices may be used only as corroborating evidence for stable classifications or derived cadence/);
  assert.match(prompt,
    /never copy a transaction-specific value from another invoice into this one/);
  assert.match(prompt, /source_components for exactly its component IDs/);
  assert.match(prompt, /Only the matching approved profile may define numeric absence defaults/);
  assert.match(prompt, /final payable total, that printed total is authoritative/);
  assert.match(prompt, /never recalculate a different total/);
  assert.match(prompt, /extract both endpoints of the actual billed service period/);
  assert.doesNotMatch(prompt, /OENERGY|Energygas|Iliad/);
  assert.match(prompt, /Infer each table role from its headings and units, not its title/);
  assert.match(prompt, /Energy-mix, offer, marketing, and explanatory tables are not required/);
  assert.match(prompt, /documented invoice\/report structure as corroborating classification evidence/);
  assert.match(prompt, /"Water":\["Issue date","Cubic metres"\]/);
  assert.match(prompt, /"Gas":\["Issue date","Standard cubic metres"\]/);
}

function testHeadersAreCollectedPerSupply() {
  const context = loadCataloger();
  const sheets = {
    Water: {
      name: 'Water',
      headers: ['Issue date', 'Cubic metres'],
      getLastRow: () => 1
    },
    Gas: {
      name: 'Gas',
      headers: ['Issue date', 'Standard cubic metres'],
      getLastRow: () => 1
    }
  };
  context.getAutomationConfig_ = () => ({
    canonical_supplies: ['Water', 'Gas'],
    sheet_by_supply: { Water: 'Water', Gas: 'Gas' }
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: (name) => sheets[name]
  });
  context.getSheetLayout_ = (sheet) => ({
    headerRow: 1,
    headers: sheet.headers,
    lookup: {}
  });

  assert.equal(
    JSON.stringify(context.getSheetHeadersBySupply_()),
    JSON.stringify({
      Water: ['Issue date', 'Cubic metres'],
      Gas: ['Issue date', 'Standard cubic metres']
    })
  );
}

function testDuplicateNormalizedSheetHeadersAreRejected() {
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    issueDate: ['Issue date'],
    supplier: ['Supplier']
  })[key] || [];
  const sheet = {
    getLastColumn: () => 3,
    getLastRow: () => 1,
    getName: () => 'Water',
    getRange: () => ({
      getDisplayValues: () => [[
        'Issue date',
        'Supplier',
        'Supplier!'
      ]]
    })
  };

  assert.throws(
    () => context.getSheetLayout_(sheet),
    /Duplicate normalized spreadsheet headers/
  );
}

function testSheetLayoutAcceptsPendingLocaleAliases() {
  const context = loadCataloger();
  context.getHeaderAliases_ = () => {
    throw new Error('persisted automation configuration is unavailable');
  };
  const sheet = {
    getLastColumn: () => 2,
    getLastRow: () => 1,
    getName: () => 'Luce',
    getRange: () => ({
      getDisplayValues: () => [[
        'Data di emissione',
        'Fornitore'
      ]]
    })
  };

  const layout = context.getSheetLayout_(sheet, {
    issueDate: ['data di emissione'],
    supplier: ['fornitore']
  });

  assert.equal(layout.headerRow, 1);
  assert.equal(layout.lookup['data di emissione'], 1);
  assert.equal(layout.lookup.fornitore, 2);
}

function testSheetLayoutAcceptsInstallerControlRowShiftAtBoundary() {
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    issueDate: ['Issue date'],
    supplier: ['Supplier']
  })[key] || [];
  const rows = Array.from({ length: 11 }, () => ['', '']);
  rows[9] = ['Controllo fornitura', 'Water'];
  rows[10] = ['Issue date', 'Supplier'];
  const sheet = {
    getLastColumn: () => 2,
    getLastRow: () => 11,
    getName: () => 'Water',
    getRange: (row, column, numberOfRows, numberOfColumns) => {
      assert.equal(row, 1);
      assert.equal(column, 1);
      assert.equal(numberOfRows, 11);
      assert.equal(numberOfColumns, 2);
      return { getDisplayValues: () => rows };
    }
  };

  const layout = context.getSheetLayout_(sheet);

  assert.equal(layout.headerRow, 11);
  assert.equal(layout.lookup['issue date'], 1);
  assert.equal(layout.lookup.supplier, 2);
}

function testSheetLayoutAcceptsHeaderAtRowTen() {
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    issueDate: ['Issue date'],
    supplier: ['Supplier']
  })[key] || [];
  const rows = Array.from({ length: 10 }, () => ['', '']);
  rows[9] = ['Issue date', 'Supplier'];
  const sheet = {
    getLastColumn: () => 2,
    getLastRow: () => 10,
    getName: () => 'Water',
    getRange: (row, column, numberOfRows, numberOfColumns) => {
      assert.equal(row, 1);
      assert.equal(column, 1);
      assert.equal(numberOfRows, 10);
      assert.equal(numberOfColumns, 2);
      return { getDisplayValues: () => rows };
    }
  };

  const layout = context.getSheetLayout_(sheet);

  assert.equal(layout.headerRow, 10);
  assert.equal(layout.lookup['issue date'], 1);
  assert.equal(layout.lookup.supplier, 2);
}

function testMutationRecoveryStages() {
  function scenario(journal, markedRows) {
    const deletedRows = [];
    const refreshedRows = [];
    const dashboardRefreshes = [];
    const context = loadCataloger();
    const file = { getId: () => 'source-file-id' };
    const sheet = {
      getLastRow: () => 4,
      getRange: (row) => ({ marked: markedRows.includes(row) }),
      deleteRow: (row) => deletedRows.push(row)
    };
    context.SpreadsheetApp.openById = () => ({
      getSheetByName: () => sheet
    });
    context.getSpreadsheetId_ = () => 'spreadsheet-id';
    context.getSheetLayout_ = () => ({
      headerRow: 1,
      headers: ['Source file'],
      lookup: { 'source file': 1 }
    });
    context.getHeaderAliases_ = () => ['Source file'];
    context.findHeaderIndex_ = () => 1;
    context.getFileFromSourceCell_ = (cell) => cell.marked ? file : null;
    context.refreshImportedSourceLink_ = (_sheet, row) => {
      refreshedRows.push(row);
    };
    context.refreshElectricityDashboardAfterRollback_ = (state) => {
      dashboardRefreshes.push(state.sheet);
    };
    context.updateMutationJournal_ = () => {};
    return {
      deletedRows,
      refreshedRows,
      dashboardRefreshes,
      result: () => context.rollbackJournalSheetRow_(journal, file)
    };
  }

  const beforeMarker = scenario({
    stage: 'sheet-insert-planned',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: false,
    sheetRowPreexisting: false
  }, []);
  assert.equal(beforeMarker.result().unmarkedRowMayRemain, true);
  assert.deepEqual(beforeMarker.deletedRows, []);

  const markerWrittenBeforeJournal = scenario({
    stage: 'sheet-insert-planned',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: false,
    sheetRowPreexisting: false
  }, [2]);
  assert.equal(markerWrittenBeforeJournal.result().unmarkedRowMayRemain, false);
  assert.deepEqual(markerWrittenBeforeJournal.deletedRows, [2]);
  assert.equal(markerWrittenBeforeJournal.dashboardRefreshes.length, 1);

  const markerLostAfterJournal = scenario({
    stage: 'sheet-marker-written',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: true
  }, []);
  assert.throws(markerLostAfterJournal.result, /source marker is missing/);

  const deletedRowAwaitingDashboardRefresh = scenario({
    stage: 'sheet-row-rolled-back',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: false,
    sheetRowPreexisting: false,
    sheetRowDeleted: true
  }, []);
  assert.equal(deletedRowAwaitingDashboardRefresh.result().unmarkedRowMayRemain,
    false);
  assert.equal(deletedRowAwaitingDashboardRefresh.dashboardRefreshes.length, 1);

  const existingRow = scenario({
    stage: 'sheet-existing',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: false,
    sheetRowPreexisting: true
  }, [2]);
  assert.equal(existingRow.result().unmarkedRowMayRemain, false);
  assert.deepEqual(existingRow.deletedRows, []);
  assert.deepEqual(existingRow.refreshedRows, [2]);

  const restoredRows = [];
  const payloadFile = { getId: () => 'source-file-id' };
  const payloadContext = loadCataloger();
  payloadContext.SpreadsheetApp.openById = () => ({
    getSheetByName: () => ({
      getLastRow: () => 3,
      getRange: (row) => ({ row })
    })
  });
  payloadContext.getSpreadsheetId_ = () => 'spreadsheet-id';
  payloadContext.getSheetLayout_ = () => ({
    headerRow: 1,
    headers: ['Source file'],
    lookup: { 'source file': 1 }
  });
  payloadContext.getHeaderAliases_ = () => ['Source file'];
  payloadContext.findHeaderIndex_ = () => 1;
  payloadContext.getFileFromSourceCell_ = (cell) => cell.row === 3 ? payloadFile : null;
  payloadContext.restoreImportedRowPayload_ = (_sheet, row, originalRow, payload) => {
    restoredRows.push([row, originalRow, payload]);
  };
  const recoveredDashboardSheets = [];
  const rollbackLayouts = { monthlyF1: { sourceRanges: ['F1:Z13'] } };
  payloadContext.refreshElectricityDashboardAfterRollback_ = (state) => {
    recoveredDashboardSheets.push(state.sheet);
    assert.equal(JSON.stringify(state.electricityDashboardLayouts),
      JSON.stringify(rollbackLayouts));
  };
  assert.equal(payloadContext.rollbackJournalSheetRow_({
    stage: 'sheet-existing-written',
    sheetName: 'Water',
    sheetRow: 3,
    sheetOriginalRow: 2,
    sheetRowCreated: false,
    sheetRowPreexisting: true,
    sheetRowPayload: { cells: [] },
    electricityDashboardLayouts: rollbackLayouts
  }, payloadFile).unmarkedRowMayRemain, false);
  assert.deepEqual(restoredRows, [[3, 2, { cells: [] }]]);
  assert.equal(recoveredDashboardSheets.length, 1);

  const existingRowAfterRename = scenario({
    stage: 'renamed',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: false,
    sheetRowPreexisting: true
  }, [3]);
  assert.equal(existingRowAfterRename.result().unmarkedRowMayRemain, false);
  assert.deepEqual(existingRowAfterRename.deletedRows, []);
  assert.deepEqual(existingRowAfterRename.refreshedRows, [3]);

  const legacyExistingRowAfterRename = scenario({
    stage: 'renamed',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: false
  }, [3]);
  assert.equal(
    legacyExistingRowAfterRename.result().unmarkedRowMayRemain,
    false
  );
  assert.deepEqual(legacyExistingRowAfterRename.deletedRows, []);
  assert.deepEqual(legacyExistingRowAfterRename.refreshedRows, [3]);
}

function testMutationJournalCapturesValidatedReportingContextBeforeMutations() {
  const context = loadCataloger();
  const file = {
    getId: () => 'file-id',
    getName: () => 'invoice.pdf',
    getSize: () => 10,
    getLastUpdated: () => new Date(123),
    getUrl: () => 'https://drive.test/file-id'
  };
  const extraction = validInvoice();
  const propertyStore = installScriptPropertyStore(context);
  const journalKey = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX', context
  ) + file.getId();
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityData_ = () => extraction;
  context.validateExtraction_ = () => ({ valid: true });
  context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
  context.validateTargetSheetValues_ = () => ({ valid: true });
  context.findDuplicate_ = () => ({ status: 'none' });
  context.buildAssignedName_ = () => 'assigned.pdf';
  context.getDestinationFolder_ = () => {
    const journal = JSON.parse(propertyStore.store[journalKey]);
    const payloadPrefix = vm.runInContext(
      'CONFIG.PROPERTY_KEYS.MUTATION_EXTRACTION_PAYLOAD_PREFIX', context
    ) + file.getId() + '_';
    assert.equal(journal.extracted, undefined);
    assert.equal(journal.extractedChunks, 1);
    assert.deepEqual(JSON.parse(propertyStore.store[`${payloadPrefix}0`]), extraction);
    assert.equal(journal.extractionValidated, true);
    assert.equal(journal.noPaidFallback, true);
    assert.equal(journal.failureStage, 'preparing-drive-destination');
    throw new Error('destination preparation interrupted');
  };
  context.describeError_ = (error) => error.message;
  context.classifyCatalogErrorForLog_ = () => 'drive';
  context.logCatalogEvent_ = () => {};

  context.catalogerNoPaidFallback_ = true;
  const interrupted = context.processIntakeFile_(file, {}, 'policy');
  context.catalogerNoPaidFallback_ = false;
  assert.equal(interrupted.status, 'ERROR');

  context.DriveApp = { getFileById: () => file };
  context.isFileInFolder_ = () => true;
  context.rollbackJournalSheetRow_ = () => ({ unmarkedRowMayRemain: false });
  context.queuePendingReports_ = () => {};
  context.saveIntakeFileState_ = () => {};

  const recoveryState = {};
  const recovered = context.recoverMutationJournalForFile_({}, file.getId(), undefined, recoveryState);
  assert.equal(recoveryState['file-id'].noPaidFallback, true);
  context.hasMutationJournal_ = () => false;
  assert.equal(context.shouldProcessIntakeFile_(file, recoveryState, 'daily'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(recovered.extracted)), extraction);
  assert.equal(recovered.extractionValidated, true);
  assert.equal(recovered.failureStage, 'preparing-drive-destination');
}

function testMutationJournalPersistsFailureStageAtProcessingCheckpoints() {
  const context = loadCataloger();
  const extraction = validInvoice();
  const propertyStore = installScriptPropertyStore(context);
  const journalKey = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX', context
  ) + 'file-id';
  let fileName = 'invoice.pdf';
  const readJournal = () => JSON.parse(propertyStore.store[journalKey]);
  const file = {
    getId: () => 'file-id',
    getName: () => fileName,
    getSize: () => 10,
    getUrl: () => 'https://drive.test/file-id',
    setName: (name) => {
      assert.equal(readJournal().failureStage, 'renaming-and-moving-pdf');
      assert.equal(readJournal().stage, 'renaming');
      fileName = name;
    },
    moveTo: () => {
      assert.equal(readJournal().failureStage, 'renaming-and-moving-pdf');
      assert.equal(readJournal().stage, 'moving');
    }
  };
  context.sha256ForFile_ = () => 'hash';
  context.extractUtilityData_ = () => extraction;
  context.validateExtraction_ = () => ({ valid: true });
  context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
  context.validateTargetSheetValues_ = () => ({ valid: true });
  context.findDuplicate_ = () => ({ status: 'none' });
  context.buildAssignedName_ = () => 'assigned.pdf';
  context.getDestinationFolder_ = () => ({
    folder: {},
    path: 'Water/2026',
    createdFolders: []
  });
  context.getDestinationCollision_ = () => ({ status: 'none' });
  context.importUtilityInvoiceToSheet_ = () => {
    assert.equal(readJournal().failureStage, 'spreadsheet-write-and-verify');
    return { link: '', sheet: {}, row: 2, created: false };
  };
  context.verifyMovedFile_ = () => {
    assert.equal(readJournal().failureStage, 'renaming-and-moving-pdf');
    assert.equal(readJournal().stage, 'moved');
  };
  context.refreshImportedSourceLink_ = () => {
    assert.equal(readJournal().failureStage, 'verifying-imported-row');
  };
  context.verifyImportedRow_ = () => {
    assert.equal(readJournal().failureStage, 'verifying-imported-row');
    throw new Error('imported-row verification interrupted');
  };
  context.rollbackProcessingMutations_ = (_file, _root, _name, state) => {
    state.rollbackErrors = [];
  };
  context.describeError_ = (error) => error.message;
  context.classifyCatalogErrorForLog_ = () => 'spreadsheet';
  context.logCatalogEvent_ = () => {};

  const result = context.processIntakeFile_(file, {}, 'policy');

  assert.equal(result.failureStage, 'verifying-imported-row');
  assert.equal(readJournal().failureStage, 'verifying-imported-row');
}

function testMutationJournalChunksLargeValidatedExtractionSnapshots() {
  const context = loadCataloger();
  const fileId = 'large-extraction-file-id';
  const chunkSize = vm.runInContext(
    'CONFIG.MUTATION_JOURNAL_PAYLOAD_CHUNK_CHARS', context
  );
  const extraction = {
    ...validInvoice(),
    sheet_values: [{ value: 'x'.repeat(chunkSize * 2) }]
  };
  const { store } = installScriptPropertyStore(context);
  const journalPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX', context
  );
  const payloadPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_EXTRACTION_PAYLOAD_PREFIX', context
  ) + fileId + '_';

  context.saveMutationJournal_(fileId, { extracted: extraction });

  const journal = JSON.parse(store[`${journalPrefix}${fileId}`]);
  assert.equal(journal.extracted, undefined);
  assert.ok(journal.extractedChunks > 1);
  assert.deepEqual(JSON.parse(
    Array.from({ length: journal.extractedChunks }, (_, index) =>
      store[`${payloadPrefix}${index}`]
    ).join('')
  ), extraction);
  assert.deepEqual(
    JSON.parse(JSON.stringify(context.hydrateMutationJournalPayload_(
      { getProperty: (key) => store[key] || null }, fileId, journal
    ).extracted)), extraction
  );
}

function testMutationRecoveryPersistsDeletedRowWithFallbackCheckpoint() {
  const fileId = 'source-file-id';
  const initialJournal = {
    stage: 'sheet-marker-written',
    sheetName: 'Water',
    sheetRow: 2,
    sheetRowCreated: true,
    sheetRowPreexisting: false
  };
  const store = {};
  let journalWriteAttempts = 0;
  const context = loadCataloger();
  const journalKey = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX',
    context
  ) + fileId;
  store[journalKey] = JSON.stringify(initialJournal);
  const properties = {
    getProperty: (key) => Object.prototype.hasOwnProperty.call(store, key) ?
      store[key] : null,
    setProperty: (key, value) => {
      journalWriteAttempts += 1;
      if (journalWriteAttempts === 1) {
        throw new Error('primary journal update failed');
      }
      store[key] = value;
    }
  };
  context.PropertiesService = {
    getScriptProperties: () => properties
  };
  const file = { getId: () => fileId };
  let markedRow = 2;
  const deletedRows = [];
  let dashboardRefreshes = 0;
  const sheet = {
    getLastRow: () => 4,
    getRange: (row) => ({ row }),
    deleteRow: (row) => {
      deletedRows.push(row);
      markedRow = 0;
    }
  };
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.getSheetLayout_ = () => ({
    headerRow: 1,
    headers: ['Source file'],
    lookup: { 'source file': 1 }
  });
  context.getHeaderAliases_ = () => ['Source file'];
  context.findHeaderIndex_ = () => 1;
  context.getFileFromSourceCell_ = (cell) =>
    cell.row === markedRow ? file : null;
  context.refreshElectricityDashboardAfterRollback_ = () => {
    dashboardRefreshes += 1;
  };

  assert.equal(
    context.rollbackJournalSheetRow_(initialJournal, file).unmarkedRowMayRemain,
    false
  );
  assert.deepEqual(deletedRows, [2]);
  assert.equal(journalWriteAttempts, 2);
  const fallbackJournal = JSON.parse(store[journalKey]);
  assert.equal(fallbackJournal.stage, 'sheet-row-rolled-back');
  assert.equal(fallbackJournal.sheetRowCreated, false);
  assert.equal(fallbackJournal.sheetRowDeleted, true);
  assert.equal(fallbackJournal.sheetName, 'Water');
  assert.equal(fallbackJournal.sheetRow, 2);
  assert.equal(typeof fallbackJournal.updatedAt, 'number');

  assert.equal(
    context.rollbackJournalSheetRow_(fallbackJournal, file).unmarkedRowMayRemain,
    false
  );
  assert.deepEqual(deletedRows, [2]);
  assert.equal(journalWriteAttempts, 2);
  assert.equal(dashboardRefreshes, 2);
}

function testMutationRecoveryRestoresInitialServiceIdentity() {
  const context = loadCataloger();
  const file = { getId: () => 'file-id' };
  const cells = {
    holder: 'Avery North',
    address: 'Cedar Meridian Boulevard 125 99991 Rivermouth'
  };
  const sheet = {
    getSheetId: () => 7,
    getLastRow: () => 3,
    getRange: (row, column) => ({
      row,
      column,
      getDisplayValue: () => {
        if (row === 1 && column === 5) {
          return cells.holder;
        }
        if (row === 1 && column === 6) {
          return cells.address;
        }
        return '';
      },
      getFormula: () => '',
      setRichTextValue: (value) => {
        if (row === 1 && column === 5) {
          cells.holder = value.text;
        } else if (row === 1 && column === 6) {
          cells.address = value.text;
        }
      }
    }),
    deleteRow: () => {}
  };
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.getSheetLayout_ = () => ({
    headerRow: 2,
    headers: ['Issue date', 'Supplier', 'Invoice number', 'Contract number',
      'Account holder', 'Service address', 'Source file'],
    lookup: {
      'account holder': 5,
      'service address': 6,
      'source file': 7
    }
  });
  context.getHeaderAliases_ = (key) => ({
    accountHolder: ['account holder'],
    serviceAddress: ['service address'],
    sourceFile: ['source file']
  }[key] || []);
  context.findHeaderIndex_ = (lookup, aliases) => lookup[aliases[0]] || 0;
  let sourceMarkerFile = file;
  context.getFileFromSourceCell_ = (cell) =>
    cell.row === 3 && cell.column === 7 ? sourceMarkerFile : null;
  context.updateMutationJournal_ = () => {};
  context.refreshElectricityDashboardAfterRollback_ = () => {};

  const journal = {
    stage: 'sheet-written',
    sheetName: 'Water',
    spreadsheetId: 'spreadsheet-id',
    sheetId: 7,
    sheetRow: 3,
    sheetRowCreated: true,
    sheetRowPreexisting: false,
    serviceIdentityBootstrap: {
      metadataRow: 1,
      holderColumn: 5,
      addressColumn: 6,
      previousAccountHolder: 'Enter account holder here',
      previousServiceAddress: 'Enter service address here',
      accountHolder: 'Avery North',
      serviceAddress: 'Cedar Meridian Boulevard 125 99991 Rivermouth'
    },
    serviceIdentityBootstrapCompleted: true
  };

  sheet.getSheetId = () => 8;
  assert.throws(
    () => context.rollbackJournalSheetRow_(journal, file),
    /tab identity no longer matches/
  );
  assert.equal(cells.holder, 'Avery North');
  assert.equal(cells.address, 'Cedar Meridian Boulevard 125 99991 Rivermouth');
  journal.sheetId = 0;
  sheet.getSheetId = () => 0;
  context.rollbackJournalSheetRow_(journal, file);
  assert.equal(cells.holder, 'Enter account holder here');
  assert.equal(cells.address, 'Enter service address here');
  cells.holder = 'Avery North';
  cells.address = 'Cedar Meridian Boulevard 125 99991 Rivermouth';
  journal.sheetId = 7;
  sheet.getSheetId = () => 7;
  sourceMarkerFile = { getId: () => 'different-file-id' };
  assert.throws(
    () => context.rollbackJournalSheetRow_(journal, file),
    /source marker is missing/
  );
  assert.equal(cells.holder, 'Avery North');
  sourceMarkerFile = file;

  context.rollbackJournalSheetRow_(journal, file);

  assert.equal(cells.holder, 'Enter account holder here');
  assert.equal(cells.address, 'Enter service address here');

  cells.holder = 'Manually corrected holder';
  cells.address = 'Manually corrected address';
  assert.throws(
    () => context.rollbackJournalSheetRow_(journal, file),
    /changed since the interrupted import/
  );
  assert.equal(cells.holder, 'Manually corrected holder');
  assert.equal(cells.address, 'Manually corrected address');
}

function testMutationRecoveryReportsUnavailableFileOnce() {
  const context = loadCataloger();
  const extraction = validInvoice();
  const journalPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX',
    context
  );
  const alertPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_RECOVERY_ALERT_PREFIX',
    context
  );
  const fileId = 'unavailable-file-id';
  const extractionPayloadPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_EXTRACTION_PAYLOAD_PREFIX', context
  ) + fileId + '_';
  const store = {
    [`${journalPrefix}${fileId}`]: JSON.stringify({
      originalName: 'unavailable.pdf',
      stage: 'moved',
      extractedChunks: 1,
      extractionValidated: true,
      failureStage: 'verifying-imported-row'
    }),
    [`${extractionPayloadPrefix}0`]: JSON.stringify(extraction)
  };
  const queuedResults = [];
  const properties = {
    getProperties: () => ({ ...store }),
    getProperty: (key) => store[key] || '',
    setProperty: (key, value) => {
      store[key] = value;
    }
  };
  context.PropertiesService = {
    getScriptProperties: () => properties
  };
  context.DriveApp = {
    getFileById: () => {
      throw new Error('Drive file is unavailable');
    }
  };
  context.queuePendingReports_ = (results) => {
    queuedResults.push(...results);
  };
  context.logCatalogEvent_ = () => {};
  context.addOperatorLinksToResult_ = (result) => {
    result.retryUrl = 'https://script.test/retry';
    result.supplierProfilesUrl = 'https://drive.test/profiles';
    return result;
  };

  const firstResults = context.recoverPendingMutations_({});
  const secondResults = context.recoverPendingMutations_({});

  assert.equal(firstResults.length, 1);
  assert.equal(firstResults[0].status, 'ERROR');
  assert.equal(firstResults[0].rollbackCompleted, false);
  assert.match(firstResults[0].problem, /Drive file is unavailable/);
  assert.deepEqual(JSON.parse(JSON.stringify(firstResults[0].extracted)), extraction);
  assert.equal(firstResults[0].extractionValidated, true);
  assert.equal(firstResults[0].failureStage, 'verifying-imported-row');
  assert.equal(firstResults[0].supplySupplier, 'Water / SUPPLIER');
  assert.equal(firstResults[0].retryUrl, 'https://script.test/retry');
  assert.equal(firstResults[0].supplierProfilesUrl, 'https://drive.test/profiles');
  assert.equal(queuedResults.length, 1);
  assert.equal(queuedResults[0].retryUrl, 'https://script.test/retry');
  assert.equal(queuedResults[0].supplierProfilesUrl, 'https://drive.test/profiles');
  assert.equal(secondResults.length, 0);
  assert.ok(store[`${alertPrefix}${fileId}`]);
  assert.ok(store[`${journalPrefix}${fileId}`]);
}

function testRuntimeExhaustionPersistsOperatorLinks() {
  const persisted = [];
  const linked = [];
  const context = loadCataloger();
  vm.runInContext(
    'let runtimeExhaustionClockReads = 0; ' +
      'Date.now = () => runtimeExhaustionClockReads++ === 0 ? 0 : 280000;',
    context
  );
  context.loadIntakeFileState_ = () => ({});
  context.loadTrustedExtractionPolicy_ = () => 'policy';
  context.shouldProcessIntakeFile_ = () => true;
  context.persistCatalogResult_ = (_state, _file, _root, result) => {
    persisted.push(result);
  };
  context.logCatalogEvent_ = () => {};
  context.logCatalogResult_ = () => {};
  context.addOperatorLinksToResult_ = (result) => {
    result.retryUrl = 'https://script.test/retry';
    result.supplierProfilesUrl = 'https://drive.test/profiles';
    linked.push(result);
    return result;
  };

  const file = {
    getId: () => 'timed-out-file',
    getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/timed-out-file'
  };
  const batch = context.processEligibleIntakeFiles_([file], {}, 'event');

  assert.equal(batch.results.length, 1);
  assert.equal(linked.length, 1);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].retryUrl, 'https://script.test/retry');
  assert.equal(persisted[0].supplierProfilesUrl, 'https://drive.test/profiles');
}

function testTargetMutationJournalRecoveryLeavesUnrelatedJournalUntouched() {
  const context = loadCataloger();
  const journalPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX',
    context
  );
  const targetKey = `${journalPrefix}target-file`;
  const unrelatedKey = `${journalPrefix}unrelated-file`;
  const store = {
    [targetKey]: JSON.stringify({
      originalName: 'original.pdf',
      stage: 'renamed'
    }),
    [unrelatedKey]: JSON.stringify({
      originalName: 'unrelated.pdf',
      stage: 'moved'
    })
  };
  const calls = [];
  let currentName = 'renamed.pdf';
  const file = {
    getName: () => currentName,
    moveTo: () => calls.push('move'),
    setName: (name) => {
      currentName = name;
      calls.push('rename:' + name);
    }
  };
  const properties = {
    getProperty: (key) => store[key] || '',
    deleteProperty: (key) => {
      delete store[key];
      calls.push('delete:' + key);
    },
    setProperty: (key, value) => {
      store[key] = value;
    }
  };
  context.PropertiesService = {
    getScriptProperties: () => properties
  };
  context.DriveApp = {
    getFileById: (fileId) => {
      assert.equal(fileId, 'target-file');
      return file;
    }
  };
  context.isFileInFolder_ = () => false;
  context.rollbackJournalSheetRow_ = () => ({ unmarkedRowMayRemain: false });
  context.buildErrorResult_ = () => ({ status: 'ERROR', actions: '' });
  context.loadIntakeFileState_ = () => ({});
  context.recordIntakeFileOutcome_ = () => calls.push('record-outcome');
  context.queuePendingReports_ = () => calls.push('queue-report');
  context.saveIntakeFileState_ = () => calls.push('save-state');
  context.logCatalogEvent_ = () => calls.push('log-recovered');
  context.addOperatorLinksToResult_ = (result) => {
    result.retryUrl = 'https://script.test/retry';
    result.supplierProfilesUrl = 'https://drive.test/profiles';
    return result;
  };

  const result = context.recoverMutationJournalForFile_(
    {}, 'target-file'
  );

  assert.equal(result.status, 'ERROR');
  assert.equal(currentName, 'original.pdf');
  assert.equal(store[targetKey], undefined);
  assert.ok(store[unrelatedKey]);
  assert.ok(calls.includes('move'));
  assert.ok(calls.includes('record-outcome'));
  assert.ok(calls.includes('queue-report'));
  assert.ok(calls.includes('save-state'));
  assert.ok(calls.includes('log-recovered'));
  assert.equal(result.retryUrl, 'https://script.test/retry');
  assert.equal(result.supplierProfilesUrl, 'https://drive.test/profiles');
}

function testRecoveryMarksUnmarkedRowsAsIncomplete() {
  const context = loadCataloger();
  const fileId = 'unmarked-row-file-id';
  const file = {
    getId: () => fileId,
    getName: () => 'invoice.pdf',
    getUrl: () => 'https://drive.test/unmarked-row-file-id'
  };
  const journalPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX', context
  );
  const propertyStore = installScriptPropertyStore(context, {
    [`${journalPrefix}${fileId}`]: JSON.stringify({
      originalName: 'invoice.pdf',
      stage: 'sheet-insert-planned'
    })
  });
  context.DriveApp = { getFileById: () => file };
  context.isFileInFolder_ = () => true;
  context.rollbackJournalSheetRow_ = () => ({ unmarkedRowMayRemain: true });
  context.recordIntakeFileOutcome_ = () => {};
  context.queuePendingReports_ = () => {};
  context.saveIntakeFileState_ = () => {};
  context.logCatalogEvent_ = () => {};

  const result = context.recoverMutationJournalForFile_({}, fileId);

  assert.equal(result.rollbackCompleted, false);
  assert.match(result.actions, /Automatic rollback was incomplete/);
  assert.match(result.actions, /unmarked spreadsheet row may remain/);
  assert.equal(propertyStore.store[`${journalPrefix}${fileId}`], undefined);
}

function testAccessibleRecoveryFailureRequiresManualReview() {
  const context = loadCataloger();
  const journalPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX', context
  );
  const alertPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_RECOVERY_ALERT_PREFIX', context
  );
  const fileId = 'recoverable-file-id';
  const store = {
    [`${journalPrefix}${fileId}`]: JSON.stringify({
      originalName: 'original.pdf',
      stage: 'sheet-written'
    })
  };
  const file = {
    getId: () => fileId,
    getName: () => 'original.pdf',
    getUrl: () => 'https://drive.test/recoverable-file-id'
  };
  const properties = {
    getProperty: (key) => store[key] || '',
    setProperty: (key, value) => {
      store[key] = value;
    }
  };
  context.PropertiesService = { getScriptProperties: () => properties };
  context.DriveApp = { getFileById: () => file };
  context.isFileInFolder_ = () => true;
  context.rollbackJournalSheetRow_ = () => {
    throw new Error('source marker is missing');
  };
  context.recordIntakeFileOutcome_ = () => {};
  context.queuePendingReports_ = () => {};
  context.saveIntakeFileState_ = () => {};
  context.logCatalogEvent_ = () => {};

  const result = context.recoverMutationJournalForFile_(
    {}, fileId, store[`${journalPrefix}${fileId}`], {}, properties
  );

  assert.equal(result.status, 'ERROR');
  assert.equal(result.rollbackCompleted, false);
  assert.match(result.actions, /spreadsheet row may remain/);
  assert.ok(store[`${alertPrefix}${fileId}`]);
}

function testFormulaAndStyleCopySources() {
  const calls = [];
  const context = loadCataloger();
  const sheet = {
    getLastRow: () => 6,
    getRange: (row, column, _rows, width) => ({
      copyTo: (_target, pasteType) => calls.push([row, pasteType]),
      getFormulas: () => [['', '=A1', '']],
      clearContent: () => calls.push([row, column, width, 'clear'])
    })
  };
  const layout = { headerRow: 1, headers: ['A', 'B'] };

  context.copyRowStyleAndFormulas_(sheet, 4, layout);
  context.copyRowStyleAndFormulas_(sheet, 2, layout);

  assert.deepEqual(calls, [
    [3, 'format'],
    [3, 'formula'],
    [4, 1, 1, 'clear'],
    [4, 3, 1, 'clear'],
    [3, 'format'],
    [3, 'formula'],
    [2, 1, 1, 'clear'],
    [2, 3, 1, 'clear']
  ]);
}

function testExistingFormulaCellsAreNotOverwrittenDuringReimport() {
  const writes = [];
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    issueDate: ['Issue date'],
    supplier: ['Supplier'],
    identifier: ['Invoice number'],
    contractNumber: ['Contract number'],
    customerCode: ['Customer code'],
    year: ['Reference year'],
    month: ['Reference month'],
    frequency: ['Frequency'],
    consumptionCost: ['Total consumption costs'],
    nonConsumptionCosts: ['Total non-consumption costs'],
    vat: ['VAT'],
    total: ['Total cost'],
    sourceFile: ['Source file']
  })[key] || [];
  context.buildDrivePathLabel_ = () => 'invoice.pdf';
  const layout = {
    headerRow: 1,
    headers: ['Issue date', 'Supplier', 'Source file', 'Calculated value'],
    lookup: {
      'issue date': 1,
      supplier: 2,
      'source file': 3,
      'calculated value': 4
    }
  };
  const sheet = {
    getLastRow: () => 3,
    getParent: () => ({ getSpreadsheetLocale: () => 'en_US' }),
    getRange: (row, column, _rows, width) => {
      if (column === 1 && width === 4) {
        return { getFormulas: () => [[
          '', '=UPPER("supplier")', '=HYPERLINK("url","text")', '=A3*2'
        ]] };
      }
      return {
        setFormula: (value) => writes.push([row, column, 'formula', value]),
        setRichTextValue: (value) => writes.push([row, column, 'rich', value]),
        setValue: (value) => writes.push([row, column, 'value', value])
      };
    }
  };

  context.writeInvoiceRow_(sheet, 3, layout,
    { getUrl: () => 'https://drive.test/file' }, validInvoice());

  assert.equal(writes.some((entry) => entry[1] === 2), false);
  assert.equal(writes.some((entry) => entry[1] === 4), false);
  assert.equal(writes.some((entry) => entry[1] === 1), true);
  assert.equal(writes.some((entry) => entry[1] === 3 && entry[2] === 'formula'),
    true);
}

function testDetailedCostSheetValuesOverrideBroadReconciliationValues(numberFormat = '€ #,##0.00') {
  const writes = [];
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    issueDate: ['Issue date'],
    supplier: ['Supplier'],
    identifier: ['Invoice number'],
    contractNumber: ['Contract number'],
    customerCode: ['Customer code'],
    year: ['Reference year'],
    month: ['Reference month'],
    frequency: ['Frequency'],
    consumptionCost: ['Total consumption costs'],
    nonConsumptionCosts: ['Total non-consumption costs'],
    vat: ['VAT'],
    total: ['Total cost'],
    sourceFile: ['Source file']
  })[key] || [];
  context.buildDrivePathLabel_ = () => 'invoice.pdf';
  const layout = {
    headerRow: 1,
    headers: [
      'Total consumption costs', 'Collection charges', 'Discounts',
      'Wi-Fi extender', 'Total non-consumption costs', 'VAT', 'Total cost',
      'Source file', 'PDR'
    ],
    lookup: {
      'total consumption costs': 1,
      'collection charges': 2,
      discounts: 3,
      'wi fi extender': 4,
      'total non-consumption costs': 5,
      vat: 6,
      'total cost': 7,
      'source file': 8, pdr: 9
    }
  };
  const formulas = ['', '', '', '', '=B3+C3+D3', '', '=A3+E3+F3', '', ''];
  const sheet = {
    getLastRow: () => 3,
    getParent: () => ({ getSpreadsheetLocale: () => 'en_US' }),
    getRange: (row, column, _rows, width) => {
      if (column === 1 && width === 9) {
        return { getFormulas: () => [formulas] };
      }
      return {
        setFormula: (value) => writes.push([row, column, 'formula', value]),
        setRichTextValue: (value) => writes.push([row, column, 'rich', value]),
        setValue: (value) => writes.push([row, column, 'value', value]),
        getNumberFormat: () => numberFormat
      };
    }
  };
  const extracted = {
    ...validInvoice(),
    cost_consumption: 0,
    cost_non_consumption: 21.29,
    vat: 4.68,
    total: 25.97,
    sheet_values: [
      { header: 'Total consumption costs', value: '25.99' },
      { header: 'Collection charges', value: '0.00' },
      { header: 'Discounts', value: '-4.00' },
      { header: 'Wi-Fi extender', value: '3.98' },
      { header: 'VAT', value: '0.00' },
      { header: 'PDR', value: '00123456789012' }
    ]
  };

  context.writeInvoiceRow_(sheet, 3, layout,
    { getUrl: () => 'https://drive.test/file' }, extracted);

  assert.deepEqual(writes.filter((entry) => entry[2] === 'value').sort(
    (left, right) => left[1] - right[1]
  ), [
    [3, 1, 'value', 25.99],
    [3, 2, 'value', 0],
    [3, 3, 'value', -4],
    [3, 4, 'value', 3.98],
    [3, 6, 'value', 0]
  ]);

  assert.equal(writes.find(entry => entry[1] === 9)[3].text, '00123456789012');
  const actualValues = [25.99, 0, -4, 3.98, -0.02, 0, 25.97, 'invoice', '00123456789012'];
  const verificationSheet = {
    getLastRow: () => 3,
    getRange: (_row, column, _rows, width) => {
      if (column === 1 && width === 9) {
        return { getFormulas: () => [formulas] };
      }
      return {
        getValue: () => actualValues[column - 1],
        getNumberFormat: () => numberFormat,
        getRichTextValue: () => null,
        getFormula: () => column === 8 ?
          '=HYPERLINK("https://drive.test/file";"invoice")' : formulas[column - 1],
        getDisplayValue: () => String(actualValues[column - 1])
      };
    }
  };
  assert.doesNotThrow(() => context.verifyImportedRow_(verificationSheet, 3,
    layout, { getUrl: () => 'https://drive.test/file' }, extracted));
  actualValues[8] = 123456789012;
  assert.throws(() => context.verifyImportedRow_(verificationSheet, 3,
    layout, { getUrl: () => 'https://drive.test/file' }, extracted), /verification failed/);
}

function testSupplementarySheetValuesCannotOverrideLiteralCanonicalFields() {
  const writes = [];
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    identifier: ['Invoice number'],
    contractNumber: ['Contract number'],
    customerCode: ['Customer code'],
    year: ['Reference year'],
    month: ['Reference month'],
    sourceFile: ['Source file']
  })[key] || [];
  context.buildDrivePathLabel_ = () => 'invoice.pdf';
  const layout = {
    headerRow: 1,
    headers: ['Invoice number', 'Contract number', 'Customer code',
      'Reference year', 'Reference month', 'Source file'],
    lookup: {
      'invoice number': 1,
      'contract number': 2,
      'customer code': 3,
      'reference year': 4,
      'reference month': 5,
      'source file': 6
    }
  };
  const sheet = {
    getLastRow: () => 3,
    getParent: () => ({ getSpreadsheetLocale: () => 'en_US' }),
    getRange: (row, column, _rows, width) => {
      if (column === 1 && width === 6) {
        return { getFormulas: () => [['', '', '', '', '', '']] };
      }
      return {
        setFormula: (value) => writes.push([row, column, 'formula', value]),
        setRichTextValue: (value) => writes.push([row, column, 'rich', value]),
        setValue: (value) => writes.push([row, column, 'value', value])
      };
    }
  };
  const extracted = {
    ...validInvoice(),
    identifier: 'INV-01',
    contract_number: 'CON-01',
    customer_code: '00053009296',
    reference_year: 2026,
    reference_month: '09',
    period_start: '2026-09-01', period_end: '2026-09-30',
    sheet_values: [
      { header: 'Customer code', value: 53009296 },
      { header: 'Reference year', value: 2025 },
      { header: 'Reference month', value: 9 }
    ]
  };

  context.writeInvoiceRow_(sheet, 3, layout,
    { getUrl: () => 'https://drive.test/file' }, extracted);

  assert.deepEqual(writes.filter((entry) => entry[2] === 'rich').map(
    (entry) => [entry[1], entry[3].text]
  ).slice(-5), [[1, 'INV-01'], [2, 'CON-01'], [3, '00053009296'],
    [4, '2026'], [5, '09']]);
  assert.equal(writes.some((entry) => entry[2] === 'value' && entry[1] <= 5),
    false);
}

function testVerifyImportedRowKeepsExtractedIdentityAgainstSheetValues() {
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    identifier: ['Identifier'],
    contractNumber: ['Contract number'],
    accountHolder: ['Account holder'],
    serviceAddress: ['Service address'],
    customerCode: ['Customer code'],
    month: ['Reference month'],
    sourceFile: ['Source file']
  })[key] || [];
  const layout = {
    headerRow: 1,
    headers: ['Identifier', 'Contract number', 'Account holder',
      'Service address', 'Customer code', 'Reference month', 'Source file'],
    lookup: {
      identifier: 1,
      'contract number': 2,
      'account holder': 3,
      'service address': 4,
      'customer code': 5,
      'reference month': 6,
      'source file': 7
    }
  };
  const extracted = {
    ...validInvoice(),
    sheet_values: [
      { header: 'Identifier', value: 'Wrong identifier' },
      { header: 'Contract number', value: 'Wrong contract number' },
      { header: 'Account holder', value: 'Wrong account holder' },
      { header: 'Service address', value: 'Wrong service address' },
      { header: 'Customer code', value: 'Wrong customer code' },
      { header: 'Reference month', value: '01' }
    ]
  };
  const actualValues = [extracted.identifier, extracted.contract_number,
    extracted.account_holder, extracted.address_evidence, extracted.customer_code,
    extracted.reference_month, 'invoice'];
  const sheet = {
    getLastRow: () => 2,
    getRange: (_row, column, _rows, width) => {
      if (width === 7) {
        return { getFormulas: () => [['', '', '', '', '', '', '']] };
      }
      return {
        getValue: () => actualValues[column - 1],
        getRichTextValue: () => null,
        getFormula: () => column === 7 ?
          '=HYPERLINK("https://drive.test/file-id";"invoice")' : '',
        getDisplayValue: () => column === 7 ? 'invoice' : actualValues[column - 1]
      };
    }
  };

  assert.doesNotThrow(() => context.verifyImportedRow_(sheet, 2, layout,
    { getUrl: () => 'https://drive.test/file-id' }, extracted));
}

function testMissingRowFormulaDoesNotUnprotectTemplateColumn() {
  const writes = [];
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    total: ['Total cost'],
    sourceFile: ['Source file']
  })[key] || [];
  context.buildDrivePathLabel_ = () => 'invoice.pdf';
  const layout = {
    headerRow: 1,
    headers: ['Total cost', 'Source file'],
    lookup: { 'total cost': 1, 'source file': 2 }
  };
  const sheet = {
    getLastRow: () => 3,
    getParent: () => ({ getSpreadsheetLocale: () => 'en_US' }),
    getRange: (row, column, _rows, width) => {
      if (column === 1 && width === 2) {
        return { getFormulas: () => [row === 3 ? ['', ''] : ['=A2*2', '']] };
      }
      return {
        setFormula: (value) => writes.push([row, column, 'formula', value]),
        setRichTextValue: (value) => writes.push([row, column, 'rich', value]),
        setValue: (value) => writes.push([row, column, 'value', value])
      };
    }
  };

  context.writeInvoiceRow_(sheet, 3, layout,
    { getUrl: () => 'https://drive.test/file' }, validInvoice());

  assert.equal(writes.some((entry) => entry[1] === 1), false);
  assert.equal(writes.some((entry) => entry[1] === 2 && entry[2] === 'formula'),
    true);
}

function testSourceHyperlinkFormulaIsPreserved() {
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => key === 'sourceFile' ? ['Source file'] : [];
  const sheet = {
    getRange: (row) => ({
      getFormulas: () => [['=HYPERLINK("url";"text")']],
      getFormula: () => '=HYPERLINK("https://drive.test/file-id";"text")',
      getDisplayValue: () => 'text',
      getRichTextValue: () => null
    })
  };

  const extracted = validInvoice();
  extracted.sheet_values = [];

  context.verifyImportedRow_(
    sheet,
    3,
    { headerRow: 1, headers: ['Source file'], lookup: { 'source file': 1 } },
    { getUrl: () => 'https://drive.test/file-id' },
    extracted
  );
}

function testExistingInvoicePayloadRestoresAndRepositions() {
  const context = loadCataloger();
  const layout = { headers: ['Date', 'Source', 'Total', 'Notes'], lookup: {} };
  const originalDate = new Date('2026-04-09T00:00:00Z');
  const originalNumberFormats = ['dd/MM/yyyy', '@', '#,##0.00', '@'];
  const writes = [];
  const moves = [];
  const sourceRow = { row: 9, column: 1, numRows: 1, numColumns: 4 };
  const sheet = {
    getRange: (row, column, numRows, numColumns) => {
      if (numRows && numColumns) {
        if (row === 9) {
          return {
            ...sourceRow,
            getValues: () => [[originalDate, 'ignored', 14.64, '=untrusted']],
            getFormulas: () => [['', '=HYPERLINK("url";"invoice")', '', '']],
            getNumberFormats: () => [originalNumberFormats]
          };
        }
        return { row, column, numRows, numColumns };
      }
      return {
        setFormula: (value) => writes.push(['formula', row, column, value]),
        setValue: (value) => writes.push(['value', row, column, value]),
        setRichTextValue: (value) => writes.push(['rich', row, column, value]),
        setNumberFormat: (value) => writes.push(['number-format', row, column, value])
      };
    },
    moveRows: (range, destination) => moves.push([range, destination])
  };
  const payload = context.captureImportedRowPayload_(sheet, 9, layout);
  let findCalls = 0;
  context.findSpreadsheetRowBySourceFile_ = () => {
    findCalls += 1;
    return findCalls === 1 ? 9 : 4;
  };
  context.restoreImportedRowPayload_(sheet, 9, 4, payload,
    { getId: () => 'file-id' }, layout);
  assert.equal(moves.length, 1);
  assert.equal(moves[0][1], 4);
  const restoredValues = writes.filter((entry) => entry[0] !== 'number-format');
  assert.equal(restoredValues[0][0], 'value');
  assert.equal(Object.prototype.toString.call(restoredValues[0][3]), '[object Date]');
  assert.deepEqual(restoredValues[1], ['formula', 4, 2,
    '=HYPERLINK("url";"invoice")']);
  assert.deepEqual(restoredValues[2], ['value', 4, 3, 14.64]);
  assert.equal(restoredValues[3][0], 'rich');
  assert.equal(restoredValues[3][3].text, '=untrusted');
  assert.deepEqual(writes.filter((entry) => entry[0] === 'number-format').map(
    (entry) => entry[3]
  ), originalNumberFormats);

  context.getInsertionRow_ = () => 12;
  context.findSpreadsheetRowBySourceFile_ = () => 11;
  assert.equal(context.repositionImportedRow_(sheet, 9, layout,
    '2026-05-08', { getId: () => 'file-id' }), 11);
  assert.equal(moves[1][1], 12);
}

function testExistingInvoiceRollbackRestoresNumberFormatAfterFailedReplacement() {
  const context = loadCataloger();
  const originalNumberFormat = '00000000';
  let numberFormat = originalNumberFormat;
  const layout = {
    headerRow: 1,
    headers: ['Contract number', 'Source file'],
    lookup: { 'contract number': 1, 'source file': 2 }
  };
  const sheet = {
    getSheetId: () => 7,
    getRange: (row, column, numRows, numColumns) => {
      if (numRows === 1 && numColumns === 2) {
        return {
          getValues: () => [['00001234', 'ignored']],
          getFormulas: () => [['', '=HYPERLINK("url";"invoice")']],
          getNumberFormats: () => [[numberFormat, '@']]
        };
      }
      return {
        setFormula: () => {},
        setRichTextValue: () => {},
        setValue: () => {},
        setNumberFormat: (value) => {
          if (column === 1) {
            numberFormat = value;
          }
        }
      };
    }
  };
  context.getAutomationConfig_ = () => ({ sheet_by_supply: { Water: 'Water' } });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet,
    getUrl: () => 'https://sheets.test/spreadsheet-id'
  });
  context.captureElectricityDashboardLayoutsForRollback_ = () => null;
  context.getSheetLayout_ = () => layout;
  context.findSpreadsheetRowBySourceFile_ = () => 2;
  context.clearImportedLiteralCells_ = () => {};
  context.updateMutationJournal_ = () => {};
  context.refreshElectricityDashboardAfterRollback_ = () => {};
  context.writeInvoiceRow_ = () => {
    context.setTextValueForHeaders_(sheet, 2, layout, [false, false],
      ['Contract number'], '00005678');
    throw new Error('replacement failed');
  };

  assert.throws(() => context.importUtilityInvoiceToSheet_(
    { getId: () => 'file-id' }, validInvoice()
  ), /replacement failed/);
  assert.equal(numberFormat, originalNumberFormat);
}

function testFirstInvoiceImportEstablishesServiceIdentityControls() {
  const context = loadCataloger();
  const cells = [
    ['Controllo fornitura', 'Water', '', '', 'Enter account holder here',
      'Enter service address here'],
    ['Issue date', 'Supplier', 'Invoice number', 'Contract number',
      'Account holder', 'Service address', 'Source file']
  ];
  let lastRow = 2;
  const sheet = {
    getName: () => 'Water',
    getSheetId: () => 7,
    getLastRow: () => lastRow,
    getRange: (row, column) => ({
      getDisplayValue: () => String((cells[row - 1] || [])[column - 1] || ''),
      getFormula: () => '',
      setValue: (value) => {
        cells[row - 1] = cells[row - 1] || [];
        cells[row - 1][column - 1] = value;
      },
      setRichTextValue: (value) => {
        cells[row - 1] = cells[row - 1] || [];
        cells[row - 1][column - 1] = value.text;
      }
    }),
    deleteRow: () => { lastRow -= 1; }
  };
  const layout = {
    headerRow: 2,
    headers: cells[1],
    lookup: {
      'issue date': 1,
      supplier: 2,
      'invoice number': 3,
      'contract number': 4,
      'account holder': 5,
      'service address': 6,
      'source file': 7
    }
  };
  context.getAutomationConfig_ = () => ({
    locale: 'en',
    sheet_by_supply: { Water: 'Water' }
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet,
    getUrl: () => 'https://sheets.test/spreadsheet-id'
  });
  context.getSheetLayout_ = () => layout;
  context.captureElectricityDashboardLayoutsForRollback_ = () => null;
  context.findSpreadsheetRowBySourceFile_ = () => 0;
  context.getInsertionRow_ = () => 3;
  context.insertBlankRowAt_ = () => { lastRow += 1; };
  context.copyRowStyleAndFormulas_ = () => {};
  context.refreshImportedSourceLink_ = () => {};
  context.writeInvoiceRow_ = () => {};
  context.verifyImportedRow_ = () => {};
  context.refreshElectricityDashboardAfterInvoiceImport_ = () => null;
  context.updateMutationJournal_ = () => {};

  context.importUtilityInvoiceToSheet_(
    { getId: () => 'file-id' }, validInvoice(), {}
  );

  assert.equal(cells[0][4], 'Avery North');
  assert.equal(cells[0][5], 'Cedar Meridian Boulevard 125 99991 Rivermouth');
}

function testCorrectedInvoiceMovesImmediatelyBeforeNewerInvoice() {
  const context = loadCataloger();
  const moves = [];
  const dates = {
    2: '2026-05-15',
    3: '2026-03-01',
    4: '2026-04-01',
    5: '2026-06-01'
  };
  const sheet = {
    getLastRow: () => 5,
    getRange: (row, column, numRows, numColumns) => ({
      row,
      column,
      numRows,
      numColumns,
      getValue: () => dates[row]
    }),
    moveRows: (range, destination) => moves.push([range, destination])
  };
  const layout = {
    headerRow: 1,
    headers: ['Issue date', 'Source file'],
    lookup: { 'issue date': 1, 'source file': 2 }
  };
  context.getHeaderAliases_ = (key) =>
    key === 'issueDate' ? ['Issue date'] : [];
  context.findSpreadsheetRowBySourceFile_ = () => 4;

  assert.equal(context.repositionImportedRow_(sheet, 2, layout,
    '2026-05-15', { getId: () => 'file-id' }), 4);
  assert.equal(moves.length, 1);
  assert.equal(moves[0][1], 5);
}

function testCorrectedInvoiceAppendsWithoutBlankRow() {
  const context = loadCataloger();
  const moves = [];
  const dates = {
    2: '2026-07-01',
    3: '2026-03-01',
    4: '2026-04-01',
    5: '2026-06-01'
  };
  const sheet = {
    getLastRow: () => 5,
    getRange: (row, column, numRows, numColumns) => ({
      row,
      column,
      numRows,
      numColumns,
      getValue: () => dates[row]
    }),
    moveRows: (range, destination) => moves.push([range, destination])
  };
  const layout = {
    headerRow: 1,
    headers: ['Issue date', 'Source file'],
    lookup: { 'issue date': 1, 'source file': 2 }
  };
  context.getHeaderAliases_ = (key) =>
    key === 'issueDate' ? ['Issue date'] : [];
  context.findSpreadsheetRowBySourceFile_ = () => 5;

  assert.equal(context.repositionImportedRow_(sheet, 2, layout,
    '2026-07-01', { getId: () => 'file-id' }), 5);
  assert.equal(moves.length, 1);
  assert.equal(moves[0][1], 6);
}

function createInsertedInvoiceRollbackFixture(deleteRow) {
  const context = loadCataloger();
  const file = { getId: () => 'file-id' };
  const sheet = {
    getName: () => 'Water',
    getSheetId: () => 7,
    deleteRow: deleteRow
  };
  context.getAutomationConfig_ = () => ({
    sheet_by_supply: { Water: 'Water' }
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet,
    getUrl: () => 'https://sheets.test/spreadsheet-id'
  });
  context.getSheetLayout_ = () => ({
    headerRow: 1,
    headers: ['Issue date'],
    lookup: {}
  });
  context.validateServiceIdentityForInvoice_ = () => ({ valid: true });
  context.captureElectricityDashboardLayoutsForRollback_ = () => null;
  context.findSpreadsheetRowBySourceFile_ = () => 0;
  context.getInsertionRow_ = () => 2;
  context.insertBlankRowAt_ = () => {};
  context.copyRowStyleAndFormulas_ = () => {};
  context.refreshImportedSourceLink_ = () => {};
  context.writeInvoiceRow_ = () => {};
  context.verifyImportedRow_ = () => {};
  context.refreshElectricityDashboardAfterInvoiceImport_ = () => {};
  context.refreshElectricityDashboardAfterRollback_ = () => {};
  const propertyStore = installScriptPropertyStore(context);
  const journalKey = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX',
    context
  ) + file.getId();
  return {
    context,
    file,
    journalKey,
    sheet,
    store: propertyStore.store
  };
}

function testInsertedInvoiceDeleteFailureBeforeMarkerPreservesJournalState() {
  const fixture = createInsertedInvoiceRollbackFixture(() => {
    throw new Error('row deletion failed');
  });
  fixture.context.copyRowStyleAndFormulas_ = () => {
    throw new Error('style copy failed');
  };

  assert.throws(
    () => fixture.context.importUtilityInvoiceToSheet_(
      fixture.file, validInvoice()
    ),
    /style copy failed.*row deletion failed/
  );
  const journal = JSON.parse(fixture.store[fixture.journalKey]);
  assert.equal(journal.stage, 'sheet-insert-planned');
  assert.equal(journal.sheetRowCreated, false);
  assert.equal(journal.sheetRowDeleted, undefined);
}

function testInsertedInvoiceDeleteFailureAfterMarkerPreservesJournalState() {
  const fixture = createInsertedInvoiceRollbackFixture(() => {
    throw new Error('row deletion failed');
  });
  fixture.context.writeInvoiceRow_ = () => {
    throw new Error('invoice write failed');
  };

  assert.throws(
    () => fixture.context.importUtilityInvoiceToSheet_(
      fixture.file, validInvoice()
    ),
    /invoice write failed.*row deletion failed/
  );
  const journal = JSON.parse(fixture.store[fixture.journalKey]);
  assert.equal(journal.stage, 'sheet-marker-written');
  assert.equal(journal.sheetRowCreated, true);
  assert.equal(journal.sheetRowDeleted, undefined);
}

function testExpectedBootstrapChangeAbortsBeforeRowInsertion() {
  const fixture = createInsertedInvoiceRollbackFixture(() => {});
  let inserted = false;
  fixture.context.insertBlankRowAt_ = () => { inserted = true; };
  fixture.context.validateServiceIdentityForInvoice_ = () => ({
    valid: false,
    problem: 'The target supply has no configured account holder or service address.'
  });

  assert.throws(
    () => fixture.context.importUtilityInvoiceToSheet_(
      fixture.file, validInvoice(), { initialServiceIdentityBootstrapExpected: true }
    ),
    /could not be revalidated/
  );
  assert.equal(inserted, false);
}

function testExpectedBootstrapChangeAbortsBeforeExistingRowReplacement() {
  const context = loadCataloger();
  let replacementStarted = false;
  const sheet = { getName: () => 'Water', getSheetId: () => 7 };
  context.getAutomationConfig_ = () => ({ sheet_by_supply: { Water: 'Water' } });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet,
    getUrl: () => 'https://sheets.test/spreadsheet-id'
  });
  context.captureElectricityDashboardLayoutsForRollback_ = () => null;
  context.getSheetLayout_ = () => ({ headerRow: 1, headers: [], lookup: {} });
  context.prepareInitialServiceIdentityBootstrap_ = () => null;
  context.validateServiceIdentityForInvoice_ = () => ({
    valid: false,
    problem: 'The target supply has no configured account holder or service address.'
  });
  context.findSpreadsheetRowBySourceFile_ = () => 2;
  context.writeInvoiceRow_ = () => { replacementStarted = true; };
  context.updateMutationJournal_ = () => {};

  assert.throws(
    () => context.importUtilityInvoiceToSheet_(
      { getId: () => 'file-id' }, validInvoice(),
      { initialServiceIdentityBootstrapExpected: true }
    ),
    /could not be revalidated/
  );
  assert.equal(replacementStarted, false);
}

function testBootstrapBoundaryRejectsNewRowsBeforeInsertion() {
  const context = loadCataloger();
  let lastRow = 2;
  const cells = ['Controllo fornitura', 'Water', '', '',
    'Enter account holder here', 'Enter service address here'];
  const sheet = {
    getName: () => 'Water',
    getLastRow: () => lastRow,
    getRange: (_row, column) => ({
      getDisplayValue: () => cells[column - 1] || '',
      getFormula: () => ''
    })
  };
  context.getAutomationConfig_ = () => ({ sheet_by_supply: { Water: 'Water' } });
  context.getSheetLayout_ = () => ({
    headerRow: 2,
    lookup: { 'account holder': 5, 'service address': 6 }
  });
  context.getHeaderAliases_ = (key) => ({
    accountHolder: ['account holder'], serviceAddress: ['service address']
  }[key] || []);
  context.findHeaderIndex_ = (lookup, aliases) => lookup[aliases[0]] || 0;
  const bootstrap = {
    sheet,
    supplyType: 'Water',
    metadataRow: 1,
    holderColumn: 5,
    addressColumn: 6,
    previousAccountHolder: 'Enter account holder here',
    previousServiceAddress: 'Enter service address here'
  };
  lastRow = 3;
  assert.throws(
    () => context.assertInitialServiceIdentityBootstrapBoundary_(bootstrap),
    /boundary changed/
  );
}

function testInsertedInvoiceRetainsRowWhenDashboardRefreshWarns() {
  const context = loadCataloger();
  const deletedRows = [];
  const sheet = {
    getName: () => 'Electricity',
    getSheetId: () => 7,
    deleteRow: (row) => deletedRows.push(row)
  };
  const layout = { headerRow: 1, headers: ['Issue date'], lookup: {} };
  context.getAutomationConfig_ = () => ({
    sheet_by_supply: { Electricity: 'Electricity' }
  });
  context.getSpreadsheetId_ = () => 'spreadsheet-id';
  context.SpreadsheetApp.openById = () => ({
    getSheetByName: () => sheet,
    getUrl: () => 'https://sheets.test/spreadsheet-id'
  });
  context.getSheetLayout_ = () => layout;
  let dashboardLogs = 0;
  context.captureElectricityDashboardLayoutsForRollback_ = () => {
    throw new Error('dashboard layout capture failed');
  };
  context.logCatalogEvent_ = () => { dashboardLogs += 1; };
  context.classifyCatalogErrorForLog_ = () => 'spreadsheet';
  context.findSpreadsheetRowBySourceFile_ = () => 0;
  context.getInsertionRow_ = () => 2;
  context.updateMutationJournal_ = () => {};
  context.insertBlankRowAt_ = () => {};
  context.copyRowStyleAndFormulas_ = () => {};
  context.refreshImportedSourceLink_ = () => {};
  context.writeInvoiceRow_ = () => {};
  context.verifyImportedRow_ = () => {};
  assert.throws(() => context.importUtilityInvoiceToSheet_(
    { getId: () => 'file-id' }, validInvoice()
  ), /dashboard layout capture failed/);
  assert.deepEqual(deletedRows, []);
  assert.equal(dashboardLogs, 1);

  context.captureElectricityDashboardLayoutsForRollback_ = () => ({
    monthlyF1: { sourceRanges: ['F1:Z13'] }
  });
  context.refreshElectricityDashboardAfterInvoiceImport_ = () => {
    return { warning: 'Electricity dashboard refresh failed; imported invoice data was retained.' };
  };
  let rollbackRefreshes = 0;
  context.refreshElectricityDashboardAfterRollback_ = (state) => {
    assert.equal(state.sheet, sheet);
    assert.equal(JSON.stringify(state.electricityDashboardLayouts), JSON.stringify({
      monthlyF1: { sourceRanges: ['F1:Z13'] }
    }));
    rollbackRefreshes += 1;
  };
  const result = context.importUtilityInvoiceToSheet_(
    { getId: () => 'file-id' }, validInvoice()
  );
  assert.equal(result.dashboardWarning,
    'Electricity dashboard refresh failed; imported invoice data was retained.');
  assert.deepEqual(deletedRows, []);
  assert.equal(rollbackRefreshes, 0);
  assert.equal(dashboardLogs, 1);
}

function testDashboardRollbackForcesRegeneration() {
  const context = loadCataloger();
  const spreadsheet = {};
  let regenerated = 0;
  context.getAutomationConfig_ = () => ({
    locale: 'en',
    sheet_by_supply: { electricity: 'Electricity' }
  });
  context.getElectricitySupplySheetName_ = (config) =>
    config.sheet_by_supply.electricity;
  const preservedLayouts = { monthlyF1: { sourceRanges: ['F1:Z13'] } };
  context.initializeElectricityDashboard_ = (target, config, options) => {
    assert.equal(target, spreadsheet);
    assert.equal(config.locale, 'en');
    assert.equal(options.preservedLayouts, preservedLayouts);
    regenerated += 1;
  };
  context.refreshElectricityDashboardAfterRollback_({
    sheet: {
      getName: () => 'Electricity',
      getParent: () => spreadsheet
    },
    extracted: validInvoice(),
    electricityDashboardLayouts: preservedLayouts
  });
  assert.equal(regenerated, 1);

  context.refreshElectricityDashboardAfterRollback_({
    sheet: {
      getName: () => 'Water',
      getParent: () => spreadsheet
    }
  });
  assert.equal(regenerated, 1);
}

function testRowDeletionIsJournaledBeforeDashboardRollback() {
  const context = loadCataloger();
  const journalUpdates = [];
  const state = {
    moved: false,
    renamed: false,
    imported: true,
    sheetRowCreated: true,
    sheetRowPreexisting: false,
    sheetLink: 'https://sheets.test',
    sheet: {},
    sheetRow: 4
  };
  context.rollbackImportedRow_ = () => {};
  context.updateMutationJournal_ = (fileId, changes) => {
    journalUpdates.push([fileId, changes]);
  };
  context.refreshElectricityDashboardAfterRollback_ = () => {
    throw new Error('dashboard refresh failed');
  };

  context.rollbackProcessingMutations_({ getId: () => 'file-id' }, {}, 'invoice.pdf',
    state);

  assert.equal(state.sheetRowCreated, false);
  assert.equal(state.imported, false);
  assert.equal(JSON.stringify(journalUpdates), JSON.stringify([['file-id', {
    stage: 'sheet-row-rolled-back',
    sheetRowCreated: false,
    sheetRowDeleted: true
  }]]));
  assert.equal(state.rollbackErrors.length, 1);
}

function testOuterRollbackUsesFullJournalFallbackCheckpoint() {
  const context = loadCataloger();
  const file = { getId: () => 'file-id' };
  const journalKey = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX',
    context
  ) + file.getId();
  const initialJournal = {
    stage: 'moved',
    originalName: 'invoice.pdf',
    sheetName: 'Water',
    sheetRow: 4,
    sheetRowCreated: true,
    sheetRowPreexisting: false
  };
  const propertyStore = installScriptPropertyStore(context, {
    [journalKey]: JSON.stringify(initialJournal)
  });
  let deletionAttempts = 0;
  let primaryCheckpointAttempts = 0;
  let dashboardRefreshes = 0;
  context.rollbackImportedRow_ = () => {
    deletionAttempts += 1;
  };
  context.updateMutationJournal_ = () => {
    primaryCheckpointAttempts += 1;
    throw new Error('primary checkpoint failed');
  };
  context.refreshElectricityDashboardAfterRollback_ = () => {
    dashboardRefreshes += 1;
  };
  const state = {
    moved: false,
    renamed: false,
    imported: true,
    sheetRowCreated: true,
    sheetRowPreexisting: false,
    sheetLink: 'https://sheets.test',
    sheet: {},
    sheetRow: 4
  };

  context.rollbackProcessingMutations_(file, {}, 'invoice.pdf', state);

  assert.equal(deletionAttempts, 1);
  assert.equal(primaryCheckpointAttempts, 1);
  assert.equal(dashboardRefreshes, 1);
  assert.equal(state.imported, false);
  assert.equal(state.sheetRowCreated, false);
  assert.equal(state.sheetLink, '');
  assert.equal(state.rollbackErrors.length, 0);
  const journal = JSON.parse(propertyStore.store[journalKey]);
  assert.equal(journal.stage, 'sheet-row-rolled-back');
  assert.equal(journal.sheetRowCreated, false);
  assert.equal(journal.sheetRowDeleted, true);
  assert.equal(journal.originalName, 'invoice.pdf');
  assert.equal(journal.sheetName, 'Water');
  assert.equal(journal.sheetRow, 4);
  assert.equal(typeof journal.updatedAt, 'number');
}

function testOuterRollbackDoesNotCheckpointMissingRowLocation() {
  const context = loadCataloger();
  const file = { getId: () => 'file-id' };
  const journalKey = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.MUTATION_JOURNAL_PREFIX',
    context
  ) + file.getId();
  const initialJournal = {
    stage: 'sheet-marker-written',
    sheetName: 'Water',
    sheetRow: 4,
    sheetRowCreated: true
  };
  const propertyStore = installScriptPropertyStore(context, {
    [journalKey]: JSON.stringify(initialJournal)
  });
  let checkpointAttempts = 0;
  context.updateMutationJournal_ = () => {
    checkpointAttempts += 1;
  };
  context.rollbackProcessingMutations_(file, {}, 'invoice.pdf', {
    moved: false,
    renamed: false,
    imported: true,
    sheetRowCreated: true,
    sheetRowPreexisting: false,
    sheetLink: 'https://sheets.test',
    sheet: null,
    sheetRow: 0
  });

  assert.equal(checkpointAttempts, 0);
  const journal = JSON.parse(propertyStore.store[journalKey]);
  assert.equal(journal.stage, 'sheet-marker-written');
  assert.equal(journal.sheetRowCreated, true);
  assert.equal(journal.sheetRowDeleted, undefined);
}

function testMutationJournalPayloadUsesSeparateChunks() {
  const context = loadCataloger();
  const store = {};
  const properties = {
    getProperties: () => ({ ...store }),
    getProperty: (key) => Object.prototype.hasOwnProperty.call(store, key) ?
      store[key] : null,
    setProperty: (key, value) => { store[key] = value; },
    setProperties: (values) => Object.assign(store, values),
    deleteProperty: (key) => { delete store[key]; }
  };
  const payload = { cells: [{ value: { type: 'value', value: 'x'.repeat(5000) } }] };
  const count = context.writeMutationJournalPayload_(properties, 'file-id', payload);
  assert.equal(count > 1, true);
  const journal = context.hydrateMutationJournalPayload_(properties, 'file-id', {
    sheetRowPayloadChunks: count
  });
  assert.equal(journal.sheetRowPayload.cells[0].value.value.length, 5000);
}

function testBuildSpreadsheetHyperlinkFormulaEscapesValues() {
  const context = loadCataloger();
  assert.equal(
    context.buildSpreadsheetHyperlinkFormula_(
      { getUrl: () => 'https://drive.test/file?id="one"' },
      'Folder / Bill "one".pdf'
    ),
    '=HYPERLINK("https://drive.test/file?id=""one""","Folder / Bill ""one"".pdf")'
  );
}

function testDrivePathLabelIsRelativeToConfiguredRoot() {
  const context = loadCataloger();
  context.getRootFolderId_ = () => 'root-folder';
  const iterator = (item) => {
    let consumed = false;
    return {
      hasNext: () => !consumed,
      next: () => {
        consumed = true;
        return item;
      }
    };
  };
  const root = { getId: () => 'root-folder' };
  const water = {
    getId: () => 'water-folder',
    getName: () => 'Acqua',
    getParents: () => iterator(root)
  };
  const year = {
    getId: () => 'year-folder',
    getName: () => '2026',
    getParents: () => iterator(water)
  };
  const file = {
    getName: () => 'invoice.pdf',
    getParents: () => iterator(year)
  };

  assert.equal(context.buildDrivePathLabel_(file), 'Acqua/2026/invoice.pdf');
}

function testSpreadsheetFormulaArgumentSeparatorFollowsLocale() {
  const context = loadCataloger();
  const separatorFor = (locale) => context.getSpreadsheetFormulaArgumentSeparator_({
    getParent: () => ({ getSpreadsheetLocale: () => locale })
  });
  assert.equal(separatorFor('it_IT'), ';');
  assert.equal(separatorFor('en_GB'), ',');
}

function testReferenceMonthVerificationRequiresLiteralPaddedText() {
  const context = loadCataloger();
  const contract = { valueType: 'text', tolerance: null };
  const matches = (actual, displayed = String(actual)) =>
    context.sheetValuesMatch_(actual, '06', '', contract, displayed);
  assert.equal(matches(6, '06'), false);
  assert.equal(matches('6', '06'), false);
  assert.equal(matches('06'), true);
  assert.equal(matches('06', '6'), false);
  assert.equal(matches(7), false);
  assert.equal(matches('invoice-6'), false);
}

function createInvoiceVerificationFixture(locale) {
  const context = loadCataloger();
  const localization = context.getLocalizationRegistry_()[locale];
  context.getLocalization_ = () => localization;
  context.getHeaderAliases_ = key => localization.headerAliases[key] || [];
  context.Utilities.formatDate = date => [date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  context.buildDrivePathLabel_ = () => 'invoice.pdf';
  const headers = Array.from(localization.installerSheetHeaders).concat(
    Array.from(localization.invoiceReconciliation.rates),
    localization.invoiceReconciliation.quantity,
    Array.from(localization.electricityBandHeaders).filter((_, index) => index % 2 === 0),
    ['PDR', 'Custom flag']);
  const lookup = Object.fromEntries(headers.map((header, index) => [context.normalizeHeader_(header), index + 1]));
  const layout = { headerRow: 1, headers, lookup };
  const values = headers.map(() => '');
  const formats = headers.map(() => 'General');
  const formulas = headers.map(() => '');
  const displays = new Map();
  const sheet = {
    getName: () => 'Water', getSheetId: () => 7, getLastRow: () => 2,
    getParent: () => ({ getSpreadsheetLocale: () => localization.spreadsheetLocale }),
    getRange: (_row, column, _rows, width) => width === headers.length ? {
      getValues: () => [values.slice()], getFormulas: () => [formulas.slice()],
      getNumberFormats: () => [formats.slice()]
    } : {
      getValue: () => values[column - 1],
      getDisplayValue: () => displays.has(column - 1) ? displays.get(column - 1) :
        typeof values[column - 1] === 'string' ? values[column - 1] : String(values[column - 1]),
      getNumberFormat: () => formats[column - 1],
      getFormula: () => formulas[column - 1], getRichTextValue: () => null,
      setValue: value => { values[column - 1] = value; },
      setRichTextValue: value => { values[column - 1] = value.text; },
      setNumberFormat: value => { formats[column - 1] = value; },
      setFormula: value => { formulas[column - 1] = value; values[column - 1] = ''; },
      clearContent: () => { values[column - 1] = ''; }
    }
  };
  const invoice = { ...validInvoice(), identifier: '1234', contract_number: '00567',
    customer_code: '123456', sheet_values: [
      ...Array.from(localization.invoiceReconciliation.rates).map(header => ({ header, value: 0.135338 })),
      ...headers.filter(header => context.isConsumptionQuantityHeader_(header)).map(header => ({ header, value: 123.456 })),
      { header: 'PDR', value: '001234' }, { header: 'Custom flag', value: true }
    ] };
  const file = { getId: () => 'file-id', getUrl: () => 'https://drive.test/file-id' };
  const indexFor = key => headers.findIndex(header => context.getHeaderAliases_(key)
    .some(alias => context.normalizeHeader_(alias) === context.normalizeHeader_(header)));
  const verify = () => context.verifyImportedRow_(sheet, 2, layout, file, invoice);
  context.writeInvoiceRow_(sheet, 2, layout, file, invoice);
  return { context, localization, layout, sheet, invoice, file, values, formats, formulas, displays, indexFor, verify };
}

function testInvoiceVerificationEnforcesNativeTypesAndPrecision() {
  for (const locale of ['en', 'it']) {
    const fixture = createInvoiceVerificationFixture(locale);
    const { context, layout, values, displays, formulas, indexFor, verify } = fixture;
    assert.doesNotThrow(verify);
    for (const key of ['identifier', 'contractNumber', 'customerCode', 'year', 'month']) {
      const index = indexFor(key);
      for (const alias of context.getHeaderAliases_(key)) {
        delete layout.lookup[context.normalizeHeader_(layout.headers[index])];
        layout.headers[index] = alias;
        layout.lookup[context.normalizeHeader_(alias)] = index + 1;
        context.writeInvoiceRow_(fixture.sheet, 2, layout, fixture.file, fixture.invoice);
        const original = values[index];
        assert.equal(typeof original, 'string');
        displays.set(index, original);
        values[index] = Number(original);
        assert.throws(verify, error => error.verificationDiscrepancies.some(item =>
          item.field === alias && item.actual === Number(original) && item.expected === original &&
          item.valueType === 'text' && item.tolerance === null), `${locale}: ${alias} native type`);
        values[index] = original;
        displays.set(index, 'wrong display');
        assert.throws(verify, /value verification failed/, `${locale}: ${alias} display`);
        displays.delete(index);
      }
    }
    for (let index = 0; index < layout.headers.length; index += 1) {
      const header = layout.headers[index];
      if (!context.isUnitCostHeader_(header) && !context.isConsumptionQuantityHeader_(header)) continue;
      const original = values[index];
      displays.set(index, '0.14');
      assert.doesNotThrow(verify, 'Rounded numeric display does not discard stored precision');
      for (const bad of [original + 0.000001, String(original), Infinity, NaN]) {
        values[index] = bad;
        assert.throws(verify, error => error.verificationDiscrepancies.some(discrepancy =>
          discrepancy.field === header && discrepancy.valueType === 'number' && discrepancy.tolerance === null));
      }
      values[index] = original;
      displays.delete(index);
    }
    const monetary = indexFor('consumptionCost');
    const amount = values[monetary];
    values[monetary] = amount + 0.01;
    assert.doesNotThrow(verify);
    values[monetary] = amount + 0.03;
    assert.throws(verify, error => error.verificationDiscrepancies.some(item =>
      item.valueType === 'money' && item.tolerance === 0.02));
    values[monetary] = amount;
    const dateIndex = indexFor('issueDate');
    const date = values[dateIndex];
    for (const bad of ['2026-07-16', new Date('invalid'), new Date('2026-07-17T00:00:00Z')]) {
      values[dateIndex] = bad;
      assert.throws(verify, /value verification failed/);
    }
    values[dateIndex] = date;
    const flag = layout.headers.indexOf('Custom flag');
    for (const bad of ['true', 1, false]) {
      values[flag] = bad;
      assert.throws(verify, /value verification failed/);
    }
    values[flag] = true;
    const optionalIndex = layout.headers.indexOf('PDR');
    fixture.invoice.sheet_values.find(entry => entry.header === 'PDR').value = null;
    for (const blank of ['', null, undefined]) {
      values[optionalIndex] = blank;
      assert.doesNotThrow(verify, 'Absent optional values retain blank semantics');
    }
    values[optionalIndex] = '';
    const rateIndex = layout.headers.findIndex(header => context.isUnitCostHeader_(header));
    formulas[rateIndex] = '=user_formula()';
    values[rateIndex] = 'user-owned result';
    assert.doesNotThrow(verify, 'Non-total user formulas retain their value contract');
  }
}
testInvoiceVerificationEnforcesNativeTypesAndPrecision();

function testTypedVerificationFailuresRollbackInsertReplacementAndJournal() {
  for (const mode of ['insert', 'replacement']) {
    for (const failure of ['month-type', 'rate-precision']) {
      const fixture = createInvoiceVerificationFixture('en');
      const { context, sheet, layout, invoice, file, values, formats, displays, indexFor } = fixture;
      const rateIndex = layout.headers.findIndex(header => context.isUnitCostHeader_(header));
      values[indexFor('month')] = 6;
      values[indexFor('year')] = 2025;
      values[rateIndex] = 0.3456789;
      values[layout.headers.indexOf('PDR')] = '000001';
      formats[indexFor('month')] = '00';
      formats[indexFor('year')] = '0';
      formats[rateIndex] = '0.0000000';
      const original = JSON.parse(JSON.stringify(context.captureImportedRowPayload_(sheet, 2, layout)));
      context.getAutomationConfig_ = () => ({ locale: 'en', sheet_by_supply: { Water: 'Water' } });
      context.getSpreadsheetId_ = () => 'spreadsheet-id';
      context.SpreadsheetApp.openById = () => ({
        getSheetByName: () => sheet, getUrl: () => 'https://sheets.test/id'
      });
      context.captureElectricityDashboardLayoutsForRollback_ = () => null;
      context.getSheetLayout_ = () => layout;
      context.prepareInitialServiceIdentityBootstrap_ = () => null;
      context.findSpreadsheetRowBySourceFile_ = () => mode === 'replacement' ? 2 : 0;
      context.checkpointMutationJournal_ = () => {};
      context.getInsertionRow_ = () => 2;
      context.insertBlankRowAt_ = () => {};
      context.copyRowStyleAndFormulas_ = () => {};
      context.refreshImportedSourceLink_ = () => {};
      context.refreshElectricityDashboardAfterRollback_ = () => {};
      context.deleteSheetRowAndCheckpoint_ = (_file, deleteRow) => deleteRow();
      let deleted = 0;
      sheet.deleteRow = () => { deleted += 1; };
      const write = context.writeInvoiceRow_;
      context.writeInvoiceRow_ = (...args) => {
        write(...args);
        if (failure === 'month-type') {
          values[indexFor('month')] = 6;
          displays.set(indexFor('month'), '06');
        } else {
          values[rateIndex] += 0.000001;
        }
      };
      assert.throws(() => context.importUtilityInvoiceToSheet_(file, invoice, {}),
        error => /value verification failed/.test(error.message) && !error.mutationRollbackIncomplete,
      `${mode}: ${failure}`);
      assert.equal(deleted, mode === 'insert' ? 1 : 0);
      if (mode === 'replacement') {
        assert.deepEqual(JSON.parse(JSON.stringify(context.captureImportedRowPayload_(sheet, 2, layout))), original);
      }
      // Recovery must restore the exact historical native types, precision and
      // formats from serialized snapshots, not apply fresh-import text rules.
      const journal = JSON.parse(JSON.stringify({ sheetName: 'Water', sheetRow: 2,
        sheetRowPreexisting: true, sheetOriginalRow: 2, sheetRowPayload: original }));
      values.fill('changed');
      formats.fill('@');
      displays.clear();
      context.getFileFromSourceCell_ = () => file;
      context.findSpreadsheetRowBySourceFile_ = () => 2;
      context.rollbackJournalSheetRow_(journal, file);
      assert.deepEqual(JSON.parse(JSON.stringify(context.captureImportedRowPayload_(sheet, 2, layout))), original);
      assert.equal(typeof values[indexFor('month')], 'number');
      assert.equal(typeof values[indexFor('year')], 'number');
      assert.equal(values[rateIndex], 0.3456789);
      assert.equal(values[layout.headers.indexOf('PDR')], '000001');
    }
  }
}
testTypedVerificationFailuresRollbackInsertReplacementAndJournal();

function testFormulaTotalMustReconcileWithExtraction() {
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    total: ['Cost total'],
    sourceFile: ['Source file']
  })[key] || [];
  const sheet = {
    getRange: (_row, column) => ({
      getFormulas: () => [['=SUM(A1:A1)', '=HYPERLINK("url";"text")']],
      getFormula: () => column === 2 ?
        '=HYPERLINK("https://drive.test/file-id";"text")' : '=SUM(A1:A1)',
      getDisplayValue: () => column === 2 ? 'text' : '42.55',
      getValue: () => column === 1 ? 42.55 : 'text',
      getRichTextValue: () => null
    })
  };
  const extracted = validInvoice();
  extracted.sheet_values = [];

  let error = null;
  try {
    context.verifyImportedRow_(
      sheet,
      3,
      {
        headerRow: 1,
        headers: ['Cost total', 'Source file'],
        lookup: { 'cost total': 1, 'source file': 2 }
      },
      { getUrl: () => 'https://drive.test/file-id' },
      extracted
    );
  } catch (caught) {
    error = caught;
  }
  assert.match(error.message, /formula total verification failed/);
  assert.deepEqual(JSON.parse(JSON.stringify(error.verificationDiscrepancies)), [{
    field: 'Cost total',
    expected: 14.64,
    actual: 42.55,
    valueType: 'money',
    tolerance: 0.02
  }]);
}

function testSupplementaryValuesCannotOverrideValidatedInvoiceTotal() {
  const context = loadCataloger();
  context.getHeaderAliases_ = (key) => ({
    total: ['Cost total'],
    sourceFile: ['Source file']
  })[key] || [];
  let actualTotal = 14.64;
  const sheet = {
    getRange: (_row, column, _rows, width) => {
      if (column === 1 && width === 2) {
        return { getFormulas: () => [['', '=HYPERLINK("url";"text")']] };
      }
      return {
        getValue: () => column === 1 ? actualTotal : 'text',
        getRichTextValue: () => null,
        getFormula: () => column === 2 ?
          '=HYPERLINK("https://drive.test/file-id";"text")' : '',
        getDisplayValue: () => 'text'
      };
    }
  };
  const extracted = validInvoice();
  extracted.sheet_values = [{ header: 'Cost total', value: 99 }];
  const layout = {
    headerRow: 1,
    headers: ['Cost total', 'Source file'],
    lookup: { 'cost total': 1, 'source file': 2 }
  };

  assert.doesNotThrow(() => context.verifyImportedRow_(sheet, 3, layout,
    { getUrl: () => 'https://drive.test/file-id' }, extracted));
  actualTotal = 99;
  assert.throws(() => context.verifyImportedRow_(sheet, 3, layout,
    { getUrl: () => 'https://drive.test/file-id' }, extracted),
  /Spreadsheet value verification failed/);
}

function testPlainSpreadsheetValueMismatchReportsExpectedAndObservedValues() {
  const context = loadCataloger();
  vm.runInContext(
    fs.readFileSync(path.join(projectRoot, 'locales/en.gs'), 'utf8'),
    context,
    { filename: 'locales/en.gs' }
  );
  context.getLocalization_ = () => context.getEnglishLocalization_();
  context.getHeaderAliases_ = (key) => ({
    supplier: ['Supplier'],
    sourceFile: ['Source file']
  })[key] || [];
  const sheet = {
    getRange: (_row, column) => ({
      getFormulas: () => [['', '=HYPERLINK("url";"text")']],
      getFormula: () => column === 2 ?
        '=HYPERLINK("https://drive.test/file-id";"text")' : '',
      getDisplayValue: () => column === 2 ? 'text' : 'OTHER SUPPLIER',
      getValue: () => column === 1 ? 'OTHER SUPPLIER' : 'text',
      getRichTextValue: () => null
    })
  };
  const extracted = validInvoice();
  extracted.sheet_values = [];

  let error = null;
  try {
    context.verifyImportedRow_(
      sheet,
      3,
      {
        headerRow: 1,
        headers: ['Supplier', 'Source file'],
        lookup: { supplier: 1, 'source file': 2 }
      },
      { getUrl: () => 'https://drive.test/file-id' },
      extracted
    );
  } catch (caught) {
    error = caught;
  }
  assert.match(error.message, /value verification failed/);
  assert.deepEqual(JSON.parse(JSON.stringify(error.verificationDiscrepancies)), [{
    field: 'Supplier',
    expected: extracted.supplier,
    actual: 'OTHER SUPPLIER',
    valueType: 'text',
    tolerance: null
  }]);
  const report = context.formatResult_({
    status: 'ERROR',
    extracted,
    rollbackCompleted: true,
    verificationDiscrepancies: error.verificationDiscrepancies
  });
  assert.match(report,
    /Detected discrepancy: field Supplier; expected SUPPLIER; observed OTHER SUPPLIER/);
}

function testPendingReportOutboxRetriesAndRepairsMalformedEntries() {
  const context = loadCataloger();
  const prefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.PENDING_REPORT_PREFIX',
    context
  );
  const store = {
    [`${prefix}file-id`]: JSON.stringify({ body: 'report body' })
  };
  const scriptProperties = {
    getProperties: () => ({ ...store }),
    deleteProperty: (key) => {
      delete store[key];
    }
  };
  context.PropertiesService = {
    getScriptProperties: () => scriptProperties
  };
  context.sendReportBodies_ = () => {
    throw new Error('mail unavailable');
  };

  assert.throws(() => context.flushPendingReports_(), /mail unavailable/);
  assert.equal(Object.keys(store).length, 1);

  const delivered = [];
  context.sendReportBodies_ = (bodies) => delivered.push(...bodies);
  assert.equal(context.flushPendingReports_().sent, 1);
  assert.deepEqual(delivered, ['report body']);
  assert.equal(Object.keys(store).length, 0);

  store[`${prefix}broken-id`] = '{';
  assert.equal(context.flushPendingReports_().sent, 1);
  assert.match(delivered[1], /could not be decoded/);
  assert.match(delivered[1], /broken-id/);
  assert.equal(Object.keys(store).length, 0);
}

function testPendingReportOutboxFlushesBeforeItsStorageBudget() {
  const context = loadCataloger();
  const prefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.PENDING_REPORT_PREFIX',
    context
  );
  const store = {};
  for (let index = 0; index < 35; index += 1) {
    store[`${prefix}existing-${index}`] = JSON.stringify({
      body: 'x'.repeat(7000)
    });
  }
  const scriptProperties = {
    getProperties: () => ({ ...store }),
    setProperty: (key, value) => {
      store[key] = value;
    },
    setProperties: (values) => {
      Object.assign(store, values);
    }
  };
  context.PropertiesService = {
    getScriptProperties: () => scriptProperties
  };
  context.formatResult_ = (_result, includeExtractionSnapshot) => {
    assert.equal(includeExtractionSnapshot, false);
    return 'new report';
  };
  let flushes = 0;
  context.flushPendingReports_ = () => {
    flushes += 1;
    Object.keys(store).forEach((key) => {
      if (key.startsWith(prefix)) {
        delete store[key];
      }
    });
    return { sent: 40 };
  };

  context.queuePendingReports_([{
    status: 'ERROR',
    fileUrl: 'https://drive.test/abcdefghijklmnopqrstuvwxyz123456',
    extracted: {
      ...validInvoice(),
      sheet_values: [{ value: 'x'.repeat(20000) }]
    }
  }]);

  assert.equal(flushes, 1);
  assert.ok(Object.values(store).some((value) => /new report/.test(value)));
}

function testPendingReportOutboxChunksLargeExtractionSnapshots() {
  const context = loadCataloger();
  context.getLocalization_ = () => context.getEnglishLocalization_();
  const reportPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.PENDING_REPORT_PREFIX', context
  );
  const snapshotPrefix = vm.runInContext(
    'CONFIG.PROPERTY_KEYS.PENDING_REPORT_SNAPSHOT_PREFIX', context
  );
  const correlationId = 'abcdefghijklmnopqrstuvwxyz123456';
  const extraction = {
    ...validInvoice(),
    consumption_description: 'x'.repeat(20000),
    sheet_values: [{
      header: 'Detailed reading',
      value: 'x'.repeat(9000)
    }]
  };
  const snapshot = JSON.stringify(extraction);
  assert.ok(Buffer.byteLength(snapshot, 'utf8') > 8000);
  const { store } = installScriptPropertyStore(context);

  context.queuePendingReports_([{
    status: 'ERROR',
    fileUrl: 'https://drive.test/' + correlationId,
    originalName: 'invoice.pdf',
    extracted: extraction,
    rollbackCompleted: true,
    actions: 'Automatic rollback completed.',
    problem: 'Spreadsheet verification failed.',
    recommendedAction: 'Review the recovered PDF, then retry the import.',
    supplierProfilesUrl: 'https://drive.test/supplier-profiles',
    retryUrl: 'https://script.test/retry'
  }]);

  const queued = JSON.parse(store[`${reportPrefix}${correlationId}`]);
  assert.equal(queued.body.includes(snapshot), false);
  assert.ok(Buffer.byteLength(queued.body, 'utf8') < 8000);
  assert.match(queued.body, /Field truncated; inspect the source PDF/);
  assert.match(queued.body, /Actions taken: Automatic rollback completed/);
  assert.match(queued.body, /Review the recovered PDF, then retry the import/);
  assert.match(queued.body, /Supplier profiles and proposals: https:\/\/drive\.test\/supplier-profiles/);
  assert.match(queued.body, /Retry import: https:\/\/script\.test\/retry/);
  assert.ok(queued.extractionSnapshotChunks > 1);
  const storedSnapshot = Array.from({ length: queued.extractionSnapshotChunks },
    (_, index) => store[`${snapshotPrefix}${correlationId}_` +
      `${queued.extractionSnapshotId}_${index}`]
  ).join('');
  assert.equal(storedSnapshot, snapshot);

  context.sendReportBodies_ = () => {
    throw new Error('mail unavailable');
  };
  assert.throws(() => context.flushPendingReports_(), /mail unavailable/);
  assert.ok(store[`${reportPrefix}${correlationId}`]);
  assert.ok(Object.keys(store).some((key) => key.startsWith(snapshotPrefix)));

  const delivered = [];
  context.sendReportBodies_ = (bodies) => delivered.push(...bodies);
  assert.equal(context.flushPendingReports_().sent, 1);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0], /Actions taken: Automatic rollback completed/);
  assert.match(delivered[0], /Retry import: https:\/\/script\.test\/retry/);
  assert.ok(delivered[0].endsWith('Extracted snapshot: ' + snapshot));
  assert.equal(Object.keys(store).filter((key) =>
    key.startsWith(reportPrefix) || key.startsWith(snapshotPrefix)
  ).length, 0);
  context.queuePendingReports_([{
    status: 'BLOCKED NEEDS REVIEW', fileUrl: 'https://drive.test/' + correlationId,
    originalName: 'invoice.pdf', extracted: extraction,
    actions: 'No file was imported.', problem: 'Extracted values conflict.',
    recommendedAction: 'Review the source document.'
  }]);
  const blocked = JSON.parse(store[`${reportPrefix}${correlationId}`]);
  assert.ok(blocked.extractionSnapshotChunks > 1);
  assert.equal(context.flushPendingReports_().sent, 1);
  assert.ok(delivered[1].endsWith('Extracted snapshot: ' + snapshot));
  assert.equal(Object.keys(store).filter((key) =>
    key.startsWith(reportPrefix) || key.startsWith(snapshotPrefix)
  ).length, 0);
}

function testPendingReportTruncationPreservesOperatorSection() {
  const context = loadCataloger();
  context.getLocalization_ = () => context.getEnglishLocalization_();
  const operatorSection = [
    'Actions taken: Automatic rollback completed.',
    'Issue and recommended action: Review the recovered PDF.',
    'Supplier profiles and proposals: https://drive.test/supplier-profiles',
    'Retry import: https://script.test/retry'
  ].join('\n');
  const body = 'Consumption or contributions: ' + 'x'.repeat(20000) +
    '\n' + operatorSection;

  const truncated = context.truncatePendingReportBody_(body);

  assert.ok(Buffer.byteLength(JSON.stringify({ body: truncated }), 'utf8') <= 8000);
  assert.match(truncated, /Report truncated; inspect the source PDF/);
  assert.ok(truncated.endsWith(operatorSection));
}

function testLockAndLogContracts() {
  let callbackRan = false;
  const context = loadCataloger({
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: () => '' })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => false,
        releaseLock: () => {
          throw new Error('must not release an unowned lock');
        }
      })
    }
  });
  context.logCatalogEvent_ = () => {};
  const result = context.withCatalogProcessingLock_('test', () => {
    callbackRan = true;
  });

  assert.equal(callbackRan, false);
  assert.equal(result.skipped, 'already-running');

  context.PropertiesService = {
    getScriptProperties: () => ({ getProperty: () => 'transaction-1' })
  };
  const maintenanceResult = context.withCatalogProcessingLock_(
    'test',
    () => { callbackRan = true; }
  );
  assert.equal(maintenanceResult.skipped, 'maintenance');
  assert.equal(callbackRan, false);

  let maintenanceReads = 0;
  let releasedAfterMaintenance = false;
  const racedContext = loadCataloger({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: () => {
          maintenanceReads += 1;
          return maintenanceReads > 1 ? 'transaction-1' : '';
        }
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => { releasedAfterMaintenance = true; }
      })
    }
  });
  racedContext.logCatalogEvent_ = () => {};
  const racedResult = racedContext.withCatalogProcessingLock_(
    'test',
    () => { callbackRan = true; }
  );
  assert.equal(racedResult.skipped, 'maintenance');
  assert.equal(releasedAfterMaintenance, true);
  assert.equal(callbackRan, false);
  assert.deepEqual(
    Object.keys(context.describeFileForLog_({ getId: () => 'file-id' })),
    ['fileId']
  );
}

function testProcessingLeaseAndDocumentStatus() {
  const context = loadCataloger();
  const file = {
    getId: () => 'file-id',
    getLastUpdated: () => new Date(0),
    getSize: () => 10
  };
  const state = {};
  context.markIntakeFileProcessing_(state, file);
  assert.equal(state['file-id'].status, 'PROCESSING');

  const report = validInvoice();
  report.document_type = 'Report';
  const result = context.buildSuccessResult_(
    { getUrl: () => 'https://drive.test/file-id' },
    'old.pdf',
    'new.pdf',
    { path: 'Reports' },
    report,
    ''
  );
  assert.equal(result.status, 'ARCHIVED WITHOUT IMPORT');
}

function testManualRetryProcessesSameDayErrorsOnly() {
  const context = loadCataloger();
  const file = {
    getId: () => 'file-id',
    getLastUpdated: () => new Date(0),
    getSize: () => 10
  };
  context.hasMutationJournal_ = () => false;
  context.intakeStateDate_ = () => '2026-07-17';
  const state = {
    'file-id': {
      fingerprint: '0:10',
      status: 'ERROR',
      attemptDate: '2026-07-17'
    }
  };

  assert.equal(context.shouldProcessIntakeFile_(file, state, 'daily'), false);
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'manual_retry'), true);
  state['file-id'].status = 'NEEDS REVIEW';
  assert.equal(context.shouldProcessIntakeFile_(file, state, 'manual_retry'), false);
}

function testSingleFilePreflightsTargetBeforeGlobalSideEffects() {
  const file = { getId: () => 'file-id' };
  const rootFolder = {};
  const calls = [];
  const context = loadCataloger({
    DriveApp: {
      getFolderById: () => rootFolder,
      getFileById: (fileId) => {
        calls.push('get-file:' + fileId);
        return file;
      }
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => calls.push('release-lock')
      })
    }
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root-folder-id';
  context.logCatalogEvent_ = () => {};
  context.hasMutationJournal_ = () => false;
  context.isDirectIntakePdf_ = () => false;
  context.flushPendingReports_ = () => calls.push('flush');

  assert.throws(
    () => context.processSingleIntakeFile('file-id'),
    /not a PDF located directly in the intake folder/
  );
  assert.deepEqual(calls, ['get-file:file-id', 'release-lock']);
}

function testAutomaticPreviewUsesPdfAndNormalExtractionOnly() {
  const iterator = (items) => {
    let i = 0;
    return { hasNext: () => i < items.length, next: () => items[i++] };
  };
  const root = { getId: () => 'root' };
  const archive = { getId: () => 'archive', getParents: () => iterator([root]) };
  let parents = [archive];
  const file = {
    getMimeType: () => 'application/pdf', isTrashed: () => false,
    getSize: () => 100,
    getParents: () => iterator(parents)
  };
  const context = loadCataloger({
    DriveApp: {getFolderById: () => root, getFileById: () => file}
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root';
  context.withCatalogProcessingLock_ = (_source, run) => run();
  context.loadTrustedExtractionPolicy_ = () => 'trusted-policy';
  let calls = 0;
  context.extractUtilityDataWithRepair_ = (actual, policy, deadline) => {
    assert.equal(actual, file);
    assert.equal(policy, 'trusted-policy');
    assert.ok(deadline > Date.now());
    calls++;
    return {validation: {valid: false}, aiCallCount: 3};
  };
  assert.equal(context.previewUtilityInvoiceExtraction('file').validation.valid, false);
  assert.equal(calls, 1);
  parents = [];
  assert.throws(() => context.previewUtilityInvoiceExtraction('file'), /outside/);
  assert.equal(calls, 1);
  parents = [archive];
  file.getSize = () => 40 * 1024 * 1024;
  assert.throws(() => context.previewUtilityInvoiceExtraction('file'), /size limit/);
  assert.equal(calls, 1);
}

function testSingleFileByNameResolvesExactlyOneDirectIntakePdf() {
  const file = {
    getId: () => 'file-id',
    getName: () => 'synthetic-invoice.pdf',
    getMimeType: () => 'application/pdf',
    isTrashed: () => false,
    getParents: () => ({
      hasNext: () => true,
      next: () => rootFolder
    })
  };
  const ignoredFile = {
    getId: () => 'ignored-file-id',
    getName: () => 'synthetic-invoice.pdf',
    getMimeType: () => 'text/plain',
    isTrashed: () => false,
    getParents: () => ({
      hasNext: () => true,
      next: () => rootFolder
    })
  };
  const rootFolder = { getId: () => 'root-folder-id' };
  const calls = [];
  const context = loadCataloger({
    DriveApp: {
      getFolderById: () => rootFolder
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => {}
      })
    }
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root-folder-id';
  context.isCatalogMaintenanceActive_ = () => false;
  context.logCatalogEvent_ = () => {};
  context.processSingleIntakeFileWithinLock_ = (fileId, deadlineAt) => {
    calls.push(fileId);
    assert.ok(deadlineAt > Date.now());
    return { status: 'IMPORTED' };
  };
  const files = [ignoredFile, file];
  let index = 0;
  rootFolder.getFilesByName = (name) => {
    assert.equal(name, ' synthetic-invoice.pdf ');
    return {
      hasNext: () => index < files.length,
      next: () => files[index++]
    };
  };

  assert.deepEqual(
    context.processSingleIntakeFileByName(' synthetic-invoice.pdf '),
    { status: 'IMPORTED' }
  );
  assert.deepEqual(calls, ['file-id']);
}

function testSingleFileByNameRejectsMissingOrAmbiguousMatches() {
  const rootFolder = {};
  const context = loadCataloger({
    DriveApp: {
      getFolderById: () => rootFolder
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => {}
      })
    }
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root-folder-id';
  context.isDirectIntakePdf_ = () => true;
  context.isCatalogMaintenanceActive_ = () => false;
  context.logCatalogEvent_ = () => {};

  assert.throws(
    () => context.processSingleIntakeFileByName('  '),
    /exact intake PDF filename is required/
  );

  rootFolder.getFilesByName = () => ({
    hasNext: () => false,
    next: () => { throw new Error('unexpected next'); }
  });
  assert.throws(
    () => context.processSingleIntakeFileByName('missing.pdf'),
    /No matching PDF/
  );

  const files = [
    { getId: () => 'file-one' },
    { getId: () => 'file-two' }
  ];
  let index = 0;
  rootFolder.getFilesByName = () => ({
    hasNext: () => index < files.length,
    next: () => files[index++]
  });
  assert.throws(
    () => context.processSingleIntakeFileByName('duplicate.pdf'),
    /Multiple matching PDFs/
  );
}

function testSingleFileProcessesOnlyTheValidatedTarget() {
  const file = { getId: () => 'file-id' };
  const rootFolder = {};
  const result = { status: 'IMPORTED' };
  const calls = [];
  const context = loadCataloger({
    DriveApp: {
      getFolderById: () => rootFolder,
      getFileById: () => file
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => {}
      })
    }
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root-folder-id';
  context.logCatalogEvent_ = () => {};
  context.logCatalogResult_ = () => {};
  context.hasMutationJournal_ = () => false;
  context.isDirectIntakePdf_ = () => true;
  context.flushPendingReports_ = () => calls.push('flush');
  context.listDirectIntakePdfs_ = () => {
    throw new Error('single-file processing must not scan intake');
  };
  context.loadDriveAgentsPolicy_ = () => 'policy';
  context.loadIntakeFileState_ = () => ({});
  context.markIntakeFileProcessing_ = () => {};
  context.saveIntakeFileState_ = () => {};
  context.processIntakeFile_ = (candidate) => {
    assert.equal(candidate, file);
    calls.push('process');
    return result;
  };
  context.persistCatalogResult_ = () => {};
  context.finalizeCatalogResults_ = () => {};

  assert.equal(context.processSingleIntakeFile('file-id'), result);
  assert.deepEqual(calls, ['flush', 'process']);
  context.loadIntakeFileState_ = () => ({ 'file-id': { noPaidFallback: true } });
  assert.throws(() => context.processSingleIntakeFile('file-id'), /no-paid-fallback entry point/);
  assert.deepEqual(calls, ['flush', 'process', 'flush']);
}

function testSingleFilePersistsWhenOperatorLinksFail() {
  const file = { getId: () => 'file-id' };
  const rootFolder = {};
  const result = { status: 'IMPORTED' };
  const calls = [];
  const linkFailureEvents = [];
  const context = loadCataloger({
    DriveApp: {
      getFolderById: () => rootFolder,
      getFileById: () => file
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} })
    }
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root-folder-id';
  context.logCatalogEvent_ = (event, details) => {
    if (event === 'catalog-operator-links-failed') {
      linkFailureEvents.push(details);
    }
  };
  context.describeFileForLog_ = () => ({ fileId: 'file-id' });
  context.logCatalogResult_ = (candidate, actual) => {
    assert.equal(candidate, file);
    assert.equal(actual, result);
    calls.push('log-result');
  };
  context.hasMutationJournal_ = () => false;
  context.isDirectIntakePdf_ = () => true;
  context.flushPendingReports_ = () => calls.push('flush');
  context.loadDriveAgentsPolicy_ = () => 'policy';
  context.loadIntakeFileState_ = () => ({ state: 'initial' });
  context.markIntakeFileProcessing_ = () => {};
  context.saveIntakeFileState_ = () => {};
  context.processIntakeFile_ = () => {
    calls.push('process');
    return result;
  };
  context.addOperatorLinksToResult_ = () => {
    calls.push('links');
    throw new Error('profile lookup unavailable');
  };
  context.persistCatalogResult_ = (_state, candidate, folder, actual) => {
    assert.equal(candidate, file);
    assert.equal(folder, rootFolder);
    assert.equal(actual, result);
    calls.push('persist');
  };
  context.finalizeCatalogResults_ = (_state, results) => {
    assert.equal(results.length, 1);
    assert.equal(results[0], result);
    calls.push('finalize');
  };

  assert.equal(context.processSingleIntakeFile('file-id'), result);
  assert.deepEqual(calls, [
    'flush', 'process', 'links', 'persist', 'log-result', 'finalize'
  ]);
  assert.equal(linkFailureEvents.length, 1);
  assert.equal(linkFailureEvents[0].fileId, 'file-id');
  assert.equal(linkFailureEvents[0].reason, 'profile lookup unavailable');
}

function testSingleFileRecoversOnlyTargetJournal() {
  const file = { getId: () => 'file-id' };
  const rootFolder = {};
  const calls = [];
  let hasJournal = true;
  const context = loadCataloger({
    DriveApp: {
      getFolderById: () => rootFolder,
      getFileById: () => file
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} })
    }
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root-folder-id';
  context.hasMutationJournal_ = () => hasJournal;
  context.recoverMutationJournalForFile_ = (folder, fileId) => {
    assert.equal(folder, rootFolder);
    assert.equal(fileId, 'file-id');
    calls.push('recover:file-id');
    hasJournal = false;
  };
  context.isDirectIntakePdf_ = () => true;
  context.flushPendingReports_ = () => {};
  context.loadDriveAgentsPolicy_ = () => 'policy';
  context.logCatalogEvent_ = () => {};
  context.logCatalogResult_ = () => {};
  context.loadIntakeFileState_ = () => ({});
  context.markIntakeFileProcessing_ = () => {};
  context.saveIntakeFileState_ = () => {};
  context.processIntakeFile_ = () => ({ status: 'IMPORTED' });
  context.persistCatalogResult_ = () => {};
  context.finalizeCatalogResults_ = () => {};

  context.processSingleIntakeFile('file-id');
  assert.deepEqual(calls, ['recover:file-id']);
}

function testSingleFileStopsWhenTargetJournalRemains() {
  const calls = [];
  const context = loadCataloger({
    DriveApp: {
      getFolderById: () => ({}),
      getFileById: () => {
        calls.push('get-file');
        throw new Error('unavailable');
      }
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} })
    }
  });
  context.assertCatalogConfiguration_ = () => {};
  context.getRootFolderId_ = () => 'root-folder-id';
  context.logCatalogEvent_ = () => {};
  context.hasMutationJournal_ = () => true;
  context.recoverMutationJournalForFile_ = () => calls.push('recover');

  assert.throws(
    () => context.processSingleIntakeFile('file-id'),
    /unresolved mutation journal/
  );
  assert.deepEqual(calls, ['recover']);
}

testFormulaLikeTextIsWrittenLiterally();
testManagedSupplierProfileWorkspaceIdentityIsRequired();
testSupplierProfilesAreOmittedWithoutWorkspaceState();
testSupplierProfilesSkipStateLookupForMinimalRootAdapter();
testSupplierProfileWorkspaceRejectsIncompleteState();
testSupplierProfileWorkspaceRejectsSameNamedReplacement();
testSupplierProfileWorkspaceRejectsUnavailableRecordedRoot();
testSupplierProfileContextLimitIncludesRenderedMetadata();
testSupplierProfilesRejectDuplicateMetadataSuppliersAcrossFolders();
testExtractionSchemaAndCalendarValidation();
testServiceIdentityMatchesNormalizedHolderAndAddress();
testServiceIdentityAcceptsConfiguredProvinceQualifier();
testServiceIdentityIgnoresHonorificPrefix();
testServiceAddressIdentityEnforcementDefaultsAndCanBeSet();
testServiceAddressIdentityCanBeTemporarilyDisabled();
testFirstInvoiceCanEstablishMissingServiceIdentity();
testFirstInvoiceRequiresManagedServiceIdentityMetadata();
testFirstInvoiceCannotReplaceFormulaBackedIdentityControls();
testLegacyHeaderRowWithoutControlsRemainsFailClosed();
testInvoiceFrequencyInferenceUsesPeriodAndHistory();
testResolvedFrequencyReconcilesOnlyStaleMissingDiagnostics();
testConfiguredSecondaryAbsenceRequiresStructuredEligibilityAndReconciliation();
testFrequencySentinelsRemainUnresolvedUntilCadenceIsUsable();
testServiceIdentityAcceptsComponentAndEvidencePermutations();
testServiceIdentityRejectsExtractedStreetPrefix();
testServiceIdentityRejectsExtractedComponentSuffix();
testServiceIdentityRejectsWrongAddressAndMissingBaseline();
testServiceIdentityRejectsCityMatchedByStreetTokens();
testServiceIdentityRejectsOverlappingRepeatedEvidenceComponents();
testServiceIdentityRejectsUncorroboratedAddressEvidence();
testServiceIdentityRejectsCivicNumberAmbiguity();
testServiceIdentityRejectsMissingAddressComponents();
testEnglishLocaleAcceptsItalianOptionalCustomerNumberProblem();
testSupplierDefaultsUseRuntimeTargetHeaders();
testPendingDashboardRefreshRetriesWithoutProcessingPdfs();
testScheduledCatalogRunRetriesDashboardBeforeScanning();
testExtractionInfersMissingFrequencyBeforeValidation();
testExtractionRepairLoopUsesStructuredFeedbackAndStopsWhenValid();
testValidationPipelinePreservesBootstrapEligibility();
testExtractionRepairLoopUsesAtMostThreeAiCallsWithHistory();
testExtractionRepairLoopDoesNotRetryNonRepairableState();
testExtractionRepairLoopRetriesInvalidStructuredOutput();
testExtractionRepairLoopDefersWhenSharedRuntimeBudgetIsLow();
testExtractionRepairLoopPreservesNormalizationSnapshot();
testExtractionRepairLoopPreservesLastValidExtractionAfterMalformedRepair();
testGeminiEmptyStopResponseIsRepairableOutput();
testExtractionRepairLoopExhaustsMalformedOutputs();
testExtractionRepairLoopTracksChangingFeedback();
testModelNormalizationFailureIsRepairable();
testExtractionValidationPipelineStopsAtTheFailingBoundary();
testExhaustedExtractionRepairDoesNotStartMutations();
testExtractionRepairPromptRequiresCompleteReplacementWithMemory();
testSupplierDefaultsNormalizeConfiguredIdentities();
testAmbiguousAddressRulesFailClosed();
testHiddenPdfsAreExcludedFromIntake();
testDeveloperApiKeyUsesHeader();
testProviderReasoningPayloadPreservesExplicitModelCapabilities();
testConfigureGeminiModelUpdatesTheSharedRuntimeModel();
testEnergygasCanonicalSpellingMigrationUpdatesConfigReferences();
testVertexFlashLiteUsesSupportedThinkingLevel();
testVertexCostEstimateDoesNotReusePricingForGeminiLatest();
testGeminiLatestUsageTelemetryOmitsUnpricedEstimate();
testIncompleteGeminiResponseReportsFinishReason();
testGeminiResponseWithoutFinishReasonFailsClosed();
testDepletedPrepaymentCreditsSwitchToVertexForOneHour();
testFormerDefaultPinsSurviveFallbackAndCooldown();
testRepairContextSurvivesAutomaticVertexFallback();
testEmailReportIncludesSoftwareVersion();
testPostExtractionSpreadsheetErrorReportPreservesDiagnostics();
testFailedFirstImportRestoresServiceIdentityControls();
testPreExtractionErrorReportKeepsDataUnavailable();
testErrorResultMarksRetainedDestinationFoldersAsIncomplete();
testDestinationFolderCreationCheckpointsEachCreatedPath();
testTerminalQuotaClassificationAndPaidRouting();
testGeminiHighDemandUsesDurableBackoffBeforeVertexFallback();
testGeminiIncompleteResponseFallsBackBeforeRepairAttempt();
testGeminiIncompleteModelChainUsesDurableRetryWithoutVertexFallback();
testGeminiModelSpecific429FallsBackToNextModel();
testGeminiTransientResponseFallsBackBeforeTerminalError();
testGeminiNetworkFailureResumesWithFreshModelExecution();
testGeminiTransientModelChainUsesDurableRetryWithoutVertexFallback();
testGeminiModelChainReservesTimeToPersistDeferredState();
testGeminiPartialModelChainResumesBeforeVertexFallback();
testGeminiModelQuotaMovesToNextKnownFlashModel();
testGeminiHighDemandDeferredStateIsDueOnlyAndDoesNotQueueReports();
testScheduledGeminiOverloadRetryUsesDueIdsAndResetsChangedFiles();
testScheduledGeminiOverloadRetryDoesNotStartWhenRuntimeIsExhausted();
testChangedPdfDoesNotInheritGeminiRetryRound();
testScheduledGeminiOverloadRetryAddsOperatorLinksToTerminalResult();
testStructuredFileLogsContainOnlyOpaqueId();
testReportFieldsCannotInjectExtraLines();
testDashboardRefreshWarningIsReported();
testPromptKeepsHeadersScopedBySupply();
testHeadersAreCollectedPerSupply();
testDuplicateNormalizedSheetHeadersAreRejected();
testSheetLayoutAcceptsPendingLocaleAliases();
testSheetLayoutAcceptsInstallerControlRowShiftAtBoundary();
testSheetLayoutAcceptsHeaderAtRowTen();
testMutationRecoveryStages();
testMutationJournalCapturesValidatedReportingContextBeforeMutations();
testMutationJournalPersistsFailureStageAtProcessingCheckpoints();
testMutationJournalChunksLargeValidatedExtractionSnapshots();
testMutationRecoveryPersistsDeletedRowWithFallbackCheckpoint();
testMutationRecoveryRestoresInitialServiceIdentity();
testMutationRecoveryReportsUnavailableFileOnce();
testRuntimeExhaustionPersistsOperatorLinks();
testTargetMutationJournalRecoveryLeavesUnrelatedJournalUntouched();
testRecoveryMarksUnmarkedRowsAsIncomplete();
testAccessibleRecoveryFailureRequiresManualReview();
testFormulaAndStyleCopySources();
testExistingFormulaCellsAreNotOverwrittenDuringReimport();
testDetailedCostSheetValuesOverrideBroadReconciliationValues();
testSupplementarySheetValuesCannotOverrideLiteralCanonicalFields();
testVerifyImportedRowKeepsExtractedIdentityAgainstSheetValues();
testMissingRowFormulaDoesNotUnprotectTemplateColumn();
testSourceHyperlinkFormulaIsPreserved();
testExistingInvoicePayloadRestoresAndRepositions();
testExistingInvoiceRollbackRestoresNumberFormatAfterFailedReplacement();
testFirstInvoiceImportEstablishesServiceIdentityControls();
testCorrectedInvoiceMovesImmediatelyBeforeNewerInvoice();
testCorrectedInvoiceAppendsWithoutBlankRow();
testInsertedInvoiceDeleteFailureBeforeMarkerPreservesJournalState();
testInsertedInvoiceDeleteFailureAfterMarkerPreservesJournalState();
testExpectedBootstrapChangeAbortsBeforeRowInsertion();
testExpectedBootstrapChangeAbortsBeforeExistingRowReplacement();
testBootstrapBoundaryRejectsNewRowsBeforeInsertion();
testInsertedInvoiceRetainsRowWhenDashboardRefreshWarns();
testDashboardRollbackForcesRegeneration();
testRowDeletionIsJournaledBeforeDashboardRollback();
testOuterRollbackUsesFullJournalFallbackCheckpoint();
testOuterRollbackDoesNotCheckpointMissingRowLocation();
testMutationJournalPayloadUsesSeparateChunks();
testBuildSpreadsheetHyperlinkFormulaEscapesValues();
testDrivePathLabelIsRelativeToConfiguredRoot();
testSpreadsheetFormulaArgumentSeparatorFollowsLocale();
testReferenceMonthVerificationRequiresLiteralPaddedText();
testFormulaTotalMustReconcileWithExtraction();
testSupplementaryValuesCannotOverrideValidatedInvoiceTotal();
testPlainSpreadsheetValueMismatchReportsExpectedAndObservedValues();
testPendingReportOutboxRetriesAndRepairsMalformedEntries();
testPendingReportOutboxFlushesBeforeItsStorageBudget();
testPendingReportOutboxChunksLargeExtractionSnapshots();
testPendingReportTruncationPreservesOperatorSection();
testLockAndLogContracts();
testProcessingLeaseAndDocumentStatus();
testManualRetryProcessesSameDayErrorsOnly();
testSingleFilePreflightsTargetBeforeGlobalSideEffects();
testSingleFileByNameResolvesExactlyOneDirectIntakePdf();
testAutomaticPreviewUsesPdfAndNormalExtractionOnly();
testRepeatedCareOfHolderIdentity();
testSingleFileByNameRejectsMissingOrAmbiguousMatches();
testSingleFileProcessesOnlyTheValidatedTarget();
testSingleFilePersistsWhenOperatorLinksFail();
testSingleFileRecoversOnlyTargetJournal();
testSingleFileStopsWhenTargetJournalRemains();

function testQuadrimestralCadenceAndConfiguredEvidence() {
  const context = loadCataloger();
  context.getHistoricalInvoiceFrequencyEvidence_ = () => ({ state: 'consensus', frequency: 'four_monthly' });
  context.getConfiguredInvoiceFrequency_ = () => 'four_monthly';
  const invoice = { ...validInvoice(), frequency: '', frequency_source_evidence: null,
    period_start: '2026-05-01', period_end: '2026-08-31', problems: [] };
  context.inferInvoiceFrequency_(invoice);
  assert.equal(invoice.frequency, 'four_monthly');
  assert.equal(invoice.problems.length, 0);
  assert.equal(context.inferFrequencyFromPeriod_({billing_cycle_kind:'ordinary', period_start: '2026-05-16', period_end: '2026-09-15'}), 'four_monthly');
  for (const value of ['quadrimestrale', 'every 4 months', 'every four months', 'four_monthly']) {
    assert.equal(context.normalizeInferredFrequency_(value), 'four_monthly');
  }
  context.getLocalization_ = () => ({frequencyLabels: {four_monthly: 'quadrimestrale'}});
  assert.equal(context.localizeInvoiceFrequency_(invoice.frequency), 'quadrimestrale');
  assert.equal(context.inferFrequencyFromPeriod_({...invoice, billing_cycle_kind:'adjustment'}), '');
  assert.equal(context.inferFrequencyFromPeriod_({...invoice, billing_cycle_kind:'unknown'}), '');
  context.getConfiguredInvoiceFrequency_ = () => 'quarterly';
  const conflict = {...invoice, frequency:'', problems:[]};
  context.inferInvoiceFrequency_(conflict);
  assert.equal(conflict.frequency, '');
  assert.match(conflict.problems.join(' '), /conflicting/);
  const printed = {...invoice, frequency:'four_monthly', frequency_source_evidence:'printed', problems:[]};
  context.inferInvoiceFrequency_(printed);
  assert.equal(printed.frequency, '');
  assert.match(printed.problems.join(' '), /conflicting/);
}

function testAccessoryRepairAdmissionAndEssentialVetoes() {
  const context = loadCataloger();
  context.getLocalization_ = () => ({invoiceReconciliation: {}, headerAliases: {}, subscriberIdentifierProblemPatterns:{}});
  context.validateServiceIdentityForInvoice_ = () => ({valid:true});
  context.validateTargetSheetValues_ = () => ({valid:true});
  context.logCatalogEvent_ = () => {};
  context.buildInvoiceRepairSupplyContext_ = () => ({state:'available', previousInvoices:[{Frequency:'four_monthly'}]});
  const contexts = [];
  const deadline = Date.now() + 120000;
  const message = 'Billing frequency could not be established from the billed period or prior invoices.';
  context.extractUtilityData_ = (_file, _policy, repair, _retry, observedDeadline) => {
    assert.equal(observedDeadline, deadline);
    contexts.push(repair);
    return {...validInvoice(), frequency:'', problems:[message]};
  };
  const result = context.extractUtilityDataWithRepair_({getId:()=> 'current'}, 'policy', deadline);
  assert.equal(result.aiCallCount, 3);
  assert.equal(result.validation.valid, true);
  assert.equal(result.extracted.review_issues[0].fields[0], 'frequency');
  assert.equal(contexts[1].supplyContext.previousInvoices.length, 1);
  assert.equal(contexts[2].history.length, 2);
  const badMoney = {...validInvoice(), frequency:'', problems:[message], total:99};
  assert.equal(context.validateExtractedUtilityDataForImport_(badMoney,{acceptAccessory:true}).code,
    'monetary_reconciliation_mismatch');
  context.validateServiceIdentityForInvoice_ = () => context.invalidExtraction_('wrong holder', '',
    {code:'service_identity_mismatch', repairable:true});
  assert.equal(context.validateExtractedUtilityDataForImport_({...validInvoice(),problems:[message]},
    {acceptAccessory:true}).code, 'service_identity_mismatch');
  context.validateServiceIdentityForInvoice_ = () => ({valid:true});
  for (const unknown of ['VAT is unreadable.', 'Frequency evidence is ambiguous.']) {
    assert.equal(context.validateExtractedUtilityDataForImport_({...validInvoice(), problems:[unknown]},
      {acceptAccessory:true}).valid, false);
  }
}

function testStructuredAccessoryFieldsCannotAuthorizeCriticalValues() {
  const context = loadCataloger();
  const message = 'Unit of measure is unreadable.';
  const extracted = {...validInvoice(), problems:[message], configured_secondary_headers:['Unit of measure'],
    problem_details:[{code:'unreadable',fields:['Unit of measure'],message}],
    sheet_values:[{header:'Unit of measure',value:'guessed'}]};
  context.validateInvoiceProblemDetails_(extracted);
  assert.equal(context.classifyAccessoryInvoiceProblem_(message, extracted).fields[0], 'Unit of measure');
  context.getHeaderAliases_ = () => [];
  context.blankAccessoryInvoiceValues_(extracted);
  assert.equal(extracted.sheet_values[0].value, null);
  for (const field of ['vat', 'Costo unitario', 'Invoice number', 'Source file', 'Unconfigured']) {
    const candidate = {...extracted, problem_details:[{code:'unreadable',fields:[field],message}]};
    assert.equal(context.classifyAccessoryInvoiceProblem_(message, candidate), null, field);
  }
  for (const field of ['Period start', 'Period end', 'Reference year', 'Reference month',
    'Destination', 'Drive destination', 'Unrecognized metadata']) {
    const message = `${field} is conflicting.`;
    const candidate = {...extracted, problems:[message], configured_secondary_headers:[field],
      sheet_values:[{header:field,value:null}],
      problem_details:[{code:'conflicting',fields:[field],message}]};
    assert.equal(context.classifyAccessoryInvoiceProblem_(message,candidate),null,field);
    assert.equal(context.validateExtraction_(candidate,{allowAccessory:true}).valid,false,field);
  }
  const bundled = 'Unit of measure is unreadable. VAT is inconsistent.';
  assert.equal(context.classifyAccessoryInvoiceProblem_(bundled, {...extracted,
    problems:[bundled], problem_details:[{code:'unreadable',fields:['Unit of measure'],message:bundled}]}), null);
  assert.throws(()=>context.validateInvoiceProblemDetails_({...extracted,
    problem_details:[{code:'safe',fields:['Unit of measure'],message}]}), /invalid issue/);
  const duplicate = {...extracted, problem_details:[...extracted.problem_details,...extracted.problem_details]};
  assert.equal(context.classifyAccessoryInvoiceProblem_(message, duplicate), null);
}

function testVerifiedHistoryIsRecentIndependentAndExcludesReviewRows() {
  const context = loadCataloger();
  const properties = {};
  const headers = ['Supplier','Frequency','Issue date','Invoice number','Account holder','Service address',
    'Source file','VAT','Total','Total costs (excl. VAT)'];
  const lookup = Object.fromEntries(headers.map((h,i)=>[context.normalizeHeader_(h),i+1]));
  const rows = Array.from({length:8},(_,i)=>['SUPPLIER','quadrimestrale',`2026-0${i+1}-01`,
    `INV-${i+1}`,'Avery North','Cedar Meridian Boulevard 125 Rivermouth',`source-${i}`,2,12,10]);
  const sheet = { getLastRow:()=>10, getRange:(row,col,count)=>({row,col,
    getFormulas:()=>[headers.map(()=> '')], getValues:()=>rows}) };
  context.getAutomationConfig_ = () => ({sheet_by_supply:{Water:'Water'}});
  context.getSpreadsheetId_ = () => 'spreadsheet';
  context.SpreadsheetApp.openById = () => ({getSheetByName:()=>sheet});
  context.getSheetLayout_ = () => ({headerRow:2,headers,lookup});
  context.getServiceIdentityControls_ = () => ({account_holder:'Avery North',service_address:'Cedar Meridian Boulevard 125 Rivermouth'});
  context.getHeaderAliases_ = key => ({supplier:['Supplier'],frequency:['Frequency'],issueDate:['Issue date'],
    identifier:['Invoice number'],accountHolder:['Account holder'],serviceAddress:['Service address'],
    sourceFile:['Source file'],vat:['VAT'],total:['Total'],netCosts:['Total costs (excl. VAT)']}[key]||[]);
  context.supplierIdentitiesMatch_ = (a,b)=>a===b;
  context.getRootFolderId_ = () => 'root';
  context.DriveApp = {getFolderById:()=>({getId:()=> 'root'})};
  context.getFileFromSourceCell_ = cell => ({getId:()=> `source-${cell.row-3}`,isTrashed:()=>false});
  context.isFileInFolder_ = file => file.getId()==='source-4';
  context.hasMutationJournal_ = id => id==='source-3';
  context.PropertiesService = {getScriptProperties:()=>({getProperty:k=>properties[k]||''})};
  for(let i=0;i<8;i+=1) properties[`INVOICE_REVIEW_OUTCOME_source-${i}`]='IMPORTED';
  properties['INVOICE_REVIEW_OUTCOME_source-5'] = 'IMPORTED WITH WARNINGS';
  properties['INVOICE_REVIEW_OUTCOME_source-6'] = 'IMPORTED NEEDS REVIEW';
  const invoice = {...validInvoice(), issue_date:'2026-10-01',original_file_id:'source-7',
    address_evidence:'Cedar Meridian Boulevard 125 Rivermouth'};
  const result = context.buildInvoiceRepairSupplyContext_(invoice,Date.now()+120000);
  assert.equal(result.state,'available');
  assert.deepEqual(Array.from(result.previousInvoices, r=>r['Invoice number']), ['INV-6','INV-3','INV-2']);
  assert.equal(result.columns.length,headers.length);
  delete properties['INVOICE_REVIEW_OUTCOME_source-5'];
  const legacy = context.buildInvoiceRepairSupplyContext_(invoice,Date.now()+120000);
  assert.equal(legacy.previousInvoices.some(row=>row['Invoice number']==='INV-6'),false);
  properties['INVOICE_REVIEW_OUTCOME_source-5']='IMPORTED';
  rows[5][8]=99; // invalid monetary readback removes the newest candidate
  const revised = context.buildInvoiceRepairSupplyContext_(invoice,Date.now()+120000);
  assert.deepEqual(Array.from(revised.previousInvoices, r=>r['Invoice number']), ['INV-3','INV-2','INV-1']);
  const bounded = context.buildInvoiceRepairSupplyContext_(invoice,Date.now());
  assert.equal(bounded.state,'history-budget-limited');
  assert.equal(bounded.previousInvoices.length,0);
  // Rejected legacy candidates consume the scan cap too, so repair can proceed.
  rows.length = 0;
  for (const key of Object.keys(properties)) delete properties[key];
  for (let i = 0; i < 200; i += 1) {
    rows.push(['SUPPLIER','quadrimestrale','2025-01-01',`LEGACY-${i}`,
      'Avery North','Cedar Meridian Boulevard 125 Rivermouth',`source-${i}`,2,12,10]);
  }
  sheet.getLastRow = () => rows.length + 2;
  let sourceReads = 0;
  context.getFileFromSourceCell_ = cell => {
    sourceReads += 1;
    return {getId:()=> `source-${cell.row-3}`,isTrashed:()=>false};
  };
  const candidateLimit = vm.runInContext('CONFIG.EXTRACTION_HISTORY_MAX_CANDIDATES',context);
  const legacyBound = context.buildInvoiceRepairSupplyContext_(invoice,Date.now()+120000);
  assert.equal(legacyBound.state,'history-candidate-limited');
  assert.equal(legacyBound.previousInvoices.length,0);
  assert.equal(sourceReads,candidateLimit);
  properties['INVOICE_REVIEW_OUTCOME_source-0']='IMPORTED';
  properties['INVOICE_REVIEW_OUTCOME_source-1']='IMPORTED';
  sourceReads = 0;
  const partial = context.buildInvoiceRepairSupplyContext_(invoice,Date.now()+120000);
  assert.equal(partial.state,'history-candidate-limited');
  assert.equal(partial.previousInvoices.length,2);
  assert.equal(sourceReads,candidateLimit);
  const withoutPeriod={...invoice,frequency:'',frequency_source_evidence:null,
    period_start:null,period_end:null,problems:[]};
  const evidence=context.getHistoricalInvoiceFrequencyEvidence_(withoutPeriod,Date.now()+120000);
  assert.equal(evidence.state,'unavailable');
  assert.equal(evidence.frequency,'');
  context.inferInvoiceFrequency_(withoutPeriod,Date.now()+120000);
  assert.equal(withoutPeriod.frequency,'');
  assert.match(withoutPeriod.problems.join(' '),/could not be corroborated/);
  const ordinary={...invoice,frequency:'',frequency_source_evidence:null,problems:[]};
  context.inferInvoiceFrequency_(ordinary,Date.now()+120000);
  assert.equal(ordinary.frequency,'monthly');
  assert.equal(ordinary.problems.length,0);
  // The same two verified rows can corroborate cadence after a complete scan.
  rows.length=candidateLimit;
  const complete=context.getHistoricalInvoiceFrequencyEvidence_(withoutPeriod,Date.now()+120000);
  assert.equal(complete.state,'consensus');
  assert.equal(complete.frequency,'four_monthly');
  context.buildInvoiceRepairSupplyContext_=()=>({state:'history-budget-limited',
    previousInvoices:partial.previousInvoices});
  assert.equal(context.getHistoricalInvoiceFrequencyEvidence_(withoutPeriod).state,'unavailable');
}

function testImportedReviewReportPersistenceAndNoScheduledRetry() {
  const context = loadCataloger();
  const {store} = installScriptPropertyStore(context);
  const file={getId:()=> 'review-file',getName:()=> 'invoice.pdf',getUrl:()=> 'https://drive.test/review-file',
    getLastUpdated:()=>new Date(1000),getSize:()=>10};
  const extracted={...validInvoice(),review_issues:[{code:'missing',fields:['frequency'],message:'Cadence unresolved'}]};
  const result=context.buildSuccessResult_(file,'invoice.pdf','assigned.pdf',{path:'Water/2026'},extracted,
    'https://sheets.test/#gid=1&range=A3');
  assert.equal(result.status,'IMPORTED NEEDS REVIEW');
  assert.equal(result.warnings[0].field,'frequency');
  context.getLocalization_ = () => context.getEnglishLocalization_();
  const body=context.formatResult_(result);
  assert.match(body,/IMPORTED — NEEDS REVIEW/);
  assert.match(body,/Cadence unresolved/);
  assert.match(body,/range=A3/);
  context.isDirectIntakePdf_=()=>true;
  context.queuePendingReports_=()=>{};
  context.hasMutationJournal_=()=>false;
  context.getScriptProperty_=()=>'';
  context.persistCatalogResult_({},file,{},result);
  assert.equal(store['INVOICE_REVIEW_OUTCOME_review-file'],'IMPORTED NEEDS REVIEW');
  const state={};context.recordIntakeFileOutcome_(state,file,result);
  for(const trigger of ['daily','manual_retry','event']) {
    assert.equal(context.shouldProcessIntakeFile_(file,state,trigger),false,trigger);
  }
}

testQuadrimestralCadenceAndConfiguredEvidence();
testAccessoryRepairAdmissionAndEssentialVetoes();
testStructuredAccessoryFieldsCannotAuthorizeCriticalValues();
testVerifiedHistoryIsRecentIndependentAndExcludesReviewRows();
testImportedReviewReportPersistenceAndNoScheduledRetry();

function testQuadrimestralSheetWriteAndVerification() {
  for (const locale of ['en', 'it']) {
    const f = createInvoiceVerificationFixture(locale);
    f.invoice.frequency = 'four_monthly';
    f.context.writeInvoiceRow_(f.sheet, 2, f.layout, f.file, f.invoice);
    const index = f.indexFor('frequency');
    const expected = locale === 'it' ? 'quadrimestrale' : 'every four months';
    assert.equal(f.values[index], expected);
    assert.equal(typeof f.values[index], 'string');
    assert.doesNotThrow(f.verify);
    f.displays.set(index, 'quarterly');
    assert.throws(f.verify, /verification failed/);
    f.displays.set(index, expected);
    f.values[index] = 4;
    assert.throws(f.verify, /verification failed/);
  }
  const context = loadCataloger();
  const invoice = {...validInvoice(),frequency:'',frequency_source_evidence:null};
  delete invoice.billing_cycle_kind;
  assert.equal(context.inferFrequencyFromPeriod_(invoice),'');
  assert.equal(context.buildExtractionResponseSchema_().required.includes('billing_cycle_kind'),true);
}

testQuadrimestralSheetWriteAndVerification();

function testHistoricalVerificationRequiresSourceAndRowProof() {
  const context = loadCataloger();
  const properties = {};
  const file = {getId:()=> 'legacy'};
  context.assertCatalogConfiguration_ = () => {};
  context.withCatalogProcessingLock_ = (_kind, callback) => callback();
  context.getRootFolderId_ = () => 'root';
  context.DriveApp = {getFolderById:()=>({}),getFileById:()=>file};
  context.PropertiesService = {getScriptProperties:()=>({getProperty:k=>properties[k]||'',
    getProperties:()=>({...properties}),deleteProperty:k=>{delete properties[k];},
    setProperty:(k,v)=>{properties[k]=v;}})};
  context.isFileInFolder_ = () => false;
  context.hasMutationJournal_ = () => false;
  context.previewUtilityInvoiceExtractionWithinLock_ = () => ({validation:{valid:true},
    extracted:validInvoice(),aiCallCount:1});
  context.sha256ForFile_ = () => 'hash';
  context.findDuplicate_ = () => ({status:'duplicate',file,sheet:{sheet:{},row:3}});
  context.getSheetLayout_ = () => ({});
  let verified = false;
  context.verifyImportedRow_ = () => {verified=true;};
  assert.equal(context.verifyHistoricalInvoiceForRepair('legacy').status,'VERIFIED');
  assert.equal(verified,true);
  assert.equal(properties.INVOICE_REVIEW_OUTCOME_legacy,'IMPORTED');
  delete properties.INVOICE_REVIEW_OUTCOME_legacy;
  context.verifyImportedRow_ = () => {throw new Error('readback mismatch');};
  assert.throws(()=>context.verifyHistoricalInvoiceForRepair('legacy'),/readback mismatch/);
  assert.equal(properties.INVOICE_REVIEW_OUTCOME_legacy,undefined);
  properties.INVOICE_REVIEW_OUTCOME_legacy='IMPORTED NEEDS REVIEW';
  assert.throws(()=>context.verifyHistoricalInvoiceForRepair('legacy'),/pending review/);
  delete properties.INVOICE_REVIEW_OUTCOME_legacy;
  context.findDuplicate_ = () => ({status:'conflict'});
  assert.throws(()=>context.verifyHistoricalInvoiceForRepair('legacy'),/exactly one/);
  assert.equal(properties.INVOICE_REVIEW_OUTCOME_legacy,undefined);
}
testHistoricalVerificationRequiresSourceAndRowProof();

function createReviewImportLifecycleFixture() {
  const f = createInvoiceVerificationFixture('en');
  const {context,sheet,layout,values,formulas} = f;
  values.fill(''); formulas.fill('');
  let inserted=false;
  let name='invoice.pdf';
  let parentId='root';
  const id='review-lifecycle-source-1234567890';
  const iterator = list => {let n=0;return {hasNext:()=>n<list.length,next:()=>list[n++]};};
  const root={getId:()=> 'root'};
  const destination={getId:()=> 'archive',getFilesByName:()=>iterator([])};
  const file={getId:()=>id,getUrl:()=>`https://drive.test/${id}`,getName:()=>name,
    getMimeType:()=> 'application/pdf',isTrashed:()=>false,getSize:()=>10,getLastUpdated:()=>new Date(1000),
    setName:v=>{name=v;},moveTo:folder=>{parentId=folder.getId();},
    getParents:()=>iterator([{getId:()=>parentId}])};
  sheet.getLastRow=()=>inserted?2:1;
  sheet.insertRowBefore=()=>{inserted=true;};
  sheet.insertRowsBefore=()=>{inserted=true;};
  sheet.insertRowsAfter=()=>{inserted=true;};
  sheet.getMaxRows=()=>100;
  sheet.deleteRow=()=>{inserted=false;values.fill('');formulas.fill('');};
  const spreadsheet={getSheetByName:()=>sheet,getUrl:()=> 'https://sheets.test/lifecycle',
    getSpreadsheetTimeZone:()=> 'Etc/UTC'};
  context.SpreadsheetApp.openById=()=>spreadsheet;
  context.DriveApp={getFileById:()=>file};
  context.getAutomationConfig_=()=>({locale:'en',sheet_by_supply:{Water:'Water',Electricity:'Electricity'}});
  context.getSpreadsheetId_=()=> 'spreadsheet';
  context.getRootFolderId_=()=> 'root';
  context.getSheetLayout_=()=>layout;
  context.getServiceIdentityControls_=()=>({account_holder:f.invoice.account_holder,
    service_address:context.buildInitialServiceIdentity_(f.invoice).service_address});
  context.copyRowStyleAndFormulas_=()=>{};
  context.getElectricitySupplySheetName_=()=> 'Electricity';
  context.refreshElectricityDashboardAfterInvoiceImport_=()=>null;
  context.getFileFromSourceCell_=cell=>cell.getFormula().includes(file.getUrl())?file:null;
  context.getDestinationFolder_=()=>({folder:destination,path:'Water/2026',createdFolders:[]});
  context.sha256ForFile_=()=> 'hash';
  context.logCatalogEvent_=()=>{};
  context.addRecoveryOperatorLinks_=()=>{};
  const {store}=installScriptPropertyStore(context);
  let calls=0;
  context.extractUtilityData_=()=>{
    calls++;
    return {...validInvoice(),frequency:'',frequency_source_evidence:null,
      problems:['Billing frequency could not be established from the billed period or prior invoices.']};
  };
  return {...f,file,root,store,isInserted:()=>inserted,parentId:()=>parentId,name:()=>name,calls:()=>calls};
}

function testReviewOutcomeAcrossImportAndRecoveryLifecycle() {
  const f=createReviewImportLifecycleFixture();
  const {context,file,root,store}=f;
  const result=context.processIntakeFile_(file,root,'policy',Date.now()+120000);
  assert.equal(result.status,'IMPORTED NEEDS REVIEW',JSON.stringify(result));
  assert.equal(f.calls(),3);
  assert.equal(f.isInserted(),true);
  assert.equal(f.values[f.indexFor('frequency')],'');
  assert.match(result.sheetLink,/#gid=7&range=A2/);
  assert.equal(f.parentId(),'archive');
  assert.notEqual(f.name(),'invoice.pdf');
  const key=`MUTATION_JOURNAL_${file.getId()}`;
  assert.equal(JSON.parse(store[key]).stage,'moved');
  context.persistCatalogResult_({},file,root,result);
  assert.equal(store[key],undefined);
  assert.equal(store[`INVOICE_REVIEW_OUTCOME_${file.getId()}`],'IMPORTED NEEDS REVIEW');
  const report=JSON.parse(store[`PENDING_REPORT_${file.getId()}`]).body;
  assert.match(report,/IMPORTED — NEEDS REVIEW/);
  assert.match(report,/frequency/);
  assert.match(report,/#gid=7&range=A2/);
  const state={};context.recordIntakeFileOutcome_(state,file,result);
  for(const trigger of ['daily','manual_retry','event']) {
    assert.equal(context.shouldProcessIntakeFile_(file,state,trigger),false);
  }

  const essential=createReviewImportLifecycleFixture();
  essential.context.extractUtilityData_=()=>({...validInvoice(),total:99});
  const blocked=essential.context.processIntakeFile_(essential.file,essential.root,'policy',Date.now()+120000);
  assert.equal(blocked.status,'BLOCKED NEEDS REVIEW');
  assert.equal(essential.isInserted(),false);
  assert.equal(essential.name(),'invoice.pdf');
  assert.equal(essential.parentId(),'root');
  assert.equal(essential.context.hasMutationJournal_(essential.file.getId()),false);

  const interrupted=createReviewImportLifecycleFixture();
  const imported=interrupted.context.processIntakeFile_(interrupted.file,interrupted.root,'policy',Date.now()+120000);
  assert.equal(imported.status,'IMPORTED NEEDS REVIEW');
  const props=interrupted.context.PropertiesService.getScriptProperties();
  const originalSet=props.setProperty;
  props.setProperty=(key,value)=>{
    if(key.startsWith('PENDING_REPORT_'))throw Error('report persistence interrupted');
    originalSet(key,value);
  };
  assert.throws(()=>interrupted.context.persistCatalogResult_({},interrupted.file,interrupted.root,imported),/interrupted/);
  assert.equal(interrupted.context.hasMutationJournal_(interrupted.file.getId()),true);
  props.setProperty=originalSet;
  const recovered=interrupted.context.recoverMutationJournalForFile_(interrupted.root,interrupted.file.getId());
  assert.equal(recovered.status,'ERROR');
  assert.equal(recovered.rollbackCompleted,true);
  assert.equal(interrupted.isInserted(),false);
  assert.equal(interrupted.parentId(),'root');
  assert.equal(interrupted.name(),'invoice.pdf');
  assert.equal(interrupted.store[`INVOICE_REVIEW_OUTCOME_${interrupted.file.getId()}`],undefined);
  assert.equal(interrupted.context.hasMutationJournal_(interrupted.file.getId()),false);
  const recoveredReport=JSON.parse(interrupted.store[`PENDING_REPORT_${interrupted.file.getId()}`]).body;
  assert.match(recoveredReport,/rollback completed/);
  assert.match(recoveredReport,/not imported/);
}
testReviewOutcomeAcrossImportAndRecoveryLifecycle();

function testSignedAdjustmentsBeforeSpreadsheetWrites() {
  const f = createReviewImportLifecycleFixture();
  const { context: c, layout, formulas, values, sheet, file, root } = f;
  const consumption = f.indexFor('consumptionCost');
  const total = f.indexFor('total');
  const addHeader = header => {
    layout.headers.push(header);
    layout.lookup[c.normalizeHeader_(header)] = layout.headers.length;
    values.push(''); formulas.push(''); f.formats.push('General');
    return layout.headers.length - 1;
  };
  const discount = addHeader('Discount adjustment');
  const equipment = addHeader('Equipment adjustment');
  const letter = index => {
    let result = '';
    for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) {
      result = String.fromCharCode(65 + (n - 1) % 26) + result;
    }
    return result;
  };
  formulas[total] = '=' + [consumption, discount, equipment].map(i => letter(i) + '2').join('+');
  const invoice = { ...validInvoice(), cost_consumption: 23, cost_non_consumption: 0,
    vat: 0, total: 23, sheet_values: [
      { header: 'Discount adjustment', value: -5 },
      { header: 'Equipment adjustment', value: -2 }
    ] };
  c.extractUtilityData_ = () => ({ ...invoice });
  const result = c.processIntakeFile_(file, root, 'policy', Date.now() + 120000);
  assert.equal(result.status, 'ERROR', JSON.stringify(result));
  assert.match(result.problem, /formula total verification failed/i);
  assert.equal(result.verificationDiscrepancies[0].expected, 23);
  assert.equal(result.verificationDiscrepancies[0].actual, 16);
  assert.equal(result.rollbackCompleted, true);
  assert.equal(f.isInserted(), false);
  assert.equal(f.parentId(), 'root');
  assert.equal(f.name(), 'invoice.pdf');

  // An independently established gross amount with signed adjustments balances.
  formulas[total] = '=' + [consumption, discount, equipment].map(i => letter(i) + '2').join('+');
  const projected = { [c.normalizeHeader_(layout.headers[consumption])]: 30,
    'discount adjustment': -5, 'equipment adjustment': -2 };
  assert.doesNotThrow(() => c.verifyProjectedInvoiceTotal_(sheet, 2, layout, projected, 23));
  projected[c.normalizeHeader_(layout.headers[consumption])] = 23;
  assert.throws(() => c.verifyProjectedInvoiceTotal_(sheet, 2, layout, projected, 23),
    error => error.verificationDiscrepancies[0].actual === 16);
  formulas[total] = '=SUM(A1:A2)';
  assert.doesNotThrow(() => c.verifyProjectedInvoiceTotal_(sheet, 2, layout, projected, 23));
}
testSignedAdjustmentsBeforeSpreadsheetWrites();

function testSignedContractThroughIntakeProcessing() {
  const f = createReviewImportLifecycleFixture();
  const { context: c, layout, formulas, values, sheet } = f;
  const column = header => {
    let index = layout.headers.findIndex(h => c.normalizeHeader_(h) === c.normalizeHeader_(header));
    if (index >= 0) { return index; }
    layout.headers.push(header);
    layout.lookup[c.normalizeHeader_(header)] = layout.headers.length;
    values.push(''); formulas.push(''); f.formats.push('General');
    return layout.headers.length - 1;
  };
  const base = f.indexFor('consumptionCost');
  const subtotal = f.indexFor('nonConsumptionCosts');
  const vat = f.indexFor('vat');
  const total = f.indexFor('total');
  const collection = column('Collection charges');
  const discount = column('Discounts');
  const equipment = column('Wi-Fi extender');
  const ref = index => {
    let result = '';
    for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) {
      result = String.fromCharCode(65 + (n - 1) % 26) + result;
    }
    return result + '2';
  };
  formulas[subtotal] = '=' + [collection, discount, equipment].map(ref).join('+');
  formulas[total] = '=' + [base, subtotal, vat].map(ref).join('+');
  const getRange = sheet.getRange;
  sheet.getRange = (...args) => {
    const range = getRange(...args);
    if (args[3] !== undefined) { return range; }
    const index = args[1] - 1;
    if (index === subtotal) {
      return { ...range, getValue: () => [collection, discount, equipment]
        .reduce((sum, i) => sum + Number(values[i] || 0), 0) };
    }
    if (index === total) {
      return { ...range, getValue: () => Number(values[base] || 0) + Number(values[vat] || 0) +
        [collection, discount, equipment].reduce((sum, i) => sum + Number(values[i] || 0), 0) };
    }
    return range;
  };
  const fence = String.fromCharCode(96).repeat(3);
  const contract = c.parseInvoiceContract_(fence + 'invoice-contract\n' + JSON.stringify({
    version: 1, supplies: ['Water'],
    components: ['base', 'discount', 'equipment', 'net'].map(id => ({ id, reference_only: id === 'net' })),
    checks: [
      { total: 'net', parts: ['base', 'discount', 'equipment'] },
      { total: 'field:total', parts: ['header:' + layout.headers[base],
        'header:Discounts', 'header:Wi-Fi extender', 'field:vat'] }
    ],
    allocations: ['base', 'discount', 'equipment'].map((id, i) => ({
      target: 'header:' + [layout.headers[base], 'Discounts', 'Wi-Fi extender'][i],
      parts: [id], group: 'sheet', ...(i === 0 ? { replace_from: ['net'] } : {})
    }))
  }) + '\n' + fence);
  c.extractUtilityData_ = () => {
    const invoice = { ...validInvoice(), cost_consumption: 23, cost_non_consumption: 0, vat: 0, total: 23,
      source_components: Object.entries({ base: 30, discount: -5, equipment: -2, net: 23 })
        .map(([id, amount]) => ({ id, amount, source_evidence: 'printed' })),
      sheet_values: [{ header: 'Collection charges', value: 0 }] };
    Object.defineProperty(invoice, 'configured_writable_headers', { value: layout.headers });
    Object.defineProperty(invoice, 'invoice_contract_', { value: contract });
    assert.equal(c.evaluateInvoiceContract_(invoice, true).valid, true);
    return invoice;
  };
  const result = c.processIntakeFile_(f.file, f.root, 'policy', Date.now() + 120000);
  assert.equal(result.status, 'IMPORTED', JSON.stringify(result));
  assert.equal(values[base], 30);
  assert.equal(values[discount], -5);
  assert.equal(values[equipment], -2);
  assert.equal(sheet.getRange(2, total + 1).getValue(), 23);
  assert.equal(f.parentId(), 'archive');
}
testSignedContractThroughIntakeProcessing();

function testPrintedCadenceContradictionsReachValidationAndSheet() {
  for(const evidence of ['period','history','configured']) {
    const f=createInvoiceVerificationFixture('en');
    const c=f.context;
    c.validateServiceIdentityForInvoice_=()=>({valid:true});
    c.validateTargetSheetValues_=()=>({valid:true});
    c.getConfiguredInvoiceFrequency_=()=>evidence==='configured'?'four_monthly':'';
    c.getHistoricalInvoiceFrequencyEvidence_=()=>({state:evidence==='history'?'consensus':'empty',
      frequency:evidence==='history'?'four_monthly':''});
    const invoice={...f.invoice,frequency:'monthly',frequency_source_evidence:'printed',problems:[],
      reference_month:evidence==='period'?'05':'06',
      issue_date:evidence==='period'?'2026-10-01':'2026-07-16',
      period_start:evidence==='period'?'2026-05-01':'2026-06-01',
      period_end:evidence==='period'?'2026-08-31':'2026-06-30'};
    c.inferInvoiceFrequency_(invoice);
    assert.equal(invoice.frequency,'',evidence);
    assert.match(invoice.problems.join(' '),/conflicting/);
    assert.equal(c.validateExtractedUtilityDataForImport_(invoice).code,'accessory_review_required');
    assert.equal(c.validateExtractedUtilityDataForImport_(invoice,{acceptAccessory:true}).valid,true);
    c.writeInvoiceRow_(f.sheet,2,f.layout,f.file,invoice);
    assert.equal(f.values[f.indexFor('frequency')],'');
    assert.doesNotThrow(()=>c.verifyImportedRow_(f.sheet,2,f.layout,f.file,invoice));
  }
  const f=createInvoiceVerificationFixture('en');
  f.context.getConfiguredInvoiceFrequency_=()=> 'four_monthly';
  f.context.getHistoricalInvoiceFrequencyEvidence_=()=>({state:'consensus',frequency:'four_monthly'});
  const valid={...f.invoice,frequency:'quadrimestrale',frequency_source_evidence:'printed',problems:[],
    reference_month:'05',issue_date:'2026-10-01',period_start:'2026-05-01',period_end:'2026-08-31'};
  f.context.inferInvoiceFrequency_(valid);
  assert.equal(valid.frequency,'four_monthly');
  assert.equal(valid.problems.length,0);
  const adjustment={...valid,frequency:'monthly',billing_cycle_kind:'adjustment',problems:[]};
  f.context.getConfiguredInvoiceFrequency_=()=> '';
  f.context.getHistoricalInvoiceFrequencyEvidence_=()=>({state:'empty',frequency:''});
  f.context.inferInvoiceFrequency_(adjustment);
  assert.equal(adjustment.frequency,'monthly');
  assert.equal(adjustment.problems.length,0);
}
testPrintedCadenceContradictionsReachValidationAndSheet();

function testConfiguredCadenceUsesVerifiedManagedMetadataRow() {
  for (const headerRow of [2,11]) {
    const c=loadCataloger();
    const invoice=validInvoice();
    const fields={1:'Controllo fornitura',5:invoice.account_holder,6:invoice.address_evidence,
      11:'quadrimestrale'};
    let formula='';
    const reads=[];
    const sheet={getName:()=> 'Water',getRange:(row,column)=>{
      reads.push([row,column]);
      return {getDisplayValue:()=>row===headerRow-1?(fields[column]||''):
        row===1?'monthly':'',getFormula:()=>column===11?formula:''};
    }};
    c.getAutomationConfig_=()=>({sheet_by_supply:{Water:'Water'}});
    c.getSpreadsheetId_=()=> 'spreadsheet';
    c.SpreadsheetApp.openById=()=>({getSheetByName:()=>sheet});
    c.getSheetLayout_=()=>({headerRow,lookup:{frequency:11,intestatario:5,indirizzo:6}});
    c.getHeaderAliases_=key=>({frequency:['Frequency'],accountHolder:['Intestatario'],
      serviceAddress:['Indirizzo']}[key]||[]);
    assert.equal(c.getConfiguredInvoiceFrequency_(invoice),'four_monthly');
    assert.ok(reads.some(([row,column])=>row===headerRow-1&&column===11));
    if(headerRow===11)assert.equal(reads.some(([row])=>row===1),false);
    formula='=some_formula';
    assert.equal(c.getConfiguredInvoiceFrequency_(invoice),'');
    formula='';fields[1]='User presentation';
    assert.equal(c.getConfiguredInvoiceFrequency_(invoice),'');
    fields[1]='Controllo fornitura';fields[5]='Different holder';
    assert.equal(c.getConfiguredInvoiceFrequency_(invoice),'');
  }
}
testConfiguredCadenceUsesVerifiedManagedMetadataRow();

function testOutcomeProofRetentionBoundsMigrationAndInterruptedWrites() {
  const c=loadCataloger();
  const prefix='INVOICE_REVIEW_OUTCOME_';
  const initial={unrelated:'preserved'};
  for(let i=0;i<300;i+=1)initial[prefix+`legacy-${String(i).padStart(3,'0')}`]=
    i%2?'IMPORTED':'IMPORTED NEEDS REVIEW';
  const {store,properties}=installScriptPropertyStore(c,initial);
  const limit=vm.runInContext('CONFIG.MAX_INVOICE_OUTCOME_MARKERS',c);
  const bytes=vm.runInContext('CONFIG.MAX_INVOICE_OUTCOME_INDEX_BYTES',c);
  c.recordInvoiceReviewOutcome_('fresh','IMPORTED',properties);
  assert.equal(store.unrelated,'preserved');
  assert.equal(store[prefix+'fresh'],'IMPORTED');
  assert.equal(Object.keys(store).filter(k=>k.startsWith(prefix)).length,limit);
  assert.equal(JSON.parse(store.INVOICE_OUTCOME_INDEX)[0],'fresh');
  assert.equal(store[prefix+'legacy-299'],undefined); // absent proof stays ineligible
  for(let i=0;i<200;i+=1)c.recordInvoiceReviewOutcome_(`new-${i}`,'IMPORTED',properties);
  assert.equal(Object.keys(store).filter(k=>k.startsWith(prefix)).length,limit);
  assert.equal(store[prefix+'fresh'],undefined);
  assert.ok(Buffer.byteLength(store.INVOICE_OUTCOME_INDEX,'utf8')<=bytes);
  // Byte limit also applies when valid source identifiers reach their length limit.
  for(let i=0;i<limit;i+=1)c.recordInvoiceReviewOutcome_(
    String(i).padStart(128,'x'),'IMPORTED NEEDS REVIEW',properties);
  assert.ok(Buffer.byteLength(store.INVOICE_OUTCOME_INDEX,'utf8')<=bytes);
  assert.ok(Object.keys(store).filter(k=>k.startsWith(prefix)).length<limit);
  assert.throws(()=>c.recordInvoiceReviewOutcome_('fresh','ERROR',properties),/Invalid/);
  const originalSet=properties.setProperty;
  properties.setProperty=(key,value)=>{
    if(key==='INVOICE_OUTCOME_INDEX')throw new Error('index unavailable');
    originalSet(key,value);
  };
  assert.throws(()=>c.recordInvoiceReviewOutcome_('not-written','IMPORTED',properties),/index unavailable/);
  assert.equal(store[prefix+'not-written'],undefined);
  properties.setProperty=(key,value)=>{
    if(key===prefix+'not-written')throw new Error('marker unavailable');
    originalSet(key,value);
  };
  assert.throws(()=>c.recordInvoiceReviewOutcome_('not-written','IMPORTED',properties),/marker unavailable/);
  assert.equal(store[prefix+'not-written'],undefined);
  properties.setProperty=originalSet;
  c.recordInvoiceReviewOutcome_('resumed','IMPORTED WITH WARNINGS',properties);
  assert.equal(JSON.parse(store.INVOICE_OUTCOME_INDEX).includes('not-written'),false);
  assert.equal(store[prefix+'resumed'],'IMPORTED WITH WARNINGS');
}
testOutcomeProofRetentionBoundsMigrationAndInterruptedWrites();

function testProblemDetailsRequiredAcrossProviderSchemasAndGuidedRepair() {
  const c=loadCataloger();
  const inferCadence=c.inferInvoiceFrequency_;
  assert.equal(c.buildExtractionResponseSchema_().required.includes('problem_details'),true);
  assert.equal(c.buildVertexExtractionResponseSchema_().required.includes('problem_details'),true);
  assert.doesNotThrow(()=>c.validateRawExtractionShape_(validInvoice()));
  for(const value of [undefined,null,{},'unreadable']) {
    assert.throws(()=>c.validateRawExtractionShape_({...validInvoice(),problem_details:value}),
      /problem_details/);
  }
  const message='Unit of measure is unreadable.';
  const reply={...validInvoice(),problems:[message],
    problem_details:[{code:'unreadable',fields:['Unit of measure'],message}],
    sheet_values:[{header:'Unit of measure',value:'guessed'}]};
  assert.doesNotThrow(()=>c.validateRawExtractionShape_(reply));
  const other='Payment method is missing.';
  for (const candidate of [
    {...reply,problem_details:[]},
    {...reply,problems:[message,other]},
    {...reply,problem_details:[...reply.problem_details,...reply.problem_details]},
    {...reply,problems:[message,message],
      problem_details:[...reply.problem_details,...reply.problem_details]},
    {...reply,problems:[]},
    {...reply,problem_details:[{...reply.problem_details[0],message:other}]}
  ]) assert.throws(()=>c.validateRawExtractionShape_(candidate),/problem_details/);
  assert.doesNotThrow(()=>c.validateRawExtractionShape_({...reply,problems:[message,other],
    problem_details:[...reply.problem_details,{code:'missing',fields:['Payment method'],message:other}]}));
  const initial={...reply,problem_details:[]};
  let calls=0;
  c.callGeminiForPdf_=()=>JSON.stringify(++calls===1?initial:reply);
  c.getSheetHeadersBySupply_=()=>({Water:['Unit of measure']});
  c.normalizeExtraction_=data=>({...data});
  c.getConfiguredSecondaryInvoiceHeaders_=()=>['Unit of measure'];
  c.inferInvoiceFrequency_=()=>{};
  c.applyApprovedProfileFieldDefaults_=()=>{};
  c.normalizeSheetValues_=values=>values;
  c.getLocalization_=()=>({invoiceReconciliation:{},headerAliases:{},
    subscriberIdentifierProblemPatterns:{}});
  c.validateServiceIdentityForInvoice_=()=>({valid:true});
  c.validateTargetSheetValues_=()=>({valid:true});
  c.buildInvoiceRepairSupplyContext_=()=>({state:'available',previousInvoices:[]});
  c.logCatalogEvent_=()=>{};
  const file={getId:()=> 'current',getName:()=> 'invoice.pdf',getBlob:()=>({}),
    getSize:()=>100,getUrl:()=> 'https://drive.test/current'};
  const result=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
  assert.equal(calls,3);
  assert.equal(result.validation.valid,true);
  assert.equal(result.extracted.review_issues[0].fields[0],'Unit of measure');
  assert.equal(result.extracted.sheet_values[0].value,null);
  // Runtime diagnostics are generated after the provider's complete raw output.
  c.callGeminiForPdf_=()=>JSON.stringify(validInvoice());
  c.inferInvoiceFrequency_=inferCadence;
  c.getAutomationConfig_=()=>({frequency_overrides:[]});
  c.getConfiguredInvoiceFrequency_=()=> 'quarterly';
  c.getHistoricalInvoiceFrequencyEvidence_=()=>({state:'empty',frequency:''});
  const runtimeIssue=c.extractUtilityData_(file,'policy');
  assert.equal(runtimeIssue.frequency,'');
  assert.match(runtimeIssue.problems[0],/conflicting/);
  assert.equal(runtimeIssue.problem_details.length,0);
  assert.equal(c.validateExtractedUtilityDataForImport_(runtimeIssue,{acceptAccessory:true}).valid,true);
  c.inferInvoiceFrequency_=()=>{};
  calls=0;
  c.callGeminiForPdf_=()=>{calls+=1;return JSON.stringify(initial);};
  c.sha256ForFile_=()=> 'hash';
  const mutations=[];
  for(const name of ['findDuplicate_','saveMutationJournal_','getDestinationFolder_','writeInvoiceRow_']) {
    c[name]=()=>{mutations.push(name);throw new Error('Unexpected mutation');};
  }
  assert.equal(c.processIntakeFile_(file,{},'policy',Date.now()+120000).status,'ERROR');
  assert.equal(calls,3);
  assert.deepEqual(mutations,[]);
}
testProblemDetailsRequiredAcrossProviderSchemasAndGuidedRepair();

function testRawExtractionRequiresCompleteDeclaredShape() {
  const c=loadCataloger();
  const schema=c.buildExtractionResponseSchema_();
  assert.doesNotThrow(()=>c.validateRawExtractionShape_(validInvoice()));
  for(const field of schema.required) {
    const missing={...validInvoice()};delete missing[field];
    assert.throws(()=>c.validateRawExtractionShape_(missing),/Gemini extraction/,field);
    assert.throws(()=>c.validateRawExtractionShape_({...validInvoice(),[field]:undefined}),
      /missing required field/,field);
  }
  for(const field of schema.required.filter(field=>
    Array.isArray(schema.properties[field].type)&&schema.properties[field].type.includes('null'))) {
    assert.doesNotThrow(()=>c.validateRawExtractionShape_({...validInvoice(),[field]:null}),field);
  }
  for(const kind of ['ordinary','adjustment','unknown']) {
    assert.doesNotThrow(()=>c.validateRawExtractionShape_({...validInvoice(),billing_cycle_kind:kind}));
  }
  for(const kind of [undefined,null,'',0,'regular']) {
    assert.throws(()=>c.validateRawExtractionShape_({...validInvoice(),billing_cycle_kind:kind}),
      /billing_cycle_kind/);
  }
  const missing={...validInvoice()};delete missing.billing_cycle_kind;
  let calls=0;
  const repairs=[];
  c.callGeminiForPdf_=(_blob,_headers,_policy,_file,repair)=>{
    repairs.push(repair);return JSON.stringify(++calls===1?missing:validInvoice());
  };
  c.getSheetHeadersBySupply_=()=>({Water:[]});
  c.normalizeExtraction_=data=>({...data});
  c.getConfiguredSecondaryInvoiceHeaders_=()=>[];
  c.getAutomationConfig_=()=>({frequency_overrides:[]});
  c.getConfiguredInvoiceFrequency_=()=> '';
  c.getHistoricalInvoiceFrequencyEvidence_=()=>({state:'empty',frequency:''});
  c.applyApprovedProfileFieldDefaults_=()=>{};
  c.normalizeSheetValues_=values=>values;
  c.getLocalization_=()=>({invoiceReconciliation:{},headerAliases:{},
    subscriberIdentifierProblemPatterns:{}});
  c.validateServiceIdentityForInvoice_=()=>({valid:true});
  c.validateTargetSheetValues_=()=>({valid:true});
  c.buildInvoiceRepairSupplyContext_=()=>({state:'available',previousInvoices:[]});
  c.logCatalogEvent_=()=>{};
  const file={getId:()=> 'cycle-kind',getName:()=> 'invoice.pdf',getBlob:()=>({}),
    getSize:()=>100,getUrl:()=> 'https://drive.test/cycle-kind'};
  assert.equal(c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000).validation.valid,true);
  assert.equal(calls,2);
  assert.equal(repairs[1].feedback.issues[0].code,'invalid_extraction_schema');
  assert.deepEqual(Array.from(repairs[1].feedback.issues[0].fields),['billing_cycle_kind']);
  const ordinary={...validInvoice(),frequency:'',frequency_source_evidence:null,
    period_start:'2026-05-01',period_end:'2026-08-31',reference_month:'05',issue_date:'2026-10-01'};
  const missingOrdinary={...ordinary};delete missingOrdinary.billing_cycle_kind;
  calls=0;
  c.getConfiguredInvoiceFrequency_=()=> 'quarterly';
  c.callGeminiForPdf_=()=>JSON.stringify(++calls===1?missingOrdinary:ordinary);
  const conflict=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
  assert.equal(calls,3);
  assert.equal(conflict.validation.valid,true);
  assert.equal(conflict.extracted.frequency,'');
  assert.match(conflict.extracted.review_issues[0].message,/conflicting/);
  calls=0;
  c.callGeminiForPdf_=()=>{calls+=1;return JSON.stringify(missing);};
  c.sha256ForFile_=()=> 'hash';
  const mutations=[];
  for(const name of ['findDuplicate_','saveMutationJournal_','getDestinationFolder_','writeInvoiceRow_']) {
    c[name]=()=>{mutations.push(name);throw new Error('Unexpected mutation');};
  }
  assert.equal(c.processIntakeFile_(file,{},'policy',Date.now()+120000).status,'ERROR');
  assert.equal(calls,3);
  assert.deepEqual(mutations,[]);
}
testRawExtractionRequiresCompleteDeclaredShape();

function testCadenceTextCannotOverrideStructuredEssentialFields() {
  const c=loadCataloger();
  const message='Billing frequency could not be established from the billed period or prior invoices.';
  const candidate={...validInvoice(),frequency:'',period_start:null,period_end:null,
    problems:[message],problem_details:[{code:'missing',fields:['total'],message}]};
  c.validateRawExtractionShape_(candidate);
  assert.equal(c.classifyAccessoryInvoiceProblem_(message,candidate),null);
  c.getLocalization_=()=>c.getEnglishLocalization_();
  const config={locale:'en',canonical_suppliers:['SUPPLIER'],canonical_supplies:['Water'],
    supplier_aliases:{},supply_aliases:{},frequency_overrides:[]};
  c.getAutomationConfig_=()=>config;
  c.classifyAddress_=()=> 'import';
  c.getSheetHeadersBySupply_=()=>({Water:[]});
  c.getConfiguredSecondaryInvoiceHeaders_=()=>[];
  c.getConfiguredInvoiceFrequency_=()=> '';
  c.getHistoricalInvoiceFrequencyEvidence_=()=>({state:'empty',frequency:''});
  c.applyApprovedProfileFieldDefaults_=()=>{};
  c.validateServiceIdentityForInvoice_=()=>({valid:true});
  c.validateTargetSheetValues_=()=>({valid:true});
  c.buildInvoiceRepairSupplyContext_=()=>({state:'available',previousInvoices:[]});
  c.logCatalogEvent_=()=>{};
  c.sha256ForFile_=()=> 'hash';
  const mutations=[];
  for(const name of ['findDuplicate_','saveMutationJournal_','getDestinationFolder_','writeInvoiceRow_']) {
    c[name]=()=>{mutations.push(name);throw new Error('Unexpected mutation');};
  }
  const file={getId:()=> 'cadence-fields',getName:()=> 'invoice.pdf',getBlob:()=>({}),
    getSize:()=>100,getUrl:()=> 'https://drive.test/cadence-fields'};
  for(const scenario of [
    {fields:['total'],resolution:'none',message},
    {fields:['period_end'],resolution:'inferred',message},
    {fields:['frequency','total'],resolution:'override',message:'Frequenza non trovata in fattura.'},
    {fields:['total'],resolution:'provenance',
      message:'Billing frequency value is unsupported or lacks printed provenance.'},
    {fields:['Unconfigured'],resolution:'none',message}
  ]) {
    config.frequency_overrides=scenario.resolution==='override'?
      [{supplier:'SUPPLIER',supply_type:'Water',frequency:'annual'}]:[];
    const raw={...validInvoice(),frequency:scenario.resolution==='provenance'?'monthly':'',
      frequency_source_evidence:null,problems:[scenario.message],
      problem_details:[{code:'missing',fields:scenario.fields,message:scenario.message}]};
    if(scenario.resolution==='none'){raw.period_start=null;raw.period_end=null;}
    let calls=0;
    c.callGeminiForPdf_=()=>{calls+=1;return JSON.stringify(raw);};
    const result=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(calls,3,scenario.resolution);
    assert.equal(result.validation.valid,false,scenario.resolution);
    assert.equal(result.validation.code,'model_reported_blocking_problems');
    for(const field of c.normalizeExtractionRepairFields_(scenario.fields)) {
      assert.ok(result.validation.fields.includes(field),field);
    }
    assert.ok(result.extracted.problems.includes(scenario.message));
    assert.deepEqual(Array.from(result.extracted.problem_details[0].fields),scenario.fields);
    assert.equal(c.isInformationalMissingFrequencyProvenanceProblem_(scenario.message,result.extracted),false);
    calls=0;
    assert.equal(c.processIntakeFile_(file,{},'policy',Date.now()+120000).status,'BLOCKED NEEDS REVIEW');
    assert.equal(calls,3);
    assert.deepEqual(mutations,[]);
  }
  for(const code of ['missing','conflicting','ambiguous','unreadable']) {
    for(const resolution of ['inferred','override','provenance']) {
      config.frequency_overrides=resolution==='override'?
        [{supplier:'SUPPLIER',supply_type:'Water',frequency:'annual'}]:[];
      const problem=resolution==='provenance'?
        'Billing frequency value is unsupported or lacks printed provenance.':
        'Billing frequency is missing';
      const raw={...validInvoice(),frequency:resolution==='provenance'?'monthly':'',
        frequency_source_evidence:null,problems:[problem],
        problem_details:[{code,fields:['frequency'],message:problem}]};
      const contexts=[];
      c.callGeminiForPdf_=(_blob,_headers,_policy,_file,repair)=>{
        contexts.push(repair);return JSON.stringify(raw);
      };
      const result=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
      assert.equal(result.validation.valid,true);
      if(code==='missing') {
        assert.equal(result.aiCallCount,1,resolution);
        assert.equal(result.extracted.frequency,resolution==='override'?'annual':'monthly');
        assert.equal(result.extracted.review_issues.length,0);
        assert.equal(result.extracted.problem_details.length,0);
        continue;
      }
      assert.equal(result.aiCallCount,3,code+':'+resolution);
      assert.equal(result.extracted.frequency,'');
      assert.equal(result.extracted.review_issues[0].code,code);
      assert.equal(result.extracted.review_issues[0].origin,'model');
      assert.ok(result.extracted.problems.includes(problem));
      assert.equal(result.extracted.problem_details[0].code,code);
      for(const repair of contexts.slice(1)) {
        assert.equal(repair.feedback.issues[0].code,'accessory_review_required');
        assert.ok(repair.feedback.issues[0].fields.includes('frequency'));
        assert.equal(repair.previousExtraction.problem_details[0].code,code);
      }
      assert.deepEqual(mutations,[]);
    }
  }
  config.frequency_overrides=[];
  for(const header of ['Frequency','Frequenza']) {
    c.getLocalization_=()=>header==='Frequenza'?c.getItalianLocalization_():c.getEnglishLocalization_();
    c.getSheetHeadersBySupply_=()=>({Water:[header]});
    const raw={...validInvoice(),frequency:null,frequency_source_evidence:null,
      period_start:'2026-06-01',period_end:'2026-10-31',problems:[message],
      problem_details:[{code:'missing',fields:[header],message}],
      sheet_values:[{header,value:'monthly'}]};
    const contexts=[];
    c.callGeminiForPdf_=(_blob,_headers,_policy,_file,repair)=>{
      contexts.push(repair);return JSON.stringify(raw);
    };
    const warning=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(warning.validation.valid,true,header);
    assert.equal(warning.aiCallCount,3);
    assert.equal(warning.extracted.frequency,'');
    assert.deepEqual(Array.from(warning.extracted.review_issues[0].fields),['frequency']);
    assert.equal(warning.extracted.sheet_values[0].value,null);
    assert.ok(contexts[1].feedback.issues[0].fields.includes('period_end'));
    raw.period_start='2026-06-01';raw.period_end='2026-06-30';
    const resolved=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(resolved.aiCallCount,1);
    assert.equal(resolved.extracted.frequency,'monthly');
    assert.equal(resolved.extracted.review_issues.length,0);
    config.frequency_overrides=[{supplier:'SUPPLIER',supply_type:'Water',frequency:'annual'}];
    const overridden=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(overridden.aiCallCount,1);
    assert.equal(overridden.extracted.frequency,'annual');
    raw.problem_details[0].fields=[header,'total'];
    const mixed=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(mixed.validation.valid,false);
    assert.equal(mixed.aiCallCount,3);
    assert.deepEqual(Array.from(mixed.extracted.problem_details[0].fields),['frequency','total']);
    config.frequency_overrides=[];
    c.getSheetHeadersBySupply_=()=>({Water:[]});
    raw.problem_details[0].fields=[header];
    const unconfigured=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(unconfigured.validation.valid,false);
    assert.deepEqual(Array.from(unconfigured.extracted.problem_details[0].fields),[header]);
    assert.deepEqual(mutations,[]);
  }
  c.getLocalization_=()=>c.getEnglishLocalization_();
  for(const modelDetail of [false,true]) {
    const raw={...validInvoice(),frequency:'',frequency_source_evidence:null,
      period_start:'2026-06-01',period_end:'2026-10-31',problems:modelDetail?[message]:[],
      problem_details:modelDetail?[{code:'missing',fields:['frequency'],message}]:[]};
    c.callGeminiForPdf_=()=>JSON.stringify(raw);
    const result=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(result.validation.valid,true,JSON.stringify(result.validation));
    assert.equal(result.extracted.review_issues[0].origin,modelDetail?'model':'runtime');
    assert.equal(result.extracted.frequency,'');
    raw.period_start='2026-06-01';raw.period_end='2026-06-30';
    const resolved=c.extractUtilityDataWithRepair_(file,'policy',Date.now()+120000);
    assert.equal(resolved.aiCallCount,1);
    assert.equal(resolved.validation.valid,true);
    assert.equal(resolved.extracted.frequency,'monthly');
    assert.equal(resolved.extracted.review_issues.length,0);
  }
  const missingEnd={...validInvoice(),period_end:null,problems:[],problem_details:[]};
  let missingEndCalls=0;
  c.callGeminiForPdf_=()=>{missingEndCalls+=1;return JSON.stringify(missingEnd);};
  assert.equal(c.processIntakeFile_(file,{},'policy',Date.now()+120000).status,'BLOCKED NEEDS REVIEW');
  assert.equal(missingEndCalls,3,'Bounded repair cannot invent a missing endpoint');
  assert.deepEqual(mutations,[],'Incomplete periods never reach duplicate/archive/sheet writes');
  for(const fields of [[],null,['period_end']]) {
    const diagnostic={...candidate,frequency:'monthly',frequency_inferred_:true,
      frequency_provenance_missing_:true,problem_details:[{code:'missing',fields,message}]};
    c.reconcileResolvedInvoiceFrequencyProblems_(diagnostic);
    assert.ok(diagnostic.problems.includes(message));
  }
}
testCadenceTextCannotOverrideStructuredEssentialFields();

function testScheduledGeminiMaintenanceRotationAndBounds() {
  const values = new Map();
  const c = loadCataloger({ Date, PropertiesService: { getScriptProperties: () => ({
    getProperty: key => values.get(key) || '',
    setProperty: (key, value) => values.set(key, value)
  }) } });
  c.logCatalogEvent_ = () => {};
  c.isAutomaticGeminiModelSelectionEnabled_ = () => false;
  c.withCatalogProcessingLock_ = () => { throw new Error('Pinned mode must exit before lock'); };
  assert.equal(c.maintainGeminiModelSelections().skipped, 'pinned-model');
  c.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  c.withCatalogProcessingLock_ = (_source, callback) => callback();
  c.getGeminiBackend_ = () => 'gemini_api';
  c.isAutomaticVertexFallbackEnabled_ = () => true;
  const liteSelections = {
    gemini_api: { checkedAtMs: Date.now() - 25 * 60 * 60 * 1000 },
    vertex_ai: { checkedAtMs: Date.now() - 25 * 60 * 60 * 1000 }
  };
  c.readGeminiModelSelections_ = () => liteSelections;
  c.classifyCatalogErrorForLog_ = () => 'provider-unavailable';
  const calls = [];
  const request = (backend, tier, deadline) => {
    const attempts = JSON.parse(values.get('GEMINI_MODEL_MAINTENANCE_ATTEMPTS'));
    assert.ok(attempts[backend + ':' + tier] > 0, 'attempt checkpoint precedes external I/O');
    assert.ok(deadline > Date.now());
    calls.push(backend + ':' + tier);
    if (backend === 'gemini_api') throw new Error('Provider failure');
    if (tier === 'flash-lite') liteSelections[backend] = { checkedAtMs: Date.now() };
    else values.set('GEMINI_MODEL_ESCALATION_SELECTIONS', JSON.stringify({
      [backend]: { checkedAtMs: Date.now() }
    }));
    return 'gemini-3.8-' + tier;
  };
  c.getGeminiModelCandidatesForBackend_ = (backend, refresh, deadline) => {
    assert.equal(refresh, true);
    return [request(backend, 'flash-lite', deadline)];
  };
  c.refreshGeminiFlashEscalationModelForBackend_ = (backend, deadline) => request(backend, 'flash', deadline);
  assert.equal(c.maintainGeminiModelSelections().deferred, true);
  assert.equal(c.maintainGeminiModelSelections().model, 'gemini-3.8-flash-lite');
  assert.equal(c.maintainGeminiModelSelections().deferred, true);
  assert.equal(c.maintainGeminiModelSelections().model, 'gemini-3.8-flash');
  assert.deepEqual(calls, ['gemini_api:flash-lite', 'vertex_ai:flash-lite', 'gemini_api:flash', 'vertex_ai:flash']);
  assert.equal(c.maintainGeminiModelSelections().skipped, 'fresh-model-selections');
  assert.equal(calls.length, 4);
  values.set('GEMINI_MODEL_MAINTENANCE_ATTEMPTS', JSON.stringify({
    ...JSON.parse(values.get('GEMINI_MODEL_MAINTENANCE_ATTEMPTS')), 'gemini_api:flash-lite': 0
  }));
  c.getGeminiModelCandidatesForBackend_ = () => ['gemini-3.5-flash-lite'];
  const retained = c.maintainGeminiModelSelections();
  assert.equal(retained.refreshed, false);
  assert.equal(retained.retained, true);
  assert.equal(retained.deferred, true);
  c.withCatalogProcessingLock_ = () => ({ skipped: 'already-running' });
  assert.equal(c.maintainGeminiModelSelections().skipped, 'already-running');
  assert.equal(calls.length, 4);

  const catalog = loadCataloger({ Date });
  catalog.logCatalogEvent_ = () => {};
  catalog.getScriptProperty_ = () => 'test-key';
  let pages = 0;
  catalog.fetchGeminiModelCatalog_ = () => {
    pages += 1;
    return { getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ models: [], nextPageToken: 'repeated' }) };
  };
  assert.throws(() => catalog.listGeminiDeveloperFlashLiteCandidates_('', Date.now() + 240000),
    error => error.geminiCatalogTransient === true);
  assert.equal(pages, 10);
}
testScheduledGeminiMaintenanceRotationAndBounds();

function testModelMaintenanceLockDefersAndReleasesProcessing() {
  const values = new Map();
  let held = true;
  const c = loadCataloger({ Date,
    LockService: { getScriptLock: () => ({
      tryLock: () => { if (held) return false; held = true; return true; },
      releaseLock: () => { held = false; }
    }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => values.get(key) || '',
      setProperty: (key, value) => values.set(key, value)
    }) }
  });
  c.logCatalogEvent_ = () => {};
  c.isAutomaticGeminiModelSelectionEnabled_ = () => true;
  c.getGeminiBackend_ = () => 'gemini_api';
  c.isAutomaticVertexFallbackEnabled_ = () => false;
  c.readGeminiModelSelections_ = () => ({});
  assert.equal(c.maintainGeminiModelSelections().skipped, 'already-running');
  assert.equal(values.has('GEMINI_MODEL_MAINTENANCE_ATTEMPTS'), false);
  held = false;
  c.getGeminiModelCandidatesForBackend_ = () => {
    assert.equal(c.withCatalogProcessingLock_('daily', () => {
      throw new Error('Processing cannot overlap cache maintenance');
    }).skipped, 'already-running');
    return ['gemini-3.5-flash-lite'];
  };
  c.maintainGeminiModelSelections();
  assert.equal(held, false);
  assert.equal(c.withCatalogProcessingLock_('daily', () => 'resumed'), 'resumed');
}
testModelMaintenanceLockDefersAndReleasesProcessing();

function testReadinessProbePreservesIncompleteFinishReason() {
  const c = loadCataloger();
  c.getScriptProperty_ = () => '';
  c.getVertexAiLocation_ = () => 'global';
  const events = [];
  c.logCatalogEvent_ = (event, details) => events.push({ event, ...details });
  c.validateConfiguredVertexGeneration_ = () => {
    const error = new Error('Readiness did not complete');
    error.geminiProbeHttpStatus = 200;
    error.geminiProbeFinishReason = 'MAX_TOKENS';
    throw error;
  };
  assert.throws(() => c.probeGeminiModelForBackend_('vertex_ai', 'gemini-3.8-flash'));
  const failure = events.find(event => event.event === 'gemini-model-generation-probe');
  assert.equal(failure.successful, false);
  assert.equal(failure.httpStatus, 200);
  assert.equal(failure.finishReason, 'MAX_TOKENS');
}
testReadinessProbePreservesIncompleteFinishReason();



function testDetailedRepairsIncreaseThinkingWithinFlashLiteOnly() {
  const c = loadCataloger();
  const repair = { feedback: { issues: [{ code: 'invoice_cost_reconciliation_mismatch' }] } };
  assert.equal(c.getGeminiExtractionReasoningConfig_('gemini-3.5-flash-lite', 'gemini_api', repair).thinking_level, 'medium');
  assert.equal(c.getGeminiExtractionReasoningConfig_('gemini-3.5-flash-lite', 'vertex_ai', repair).thinkingConfig.thinkingLevel, 'MEDIUM');
  assert.equal(c.getGeminiExtractionReasoningConfig_('gemini-3.5-flash-lite', 'gemini_api', null).thinking_level, 'low');
  assert.equal(c.getGeminiExtractionReasoningConfig_('gemini-3.5-flash-lite', 'gemini_api', {
    feedback: { issues: [{ code: 'invoice_identity_mismatch' }] } }).thinking_level, 'low');
  assert.equal(c.getGeminiReasoningConfig_('gemini-3.5-flash-lite', 'gemini_api').thinking_level, 'low');
  assert.equal(c.getGeminiExtractionReasoningConfig_('gemini-2.5-flash-lite', 'vertex_ai', repair).thinkingConfig.thinkingBudget,
    vm.runInContext('CONFIG.GEMINI_VERTEX_THINKING_BUDGET', c));
  assert.equal(c.getGeminiExtractionReasoningConfig_('gemini-3.8-flash', 'gemini_api', repair).thinking_level,
    c.getGeminiReasoningConfig_('gemini-3.8-flash', 'gemini_api').thinking_level);
}
testDetailedRepairsIncreaseThinkingWithinFlashLiteOnly();

function testDetailedRepairThinkingReachesBothProviderRequests() {
  for (const backend of ['gemini_api', 'vertex_ai']) {
    const requests = [];
    const c = loadCataloger({ UrlFetchApp: { fetch: (url, options) => {
      requests.push(JSON.parse(options.payload));
      return backend === 'gemini_api' ? mockedInteractionsResponse() : {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ candidates: [{ finishReason: 'STOP',
          content: { parts: [{ text: '{}' }] } }] }) };
    } } });
    c.getScriptProperty_ = key => ({ GEMINI_MODEL: 'gemini-3.5-flash-lite',
      GEMINI_API_KEY: 'developer-secret', GOOGLE_CLOUD_PROJECT_ID: 'vertex-project' })[key] || '';
    c.buildExtractionPrompt_ = () => 'prompt';
    c.logCatalogEvent_ = () => {};
    c.callGeminiForPdfWithBackend_({ getBytes: () => [1] }, {}, 'policy',
      { getId: () => 'file-id' }, backend, '', { attempt: 2,
        feedback: { issues: [{ code: 'invoice_cost_reconciliation_mismatch' }] } });
    assert.equal(requests.length, 1);
    if (backend === 'gemini_api') assert.equal(requests[0].generation_config.thinking_level, 'medium');
    else assert.equal(requests[0].generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');
  }
}
testDetailedRepairThinkingReachesBothProviderRequests();

function testVertexCandidateFallbackRespectsAbsoluteDeadline() {
  for (const expires of [true, false]) {
    let now = 100000;
    let requests = 0;
    const events = [];
    class FakeDate extends Date { static now() { return now; } }
    const c = loadCataloger({ Date: FakeDate, UrlFetchApp: { fetch: () => {
      requests += 1;
      if (requests === 1) {
        now = expires ? 300001 : 100001;
        return { getResponseCode: () => 404,
          getContentText: () => JSON.stringify({ error: { message: 'Model not found' } }) };
      }
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{
        finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }] }) };
    } } });
    c.getEffectiveGeminiBackend_ = () => 'vertex_ai';
    c.isAutomaticGeminiModelSelectionEnabled_ = () => true;
    c.getGeminiModelCandidatesForBackend_ = () => ['gemini-3.6-flash-lite', 'gemini-3.5-flash-lite'];
    c.getScriptProperty_ = () => 'fixture-project';
    c.buildExtractionPrompt_ = () => 'prompt';
    c.logCatalogEvent_ = event => events.push(event);
    const run = () => c.callGeminiForPdf_({ getBytes: () => [1] }, {}, '',
      { getId: () => 'file-id' }, null, null, 300000);
    if (expires) assert.throws(run, error => error.extractionRepairDeferred === true);
    else assert.equal(run(), '{}');
    assert.equal(requests, expires ? 1 : 2);
    assert.equal(events.filter(e => e === 'gemini-generation-request').length, requests);
    now = 300001;
    assert.throws(() => c.callGeminiForPdf_({ getBytes: () => [1] }, {}, '',
      { getId: () => 'file-id' }, { modelOverride: 'gemini-3.5-flash-lite' }, null, 300000),
    error => error.extractionRepairDeferred === true);
    assert.equal(requests, expires ? 1 : 2, 'Expired model overrides cannot send another request');
  }
}
testVertexCandidateFallbackRespectsAbsoluteDeadline();

function testVertexTransientRetryReservesDeadlineBeforeWaitOrRequest() {
  for (const networkError of [true, false]) {
    for (const expires of [true, false]) {
      let now = 100000, requests = 0, waits = 0;
      class FakeDate extends Date { static now() { return now; } }
      const c = loadCataloger({ Date: FakeDate, UrlFetchApp: { fetch: () => {
        requests += 1;
        if (requests === 1) {
          now = expires ? 300001 : 100001;
          if (networkError) throw new Error('fixture network error');
          return { getResponseCode: () => 503, getContentText: () => '{}' };
        }
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{
          finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }] }) };
      } } });
      c.Utilities.sleep = () => { waits += 1; };
      c.getScriptProperty_ = () => 'fixture-project';
      c.buildExtractionPrompt_ = () => 'prompt';
      c.logCatalogEvent_ = () => {};
      const run = () => c.callGeminiForPdfWithBackend_({ getBytes: () => [1] }, {}, '',
        { getId: () => 'file-id' }, 'vertex_ai', '', null, null,
        'gemini-3.5-flash-lite', false, 300000);
      if (expires) assert.throws(run, error => error.extractionRepairDeferred === true);
      else assert.equal(run(), '{}');
      assert.equal(requests, expires ? 1 : 2);
      assert.equal(waits, expires ? 0 : 1);
    }
  }
}
testVertexTransientRetryReservesDeadlineBeforeWaitOrRequest();

function testBilledMonthRangeWriteAndVerificationForAllSupplies() {
  const cases = [
    ['2026-05-01', '2026-08-31', '05–08'],
    ['2025-09-01', '2025-12-31', '09–12'],
    ['2025-11-01', '2026-02-28', '11/2025–02/2026'],
    ['2024-01-01', '2026-01-31', '01/2024–01/2026'],
    ['2024-02-01', '2024-02-29', '02'],
    ['2026-09-01', '2026-09-30', '09'],
    ['2025-12-15', '2026-01-14', '12/2025–01/2026'],
    ['2026-10-15', '2026-11-14', '10–11']
  ];
  for (const locale of ['en', 'it']) {
    for (const supply of ['Internet', 'Waste', 'Water', 'Electricity', 'Gas', 'Other service']) {
      for (const [start, end, expected] of cases) {
        const f = createInvoiceVerificationFixture(locale);
        Object.assign(f.invoice, { supply_type: supply, period_start: start, period_end: end,
          issue_date: '2026-10-01' });
        f.context.applyInvoiceReferencePeriod_(f.invoice);
        f.invoice.sheet_values.push({ header: f.layout.headers[f.indexFor('month')], value: '01' });
        f.context.writeInvoiceRow_(f.sheet, 2, f.layout, f.file, f.invoice);
        assert.equal(f.values[f.indexFor('month')], expected, `${locale} ${supply} ${start}`);
        assert.equal(f.formats[f.indexFor('month')], '@');
        assert.equal(f.values[f.indexFor('year')], start.slice(0, 4));
        assert.equal(f.invoice.reference_month, start.slice(5, 7), 'Internal anchor stays schema-compatible');
        assert.doesNotThrow(f.verify);
        f.values[f.indexFor('month')] = start.slice(5, 7) === expected ? 9 : start.slice(5, 7);
        assert.throws(f.verify, /verification failed/, 'Reject truncated or numeric reference months');
      }
    }
  }
  const c = loadCataloger();
  for (const [start, end] of [
    ['2026-05-01', ''], ['', '2026-08-31'], ['2026-08-31', '2026-05-01'],
    ['2026-02-30', '2026-03-31'], ['2026-01-01', '2201-01-01']
  ]) {
    const e = { ...validInvoice(), period_start: start, period_end: end };
    assert.throws(() => c.formatInvoiceReferenceMonth_(e), /valid, ordered/);
    assert.equal(c.validateExtraction_(e).valid, false, 'Invalid period blocks before any import');
  }
}
testBilledMonthRangeWriteAndVerificationForAllSupplies();

{
  const context = loadCataloger();
  const rootPolicy = [
    '```report-archive',
    '{"Water|SUPPLIER":"Consumption Reports/{year}"}',
    '```'
  ].join('\n');
  context.getAutomationConfig_ = () => ({
    locale: 'en',
    canonical_suppliers: ['SUPPLIER'],
    canonical_supplies: ['Water'],
    destination_templates: { 'Water|SUPPLIER': 'Invoices/{year}' },
    address_rules: [{ match: 'Cedar Meridian Boulevard 125, Rivermouth', type: 'import' }],
    address_missing_type: 'import'
  });
  const raw = {
    ...validInvoice(), document_type: 'Report', issue_date: null, identifier: null,
    service_postal_code: null, period_start: '2026-09-04', period_end: '2026-11-18',
    frequency: 'bimonthly', frequency_source_evidence: null,
    cost_consumption: null, cost_non_consumption: null, vat: null, total: null
  };
  raw.problem_details = [
    ['issue_date', 'Data di emissione mancante'],
    ['identifier', 'Numero identificativo mancante'],
    ['service_postal_code', "CAP mancante nell'indirizzo di fornitura"]
  ].map(([field, message]) => ({ code: 'missing', fields: [field], message }));
  raw.problems = raw.problem_details.map(detail => detail.message);
  context.getSheetHeadersBySupply_ = () => ({ Water: [] });
  context.callGeminiForPdf_ = () => JSON.stringify(raw);
  context.sha256ForFile_ = () => 'report-bytes';
  context.logCatalogEvent_ = () => {};
  context.saveMutationJournal_ = () => {};
  context.checkpointMutationJournal_ = () => {};
  context.importUtilityInvoiceToSheet_ = () => assert.fail('Report must never write to Sheets');
  const year = {
    getId: () => 'report-folder-2026',
    getFilesByName: () => driveIterator([])
  };
  const root = { getFoldersByName: name => {
    assert.equal(name, 'Consumption Reports');
    return driveIterator([{ getFoldersByName: name => {
      assert.equal(name, '2026');
      return driveIterator([year]);
    } }]);
  } };
  let fileName = 'intake.pdf';
  let parent = root;
  const file = {
    getId: () => 'report-pdf',
    getName: () => fileName,
    getUrl: () => 'https://drive.test/report',
    getSize: () => 100,
    getBlob: () => ({}),
    setName: name => { fileName = name; },
    moveTo: folder => { parent = folder; },
    getParents: () => driveIterator([parent])
  };
  const result = context.processIntakeFile_(file, root, rootPolicy);
  assert.equal(result.status, 'ARCHIVED WITHOUT IMPORT', result.problem);
  assert.equal(result.destination, 'Consumption Reports/2026');
  assert.equal(fileName, '20261118 - SUPPLIER - Report - Water.pdf');
  assert.equal(parent, year);
  assert.equal(result.extracted.issue_date, '');

  for (const input of [
    { ...raw, period_start: null },
    { ...raw, period_end: '2026-08-31' },
    { ...raw, address_evidence: null },
    { ...raw, address_evidence: '—' },
    { ...raw, address_evidence: 'Cedar Meridian Boulevard 125, Rivermouthside' },
    { ...raw, address_evidence: 'Cedar Meridian Boulevard 1250, Rivermouth' },
    { ...raw, problems: ['The report period end is uncertain.'] },
    { ...raw, problems: ['Data di emissione mancante. Il periodo è incerto.'],
      problem_details: [{ code: 'missing', fields: ['issue_date'],
        message: 'Data di emissione mancante. Il periodo è incerto.' }] },
    { ...raw, document_type: 'Invoice' }
  ]) {
    const extracted = context.normalizeExtraction_(input, {}, rootPolicy);
    assert.equal(context.validateExtraction_(extracted).valid, false, input.address_evidence);
  }
  const unconfigured = context.normalizeExtraction_({
    ...raw, report_archive_template_: 'Untrusted folder'
  }, {}, 'Policy\n--- BEGIN APPROVED SUPPLIER PROFILE: SUPPLIER ---\n' + rootPolicy);
  assert.equal(context.validateExtraction_(unconfigured).valid, false);
  const dated = context.normalizeExtraction_({ ...raw, issue_date: '2027-01-02' },
    {}, rootPolicy);
  assert.equal(context.buildAssignedName_(dated), '20270102 - SUPPLIER - Report - Water.pdf');
  assert.throws(() => context.normalizeExtraction_({ ...raw }, {},
    rootPolicy.replace('Consumption Reports/{year}', '../Other')), /unsafe folder/);
  assert.throws(() => context.normalizeExtraction_({ ...raw }, {},
    rootPolicy + '\n' + rootPolicy), /one complete report-archive block/);
}

function testSingleFileNoPaidFallback() {
  const values = { GEMINI_BACKEND: 'gemini_api', GEMINI_API_KEY: 'synthetic-key',
    GEMINI_AUTO_VERTEX_FALLBACK: 'true',
    GEMINI_VERTEX_FALLBACK_UNTIL: String(Date.now() + 60000) };
  const writes = [];
  let billingEnabled = false;
  let lookupStatus = 200;
  const generationKeys = [];
  const context = loadCataloger({ PropertiesService: {
    getScriptProperties: () => ({ getProperty: key => values[key] || '', getProperties: () => ({}),
      setProperty: (...args) => writes.push(args) })
  }, UrlFetchApp: { fetch: (url, options) => {
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      generationKeys.push(options.headers['x-goog-api-key']);
      return mockedInteractionsResponse();
    }
    let body;
    let status = 200;
    if (url.startsWith('https://apikeys.googleapis.com/')) {
      status = lookupStatus;
      body = { parent: 'projects/123/locations/global', name: 'projects/123/locations/global/keys/key' };
    } else if (url.startsWith('https://cloudresourcemanager.googleapis.com/')) {
      body = { name: 'projects/123', projectId: 'test-project' };
    } else if (url.startsWith('https://cloudbilling.googleapis.com/')) {
      body = { name: 'projects/test-project/billingInfo', projectId: 'test-project', billingEnabled };
    } else { throw new Error('unexpected URL'); }
    return { getResponseCode: () => status, getContentText: () => JSON.stringify(body) };
  } } });
  assert.equal(context.getEffectiveGeminiBackend_(), 'vertex_ai');
  context.assertGeminiProjectHasNoBilling_();
  assert.equal(context.getGeminiNoPaidFallbackReadiness().ready, true);
  values.GEMINI_BACKEND = 'vertex_ai';
  assert.equal(context.getGeminiNoPaidFallbackReadiness().stage, 'backend');
  values.GEMINI_BACKEND = 'invalid-backend';
  assert.equal(context.getGeminiNoPaidFallbackReadiness().stage, 'backend');
  values.GEMINI_BACKEND = 'gemini_api';
  billingEnabled = true;
  const billingReadiness = context.getGeminiNoPaidFallbackReadiness();
  assert.equal(billingReadiness.ready, false);
  assert.equal(billingReadiness.stage, 'billing_state');
  assert.equal(billingReadiness.httpStatus, 200);
  assert.ok(!JSON.stringify(billingReadiness).includes('synthetic-key'));
  assert.throws(() => context.processSingleIntakeFileWithoutPaidFallback('synthetic-id'), /could not be verified/);
  billingEnabled = false;
  lookupStatus = 403;
  const lookupReadiness = context.getGeminiNoPaidFallbackReadiness();
  assert.equal(lookupReadiness.stage, 'key_lookup');
  assert.equal(lookupReadiness.httpStatus, 403);
  assert.throws(() => context.assertGeminiProjectHasNoBilling_(), /could not be verified/);
  lookupStatus = 200;
  const original = context.processSingleIntakeFileWithDeadline_;
  context.processSingleIntakeFileWithDeadline_ = (id, deadlineAt) => {
    assert.ok(deadlineAt > Date.now() && deadlineAt <= Date.now() + 280000);
    assert.equal(id, 'synthetic-id');
    assert.equal(context.getEffectiveGeminiBackend_(), 'gemini_api');
    values.GEMINI_API_KEY = 'rotated-synthetic-key';
    assert.equal(context.getGeminiExtractionApiKey_(), 'synthetic-key');
    context.buildExtractionPrompt_ = () => 'synthetic';
    context.describeFileForLog_ = () => ({});
    context.logCatalogEvent_ = () => {};
    context.callGeminiForPdfWithBackend_({ getBytes: () => [1] }, {}, '', {},
      'gemini_api', '', null, null, 'gemini-test', false, Date.now() + 1000000);
    assert.deepEqual(generationKeys, ['synthetic-key']);
    values.GEMINI_API_KEY = 'synthetic-key';
    assert.equal(context.isAutomaticVertexFallbackEnabled_(), false);
    assert.throws(() => context.activateTemporaryVertexFallback_({}, 'quota'), /disabled/);
    assert.throws(() => context.callGeminiForPdfWithBackend_({}, {}, '', {}, 'vertex_ai'), /disabled/);
    const file = { getId: () => 'synthetic-id', getLastUpdated: () => new Date(123), getSize: () => 10 };
    const state = {};
    context.markIntakeFileProcessing_(state, file);
    assert.equal(state['synthetic-id'].noPaidFallback, true);
    context.recordIntakeFileOutcome_(state, file, { status: 'ERROR' });
    assert.equal(state['synthetic-id'].noPaidFallback, true);
    context.hasMutationJournal_ = () => false;
    assert.equal(context.shouldProcessIntakeFile_(file, state, 'manual_retry'), false);
    file.getLastUpdated = () => new Date(456);
    assert.equal(context.shouldProcessIntakeFile_(file, state, 'daily'), false);
    context.recordIntakeFileOutcome_(state, file, { status: 'ERROR' });
    context.markIntakeFileProcessing_(state, file);
    assert.equal(state['synthetic-id'].noPaidFallback, true);
    assert.equal(context.shouldProcessIntakeFile_(file, state, 'daily'), false);
    state['synthetic-id'] = { status: 'DEFERRED', noPaidFallback: true, nextRetryAt: 1,
      overloadFailureCount: 1, deferredReason: 'gemini-api-high-demand' };
    assert.equal(context.getDueGeminiOverloadRetryFileIds_(state, Date.now()).length, 0);
    file.getName = () => 'synthetic.pdf';
    file.getUrl = () => 'https://example.invalid/synthetic';
    context.sha256ForFile_ = () => 'synthetic-hash';
    context.extractUtilityDataWithRepair_ = () => {
      const error = new Error('synthetic overload');
      error.geminiOverloadDeferred = true;
      throw error;
    };
    const result = context.processIntakeFile_(file, {}, '', Date.now() + 60000);
    assert.equal(result.status, 'BLOCKED NEEDS REVIEW');
    assert.match(result.recommendedAction, /without paid fallback/);
    return 'processed';
  };
  assert.equal(context.processSingleIntakeFileWithoutPaidFallback('synthetic-id'), 'processed');
  assert.equal(context.getEffectiveGeminiBackend_(), 'vertex_ai');
  values.GEMINI_API_KEY = 'rotated-synthetic-key';
  assert.equal(context.getGeminiExtractionApiKey_(), 'rotated-synthetic-key');
  values.GEMINI_API_KEY = 'synthetic-key';
  context.processSingleIntakeFileWithDeadline_ = () => { throw new Error('synthetic failure'); };
  assert.throws(() => context.processSingleIntakeFileWithoutPaidFallback('synthetic-id'), /synthetic failure/);
  assert.equal(context.isAutomaticVertexFallbackEnabled_(), true);
  assert.deepEqual(writes, []);
  values.GEMINI_BACKEND = 'vertex_ai';
  assert.throws(() => context.processSingleIntakeFileWithoutPaidFallback('synthetic-id'), /requires/);
  assert.throws(() => context.processSingleIntakeFileWithoutPaidFallback(''), /file ID/);
  assert.throws(() => context.processSingleIntakeFileWithoutPaidFallback('synthetic-id', {}), /file ID/);
  context.processSingleIntakeFileWithDeadline_ = original;
}

testSingleFileNoPaidFallback();

function testRestrictedBillingPreflightUsesOneDeadline() {
  let now = 100000;
  let requests = 0;
  class FakeDate extends Date { static now() { return now; } }
  const c = loadCataloger({ Date: FakeDate, UrlFetchApp: { fetch: () => {
    requests += 1;
    now += 260000;
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify({
      parent: 'projects/123/locations/global', name: 'projects/123/locations/global/keys/key'
    }) };
  } } });
  c.getScriptProperty_ = key => ({ GEMINI_API_KEY: 'synthetic-key', GEMINI_BACKEND: 'gemini_api' })[key] || '';
  c.processSingleIntakeFileWithDeadline_ = () => { throw new Error('must not start processing'); };
  assert.throws(() => c.processSingleIntakeFileWithoutPaidFallback('synthetic-id'),
    error => error.extractionRepairDeferred === true);
  assert.equal(requests, 1, 'No additional preflight calls after the shared budget expires');
  now = 100000;
  c.assertGeminiProjectHasNoBilling_ = () => { now += 100000; return 'synthetic-key'; };
  c.processSingleIntakeFileWithDeadline_ = (id, deadline) => {
    assert.equal(id, 'synthetic-id');
    assert.equal(deadline, 380000, 'Preflight time is included in the original deadline');
  };
  c.processSingleIntakeFileWithoutPaidFallback('synthetic-id');
}

testRestrictedBillingPreflightUsesOneDeadline();


console.log('Utilities cataloging tests passed.');

function testSourceVerifiedRecovery() {
  const hash = 'a'.repeat(64);
  for (const supplier of ['SUPPLIER', 'ANOTHER SUPPLIER']) {
    const f = createReviewImportLifecycleFixture();
    const c = f.context;
    c.sha256ForFile_ = () => hash;
    c.getSheetHeadersBySupply_ = () => ({ Water: f.layout.headers });
    c.normalizeSupplier_ = value => String(value || '').trim().toUpperCase();
    c.normalizeSupplyType_ = value => value;
    c.classifyAddress_ = () => 'import';
    c.getConfiguredSecondaryInvoiceHeaders_ = () => [];
    c.inferInvoiceFrequency_ = () => {};
    const realDefaults = c.applyApprovedProfileFieldDefaults_;
    c.applyApprovedProfileFieldDefaults_ = () => {};
    c.validateServiceIdentityForInvoice_ = () => ({ valid: true });
    c.validateTargetSheetValues_ = () => ({ valid: true });
    const contract = c.parseInvoiceContract_('```invoice-contract\n' + JSON.stringify({
      version: 1, supplies: ['Water'], tax_inclusive: true,
      components: ['base', 'fee', 'tax'].map(id => ({ id })),
      checks: [{ total: 'field:total', parts: ['base', 'fee', 'tax'] }],
      defaults: [{ header: 'Collection charges', value: 0, aliases: ['Collection fee'] }]
    }) + '\n```');
    c.getApprovedInvoiceContract_ = (_policy, e) => e.supplier === supplier ? contract : null;
    const raw = { ...validInvoice(), supplier, source_components: [
      { id: 'base', amount: 10, source_evidence: 'printed' },
      { id: 'fee', amount: 2, source_evidence: 'printed' },
      { id: 'tax', amount: 2.64, source_evidence: 'printed' }
    ] };
    const evidence = Object.fromEntries(Object.keys(raw).map(key => [key, 'reviewed quote']));
    evidence.vat = 'VAT 2.64';
    for (const id of ['base', 'fee', 'tax']) { evidence['source_components:' + id] = 'printed ' + id; }
    const manifest = { version: 1, method: 'local-pdf-text-v1', reviewed: true,
      sha256: hash, extraction: raw, evidence };
    const prepare = value => c.prepareSourceVerifiedInvoice_(f.file, JSON.stringify(value), '', Date.now() + 120000);
    assert.throws(() => prepare({ ...manifest, sha256: 'b'.repeat(64) }), /does not match/);
    assert.throws(() => prepare({ ...manifest, reviewed: false }), /does not match/);
    assert.throws(() => prepare({ ...manifest, evidence: {} }), /source quote|source evidence/);
    assert.throws(() => prepare({ ...manifest, extraction: { ...raw, supplier: 'UNKNOWN' } }), /approved invoice contract/);
    assert.throws(() => prepare({ ...manifest, extraction: { ...raw, total: 99 } }), /contract failed/);
    assert.throws(() => prepare({ ...manifest, extraction: { ...raw, injected: true } }), /complete reviewed/);
    for (const key of ['__proto__', 'constructor', 'toString']) {
      const injected = JSON.parse(JSON.stringify(raw).slice(0, -1) + ',"' + key + '":{}}');
      assert.throws(() => prepare({ ...manifest, extraction: injected }), /complete reviewed/);
    }
    assert.throws(() => prepare({ ...manifest, extraction: { ...raw, vat: 0 },
      evidence: { ...evidence, vat: 'Unrelated 0' } }), /tax-labelled/);
    c.applyApprovedProfileFieldDefaults_ = realDefaults;
    c.getSheetHeadersBySupply_ = () => ({ Water: f.layout.headers.concat(['Collection charges']) });
    const withAbsence = { ...manifest, profile_absences: [
      { header: 'Collection charges', labels: ['Collection charges', 'Collection fee'] }
    ] };
    const defaulted = prepare(withAbsence);
    assert.equal(defaulted.extracted.sheet_values.find(x => x.header === 'Collection charges').value, 0);
    assert.throws(() => prepare({ ...withAbsence, extraction: { ...raw,
      sheet_values: [{ header: 'Collection fee', value: 1 }] },
      evidence: { ...evidence, 'sheet_values:Collection fee': 'Collection fee 1' } }),
    /does not authorize this absence/);
    c.applyApprovedProfileFieldDefaults_ = () => {};
    const prepared = prepare(manifest);
    assert.equal(prepared.validation.valid, true);
    c.extractUtilityData_ = () => { throw Error('Model must not be called'); };
    let note = '';
    const originalRange = f.sheet.getRange;
    f.sheet.getRange = (...args) => {
      const range = originalRange(...args);
      return { ...range, setNote: value => { note = value; }, getNote: () => note };
    };
    const result = c.processIntakeFile_(f.file, f.root, '', Date.now() + 120000, null, prepared);
    assert.equal(result.status, 'IMPORTED', JSON.stringify(result));
    assert.equal(f.isInserted(), true);
    assert.equal(f.parentId(), 'archive');
    assert.match(note, new RegExp(hash));
    assert.equal(f.calls(), 0);
  }

  const f = createReviewImportLifecycleFixture();
  const c = f.context;
  c.sha256ForFile_ = () => hash;
  c.extractUtilityData_ = () => { throw Error('Model must not be called'); };
  const originalRange = f.sheet.getRange;
  f.sheet.getRange = (...args) => ({ ...originalRange(...args),
    setNote: () => { throw Error('note write failed'); } });
  const result = c.processIntakeFile_(f.file, f.root, '', Date.now() + 120000, null, {
    extracted: validInvoice(), validation: { valid: true }, verification: { sha256: hash }
  });
  assert.equal(result.status, 'ERROR');
  assert.equal(f.isInserted(), false);
  assert.equal(f.parentId(), 'root');
  assert.equal(f.name(), 'invoice.pdf');
}
testSourceVerifiedRecovery();

function testSourceRecoveryEntryPoints() {
  const hash = 'a'.repeat(64);
  for (const scenario of ['preview', 'import', 'duplicate', 'existing', 'journal', 'pending']) {
    const f = createReviewImportLifecycleFixture();
    const c = f.context;
    c.DriveApp.getFolderById = () => f.root;
    c.assertCatalogConfiguration_ = options => assert.equal(options.withoutModel, true);
    c.withCatalogProcessingLock_ = (_name, run) => run();
    c.isDirectIntakePdf_ = () => true;
    c.hasMutationJournal_ = () => scenario === 'journal';
    c.loadTrustedExtractionPolicy_ = () => 'approved';
    c.prepareSourceVerifiedInvoice_ = () => ({ extracted: validInvoice(),
      validation: { valid: true }, verification: { method: 'local-pdf-text-v1', sha256: hash } });
    c.sha256ForFile_ = () => hash;
    c.findDuplicate_ = () => ({ status: scenario === 'duplicate' ? 'conflict' : 'none' });
    c.assertSourceNotImportedInConfiguredSheets_ = () => {
      if (scenario === 'existing') { throw Error('Source already imported'); }
    };
    c.extractUtilityData_ = () => { throw Error('Model must not be called'); };
    c.addOperatorLinksToResult_ = () => {};
    c.finalizeCatalogResults_ = () => {};
    if (scenario === 'pending') { f.store.PENDING_REPORT_unrelated = '{}'; }
    const originalRange = f.sheet.getRange;
    let note = '';
    f.sheet.getRange = (...args) => ({ ...originalRange(...args),
      setNote: value => { note = value; }, getNote: () => note });
    if (scenario === 'preview') {
      assert.equal(c.previewSourceVerifiedInvoiceRecovery(f.file.getId(), '{}').status, 'VERIFIED');
      assert.equal(f.isInserted(), false);
    } else if (scenario === 'import') {
      const result = c.importSourceVerifiedInvoiceRecovery(f.file.getId(), '{}');
      assert.equal(result.status, 'IMPORTED');
      assert.equal(result.sourceVerification.sha256, hash);
      assert.equal(f.calls(), 0);
    } else {
      assert.throws(() => c.importSourceVerifiedInvoiceRecovery(f.file.getId(), '{}'));
      assert.equal(f.isInserted(), false);
      assert.equal(f.parentId(), 'root');
      assert.equal(f.calls(), 0);
    }
  }
}
testSourceRecoveryEntryPoints();

function testSourceRecoveryChecksEveryConfiguredSheet() {
  const c = loadCataloger();
  c.getAutomationConfig_ = () => ({ sheet_by_supply: { Water: 'Water', Gas: 'Gas' } });
  c.getSpreadsheetId_ = () => 'book';
  c.getSheetLayout_ = () => ({ headerRow: 1, lookup: { source: 1 } });
  c.findHeaderIndex_ = () => 1;
  let linked = false;
  c.SpreadsheetApp.openById = () => ({ getSheetByName: name => ({
    getLastRow: () => 2,
    getRange: () => ({ getFormulas: () => [['']], getDisplayValues: () => [['']],
      getRichTextValues: () => [[{ getRuns: () => [{ getLinkUrl: () =>
        linked && name === 'Gas' ? 'https://drive.test/source-id' : '' }] }]] })
  }) });
  assert.doesNotThrow(() => c.assertSourceNotImportedInConfiguredSheets_('source-id', 'Water'));
  linked = true;
  assert.throws(() => c.assertSourceNotImportedInConfiguredSheets_('source-id', 'Water'), /already contains/);
}
testSourceRecoveryChecksEveryConfiguredSheet();
