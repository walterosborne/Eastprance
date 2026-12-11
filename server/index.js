import cors from 'cors';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  createTimer,
  formatDuration,
  logDebug,
  logDebugJson,
  logError
} from './debugLogger.js';
import {
  buildHeadersDebugPayload,
  renderHeadersDebugPage
} from './diagnostics/headerDiagnostics.js';
import {
  buildLaborDiagnosticsPayload,
  renderLaborDiagnosticsPage
} from './diagnostics/laborDiagnostics.js';
import {
  readDbmDiagnostics,
  renderDbmDiagnosticsPage
} from './diagnostics/dbmDiagnostics.js';
import {
  readDbmDiagnosticsFast,
  renderDbmDiagnosticsFastPage
} from './diagnostics/dbmDiagnosticsFast.js';
import { resolveApiHostConfig } from '../shared/apiHost.mjs';
import { readControllableCostsData } from './controllableCostsRepository.js';
import { buildCostTestDiagnostics } from './diagnostics/costTestDiagnostics.js';
import {
  readControllableCostsDatabricksData,
  readControllableCostsDatabricksRawData,
  readControllableCostsDatabricksNewData
} from './controllableCostsDatabricksRepository.js';
import { readControllableCostsHanaData } from './controllableCostsHanaRepository.js';
import { readControllableCostsNewData } from './controllableCostsNewRepository.js';
import { readCurrentUser } from './currentUserRepository.js';
import {
  clearDashboardPreset,
  readDashboardPresetsOverview,
  saveDashboardPreset
} from './dashboardPresetsRepository.js';
import {
  applyFacilityGroupingsToPayload,
  readFacilityGroupingHierarchy
} from './facilityGroupingsRepository.js';
import { applyDivisionGroupingsToPayload, getDivisionGroupings, getDivisionGroupingRules, divisionIsExcluded, groupedDivision } from './divisionGroupingsRepository.js';
import { applyBuGroupingsToPayload, readBuGroupingTitles } from './buGroupingsRepository.js';
import { readLaborDatabricksData } from './laborDatabricksRepository.js';
import { readLaborUtilizationData } from './laborUtilizationRepository.js';
import { readLaborUtilizationHanaData } from './laborUtilizationHanaRepository.js';
import { startLaborRefreshScheduler } from './laborSnapshotRefresh.js';
import { getLaborSnapshotSource, readLaborUtilizationNewData } from './laborUtilizationNewRepository.js';
import { readLaborDashboardResponse, startLaborDashboardCache } from './laborDashboardCache.js';
import { readOtdData } from './otdRepository.js';
import { readCustomerEscapesData } from './customerEscapesRepository.js';
import {
  getSafetyMetricPayload,
  readSafetyEventMetricsData,
  buildNmfrDataset,
  readSafetyNmfrData
} from './sifRepository.js';
import { closeDatabaseConnection } from './sqlConnection.js';
import {
  AUTHENTICATION_EXPIRED_ERROR,
  IDENTITY_DIAGNOSTICS_VERSION,
  getEntraApplicationConfig,
  getMicrosoftGraphProfile,
  getRequestIdentityLogSummary
} from './requestIdentity.js';
import {
  getCachedSqlDataset,
  registerSqlDatasetCache,
  startSqlDatasetCacheScheduler,
  stopSqlDatasetCacheScheduler,
  warmAllSqlDatasetCaches
} from './sqlDatasetCache.js';

const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const clientDistPath = path.resolve(__dirname, '../client/dist');
const LEGACY_COST_DATASET_ENABLED = false;
const LEGACY_LABOR_DATASET_ENABLED = false;
const SQL_COST_DATASET_ENABLED = false;
const CONTROLLABLE_COSTS_HANA_DATASET_ENABLED = false;
const DATABRICKS_PROCESSED_COST_DATASET_ENABLED = false;
const CONTROLLABLE_COSTS_DATABRICKS_DATASET_ENABLED = true;
const DATABRICKS_RAW_COST_DATASET_ENABLED = false;
const LABOR_HANA_DATASET_ENABLED = false;
const LABOR_DATABRICKS_DATASET_ENABLED = false;
let requestCounter = 0;

function getResponseErrorStatus(error, fallbackStatus = 500) {
  const statusCode = Number(error?.statusCode);

  return Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599
    ? statusCode
    : fallbackStatus;
}

function sendAuthenticationAwareError(response, error, fallbackPayload, fallbackStatus = 500) {
  if (
    error?.code === AUTHENTICATION_EXPIRED_ERROR
    && error?.reauthenticate === true
  ) {
    response.status(401).json({
      error: AUTHENTICATION_EXPIRED_ERROR,
      reauthenticate: true
    });
    return;
  }

  response.status(getResponseErrorStatus(error, fallbackStatus)).json(fallbackPayload);
}

if (LEGACY_COST_DATASET_ENABLED) {
  registerSqlDatasetCache('controllable-costs', readControllableCostsData);
}
if (CONTROLLABLE_COSTS_HANA_DATASET_ENABLED) {
  registerSqlDatasetCache('controllable-costs-hana', readControllableCostsHanaData);
}
if (CONTROLLABLE_COSTS_DATABRICKS_DATASET_ENABLED) {
  if (DATABRICKS_PROCESSED_COST_DATASET_ENABLED) {
    registerSqlDatasetCache('controllable-costs-databricks', readControllableCostsDatabricksData);
  }
  if (DATABRICKS_RAW_COST_DATASET_ENABLED) {
    registerSqlDatasetCache(
      'controllable-costs-databricks-raw',
      readControllableCostsDatabricksRawData
    );
  }
  registerSqlDatasetCache(
    'controllable-costs-databricks-new',
    readControllableCostsDatabricksNewData
  );
}
registerSqlDatasetCache('otd', readOtdData);
registerSqlDatasetCache('customer-escapes', readCustomerEscapesData);
if (LEGACY_LABOR_DATASET_ENABLED) {
  registerSqlDatasetCache('labor', readLaborUtilizationData);
}
if (LABOR_DATABRICKS_DATASET_ENABLED) {
  registerSqlDatasetCache('labor-databricks', readLaborDatabricksData);
}
if (LABOR_HANA_DATASET_ENABLED) {
  registerSqlDatasetCache('labor-hana', readLaborUtilizationHanaData);
}
registerSqlDatasetCache('safety-incidents', readSafetyEventMetricsData);
registerSqlDatasetCache('safety-nmfr', readSafetyNmfrData);

// Keep local diagnostics ahead of CORS and the SPA catch-all.
app.use(['/labor-test', '/outlier-test', '/requirements-test', '/nmfr-test'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const dev = process.env.NODE_ENV === 'development'
    || (!process.env.NODE_ENV && process.env.npm_lifecycle_event === 'dev');
  const loopback = /^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/i;
  const forwarded = String(req.get('x-forwarded-for') || '').split(',').map(ip => ip.trim()).filter(Boolean);
  const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.get('host') || '');
  if (!dev || !localHost || !loopback.test(req.socket.remoteAddress)
      || forwarded.some(ip => !loopback.test(ip)) || req.get('sec-fetch-site') === 'cross-site'
      || req.method !== 'GET' || req.path !== '/') {
    return res.sendStatus(404);
  }
  res.set('X-Frame-Options', 'DENY');
  return next();
});

app.get('/labor-test', async (req, res) => {
  try {
    const { renderLaborRosterComparison } = await import('./diagnostics/laborRosterComparison.js');
    const html = await renderLaborRosterComparison();
    return res.type('html').send(html);
  } catch (error) {
    logError('labor-test', 'Labor roster comparison failed.', error);
    return res.status(500).type('text').send('Labor comparison failed: ' + error.message);
  }
});

async function readNmfrReportData() {
  const [dataset, rules] = await Promise.all([getCachedSqlDataset('safety-nmfr'), getDivisionGroupingRules()]);
  return buildNmfrDataset(dataset, name => divisionIsExcluded(name, rules) ? null : groupedDivision(name, rules.lookup));
}

async function readDashboardNmfr() {
  const { payload } = await readNmfrReportData();
  // An unpublished month still contributes reported events to the workbook's rolling count.
  const rows = payload.rows.filter(row => row.employee_count > 0);
  return { ...payload, rows, rowCount: rows.length };
}

app.get('/nmfr-test', async (req, res) => {
  try {
    const { renderNmfrTestPage, buildNmfrTestWorkbook } = await import('./diagnostics/nmfrReport.js');
    if (req.query.download === undefined) return res.type('html').send(renderNmfrTestPage());
    if (req.query.download !== 'xlsx') return res.sendStatus(404);
    const { payload, months } = await readNmfrReportData();
    const grouped = await applyFacilityGroupingsToPayload(payload, 'nmfr');
    const divisions = await applyDivisionGroupingsToPayload(grouped);
    if (divisions.divisionGroupingWarning) throw new Error(divisions.divisionGroupingWarning);
    const workbook = buildNmfrTestWorkbook(divisions.rows, months);
    return res.attachment('qmi-nmfr-monthly.xlsx').send(workbook);
  } catch (error) {
    logError('nmfr-test', 'Unable to generate NMFR report.', error);
    return res.status(500).type('text').send('Unable to generate the NMFR report. Please retry.');
  }
});

const reportSource = Symbol('requirements source row');

async function readRequirementsRows(card, keepSource = false) {
  let payload;
  if (keepSource && card.id === 'cost') {
    payload = await readControllableCostsDatabricksNewData({ reportOnly: true });
  } else if (keepSource && card.id === 'escapes') {
    payload = await readCustomerEscapesData({ reportOnly: true });
  } else if (card.id === 'nmfr') {
    payload = await readDashboardNmfr();
  } else if (card.safetyCache) {
    payload = getSafetyMetricPayload(await getCachedSqlDataset(card.safetyCache), card.metric);
  } else if (card.scope === 'labor-new') {
    payload = await readLaborUtilizationNewData();
  } else {
    payload = await getCachedSqlDataset(card.scope);
  }
  // Keep each input row linked through mapping and exclusion, including duplicate records.
  const rows = card.id === 'otd' ? payload.rows.map(row => ({ ...row, sourceSite: row.site }))
    : keepSource ? payload.rows.map(row => ({
    ...row,
    [reportSource]: card.scope === 'labor-new' ? getLaborSnapshotSource(row) : row.reportSource
  })) : payload.rows;
  const facilities = await applyFacilityGroupingsToPayload({ rows }, card.scope);
  const grouped = await applyBuGroupingsToPayload(facilities, card.scope);
  if (grouped.businessUnitGroupingWarning) throw new Error(grouped.businessUnitGroupingWarning);
  const divisions = await applyDivisionGroupingsToPayload(grouped, undefined, card.scope);
  if (divisions.divisionGroupingWarning) throw new Error(divisions.divisionGroupingWarning);
  return divisions.rows;
}

app.get('/requirements-test', async (req, res) => {
  try {
    const { findRequirementsCard, renderRequirementsPage, buildRequirementsWorkbook, buildCardMappingWorkbook, buildMissingDataWorkbook } =
      await import('./diagnostics/requirementsReport.js');
    if (req.query.report === 'missing-data') {
      const workbook = await buildMissingDataWorkbook(
        card => readRequirementsRows(card, true), row => row[reportSource]
      );
      return res.attachment('qmi-missing-data.xlsx').send(workbook);
    }
    if (req.query.report === 'card-mapping') {
      const workbook = await buildCardMappingWorkbook(readRequirementsRows);
      return res.attachment('qmi-card-mapping.xlsx').send(workbook);
    }
    if (req.query.card === undefined) return res.type('html').send(renderRequirementsPage());
    const card = findRequirementsCard(req.query.card);
    if (!card) return res.sendStatus(404);

    const workbook = buildRequirementsWorkbook(card, await readRequirementsRows(card));
    return res.attachment(`qmi-1.0-${card.id}-mapping.xlsx`).send(workbook);
  } catch (error) {
    logError('requirements-test', 'Unable to generate the requirements workbook.', error);
    return res.status(500).type('text').send('Unable to generate the requirements workbook. Please retry.');
  }
});

app.get('/outlier-test', async (_req, res) => {
  try {
    const { renderOutlierReport } = await import('./diagnostics/outlierReport.js');
    return res.type('html').send(await renderOutlierReport());
  } catch (error) {
    logError('outlier-test', 'Unable to render the outlier report.', error);
    return res.status(500).type('text').send('Unable to render the outlier report.');
  }
});

app.use(cors());
app.use(express.json());
app.use((request, response, next) => {
  if (!request.path.startsWith('/api')) {
    next();
    return;
  }

  const requestId = ++requestCounter;
  const stopTimer = createTimer();

  request.requestId = requestId;

  logDebug('api', `#${requestId} ${request.method} ${request.path} started.`);

  if (
    request.path === '/api/current-user'
    || request.path === '/api/entra-identity-debug'
    || request.path === '/api/headers'
    || request.path.startsWith('/api/dashboard-presets')
  ) {
    logDebugJson(
      'entra-debug',
      'Auth-sensitive API request received.',
      getRequestIdentityLogSummary(request)
    );
  }

  response.on('finish', () => {
    logDebug('api', `#${requestId} ${request.method} ${request.path} completed.`, {
      statusCode: response.statusCode,
      duration: formatDuration(stopTimer())
    });
  });

  next();
});

async function sendDatasetResponse(request, response, scope, loadDataset, failureMessage) {
  const stopTimer = createTimer();

  logDebug(scope, `Handling request #${request.requestId ?? 'n/a'}.`);

  try {
    const payload = await loadDataset();
    const facilityGroupedPayload = await applyFacilityGroupingsToPayload(payload, scope);
    const buGroupedPayload = await applyBuGroupingsToPayload(facilityGroupedPayload, scope);
    if (buGroupedPayload.businessUnitGroupingWarning) throw new Error(buGroupedPayload.businessUnitGroupingWarning);
    const groupedPayload = await applyDivisionGroupingsToPayload(buGroupedPayload, undefined, scope);
    if (groupedPayload.divisionGroupingWarning) throw new Error(groupedPayload.divisionGroupingWarning);

    logDebug(scope, `Request #${request.requestId ?? 'n/a'} loaded dataset.`, {
      source: groupedPayload.source,
      rowCount: groupedPayload.rowCount,
      tableName: groupedPayload.tableName,
      fileName: groupedPayload.fileName,
      duration: formatDuration(stopTimer())
    });

    response.json(groupedPayload);
  } catch (error) {
    logError(scope, `Request #${request.requestId ?? 'n/a'} failed.`, error, {
      duration: formatDuration(stopTimer())
    });

    response.status(500).json({
      message: failureMessage,
      error: error.message
    });
  }
}

app.get('/api/facility-groupings', async (request, response) => {
  await sendDatasetResponse(
    request,
    response,
    'facility-groupings',
    readFacilityGroupingHierarchy,
    'Unable to read facility groupings.'
  );
});

app.get('/api/division-groupings', async (_request, response) => {
  try {
    response.json({ aliases: Object.fromEntries(await getDivisionGroupings()) });
  } catch (error) {
    logError('division-groupings', 'Unable to read division groupings.', error);
    response.status(503).json({ message: 'Unable to read division groupings.' });
  }
});

app.get('/api/bu-groupings', async (request, response) => {
  await sendDatasetResponse(
    request,
    response,
    'bu-groupings',
    readBuGroupingTitles,
    'Unable to read BU groupings.'
  );
});

app.get('/api/health', (_request, response) => {
  const entraConfig = getEntraApplicationConfig();

  response.json({
    message: 'Express backend is running.',
    timestamp: new Date().toISOString(),
    authDiagnostics: {
      version: IDENTITY_DIAGNOSTICS_VERSION,
      applicationIdConfigured: Boolean(entraConfig.applicationId),
      objectIdConfigured: Boolean(entraConfig.objectId),
      directoryIdConfigured: Boolean(entraConfig.directoryId)
    }
  });
});

// Temporary diagnostic endpoint for inspecting the authenticated Graph profile.
app.get('/api/entra-identity-debug', async (request, response) => {
  const stopTimer = createTimer();

  try {
    const { profile } = await getMicrosoftGraphProfile(request);

    response.json(profile);
    logDebug('entra-identity-debug', `Graph identity resolved for API request #${request.requestId ?? 'n/a'}.`, {
      duration: formatDuration(stopTimer())
    });
  } catch (error) {
    const statusCode = Number.isInteger(error.statusCode)
      && error.statusCode >= 400
      && error.statusCode <= 599
      ? error.statusCode
      : 502;

    logError('entra-identity-debug', `Graph request failed for API request #${request.requestId ?? 'n/a'}.`, error, {
      statusCode,
      duration: formatDuration(stopTimer())
    });
    sendAuthenticationAwareError(
      response,
      error,
      { message: error.message },
      statusCode
    );
  }
});

app.get('/api/current-user', async (request, response) => {
  const stopTimer = createTimer();

  logDebug('current-user', `Handling request #${request.requestId ?? 'n/a'}.`);

  try {
    const currentUser = await readCurrentUser(request);

    response.json({
      currentUser
    });

    logDebug('current-user', `Request #${request.requestId ?? 'n/a'} resolved current user.`, {
      myId: currentUser.my_id,
      source: currentUser.source,
      duration: formatDuration(stopTimer())
    });
  } catch (error) {
    logError('current-user', `Request #${request.requestId ?? 'n/a'} failed.`, error, {
      duration: formatDuration(stopTimer())
    });

    sendAuthenticationAwareError(response, error, {
      message: 'Unable to resolve the current user.',
      error: error.message,
      requestId: request.requestId ?? null,
      authDiagnosticsVersion: IDENTITY_DIAGNOSTICS_VERSION
    });
  }
});

app.get('/api/dashboard-presets', async (request, response) => {
  const stopTimer = createTimer();

  logDebug('presets', `Handling request #${request.requestId ?? 'n/a'}.`);

  try {
    const currentUser = await readCurrentUser(request);
    const presetsOverview = await readDashboardPresetsOverview(currentUser);

    response.json({
      currentUser,
      ...presetsOverview
    });

    logDebug('presets', `Request #${request.requestId ?? 'n/a'} loaded presets overview.`, {
      myId: currentUser.my_id,
      presetCount: presetsOverview.presets.length,
      storageAvailable: presetsOverview.storageAvailable,
      duration: formatDuration(stopTimer())
    });
  } catch (error) {
    logError('presets', `Request #${request.requestId ?? 'n/a'} failed.`, error, {
      duration: formatDuration(stopTimer())
    });

    sendAuthenticationAwareError(response, error, {
      message: 'Unable to load dashboard presets.',
      error: error.message,
      requestId: request.requestId ?? null,
      authDiagnosticsVersion: IDENTITY_DIAGNOSTICS_VERSION
    });
  }
});

app.delete('/api/dashboard-presets/:slot', async (request, response) => {
  try {
    const currentUser = await readCurrentUser(request);
    const presets = await clearDashboardPreset(currentUser, request.params.slot);
    response.json({ presets });
  } catch (error) {
    sendAuthenticationAwareError(response, error, {
      message: 'Unable to clear dashboard preset.',
      error: error.message,
      requestId: request.requestId ?? null,
      authDiagnosticsVersion: IDENTITY_DIAGNOSTICS_VERSION
    });
  }
});

app.put('/api/dashboard-presets/:slot', async (request, response) => {
  const stopTimer = createTimer();

  logDebug('presets', `Handling request #${request.requestId ?? 'n/a'} save request.`, {
    slot: request.params.slot
  });

  try {
    const currentUser = await readCurrentUser(request);
    const { name, state } = request.body ?? {};
    const result = await saveDashboardPreset(currentUser, request.params.slot, name, state);

    response.json({
      currentUser,
      storageAvailable: true,
      storageMessage: '',
      preset: result.preset,
      presets: result.presets
    });

    logDebug('presets', `Request #${request.requestId ?? 'n/a'} saved dashboard preset.`, {
      myId: currentUser.my_id,
      slot: request.params.slot,
      presetCount: result.presets.length,
      duration: formatDuration(stopTimer())
    });
  } catch (error) {
    logError('presets', `Request #${request.requestId ?? 'n/a'} save failed.`, error, {
      duration: formatDuration(stopTimer())
    });

    sendAuthenticationAwareError(response, error, {
      message: 'Unable to save dashboard preset.',
      error: error.message,
      requestId: request.requestId ?? null,
      authDiagnosticsVersion: IDENTITY_DIAGNOSTICS_VERSION
    });
  }
});

app.get(['/headers', '/api/headers'], async (request, response) => {
  try {
    const payload = await buildHeadersDebugPayload(request);
    const wantsJson = request.path.startsWith('/api/')
      || String(request.query.format || '').toLowerCase() === 'json'
      || String(request.get('accept') || '').includes('application/json');

    if (wantsJson) {
      response.type('application/json').send(`${JSON.stringify(payload, null, 2)}\n`);
      return;
    }

    response.type('text/html').send(renderHeadersDebugPage(payload));
  } catch (error) {
    logError('headers', 'Unable to build header diagnostics.', error);
    response.status(500).json({
      message: 'Unable to build header diagnostics.'
    });
  }
});

if (LEGACY_LABOR_DATASET_ENABLED) {
  app.get(['/labor-diagnostics', '/api/labor-diagnostics'], async (request, response) => {
    const stopTimer = createTimer();

    try {
      const [oldPayload, newPayload] = await Promise.all([
        getCachedSqlDataset('labor'),
        readLaborUtilizationNewData()
      ]);
      const payload = buildLaborDiagnosticsPayload(oldPayload, newPayload);
      const wantsJson = request.path.startsWith('/api/')
        || String(request.query.format || '').toLowerCase() === 'json'
        || String(request.get('accept') || '').includes('application/json');

      logDebug('labor-diagnostics', 'Labor source comparison completed.', {
        oldRowCount: payload.sources.old.rowCount,
        newRowCount: payload.sources.new.rowCount,
        commonMonthCount: payload.comparisonWindow.commonMonths.length,
        duration: formatDuration(stopTimer())
      });

      if (wantsJson) {
        response.type('application/json').send(`${JSON.stringify(payload, null, 2)}\n`);
        return;
      }

      response.type('text/html').send(renderLaborDiagnosticsPage(payload));
    } catch (error) {
      logError('labor-diagnostics', 'Unable to build labor diagnostics.', error, {
        duration: formatDuration(stopTimer())
      });
      response.status(500).json({
        message: 'Unable to build labor diagnostics.',
        error: error.message
      });
    }
  });
}

app.get(['/dbm-diagnostics', '/api/dbm-diagnostics'], async (request, response) => {
  try {
    const payload = await readDbmDiagnosticsFast();
    const wantsJson = request.path.startsWith('/api/')
      || String(request.query.format || '').toLowerCase() === 'json'
      || String(request.get('accept') || '').includes('application/json');

    if (wantsJson) {
      response.json(payload);
      return;
    }

    response.type('text/html').send(renderDbmDiagnosticsFastPage(payload));
  } catch (error) {
    logError('dbm-diagnostics-fast', 'Unable to render fast DBM diagnostics.', error);
    response.status(500).json({
      message: 'Unable to render fast DBM diagnostics.',
      error: error.message
    });
  }
});

app.get(['/dbm-diagnostics-full', '/api/dbm-diagnostics-full'], async (request, response) => {
  try {
    const payload = await readDbmDiagnostics();
    const wantsJson = request.path.startsWith('/api/')
      || String(request.query.format || '').toLowerCase() === 'json'
      || String(request.get('accept') || '').includes('application/json');

    if (wantsJson) {
      response.json(payload);
      return;
    }

    response.type('text/html').send(renderDbmDiagnosticsPage(payload));
  } catch (error) {
    logError('dbm-diagnostics-full', 'Unable to render full DBM diagnostics.', error);
    response.status(500).json({
      message: 'Unable to render full DBM diagnostics.',
      error: error.message
    });
  }
});

app.get('/api/customer-escapes', async (request, response) => {
  await sendDatasetResponse(
    request, response, 'customer-escapes',
    () => getCachedSqlDataset('customer-escapes'),
    'Unable to read customer escapes data.'
  );
});

app.get('/api/otd', async (request, response) => {
  await sendDatasetResponse(
    request,
    response,
    'otd',
    () => getCachedSqlDataset('otd'),
    'Unable to read OTD data.'
  );
});

if (LEGACY_COST_DATASET_ENABLED) {
  app.get('/api/controllable-costs', async (request, response) => {
    await sendDatasetResponse(
      request,
      response,
      'controllable-costs',
      () => getCachedSqlDataset('controllable-costs'),
      'Unable to read controllable costs data.'
    );
  });
}

if (SQL_COST_DATASET_ENABLED) {
  app.get('/api/controllable-costs-new', async (request, response) => {
    await sendDatasetResponse(
      request,
      response,
      'controllable-costs-new',
      readControllableCostsNewData,
      'Unable to read the new controllable costs dataset.'
    );
  });
}

if (CONTROLLABLE_COSTS_HANA_DATASET_ENABLED) {
  app.get('/api/controllable-costs-hana', async (request, response) => {
    await sendDatasetResponse(
      request,
      response,
      'controllable-costs-hana',
      () => getCachedSqlDataset('controllable-costs-hana'),
      'Unable to read HANA controllable costs data.'
    );
  });
}

if (CONTROLLABLE_COSTS_DATABRICKS_DATASET_ENABLED) {
  if (DATABRICKS_PROCESSED_COST_DATASET_ENABLED) {
    app.get('/api/controllable-costs-databricks', async (request, response) => {
      await sendDatasetResponse(
        request,
        response,
        'controllable-costs-databricks',
        () => getCachedSqlDataset('controllable-costs-databricks'),
        'Unable to read processed Databricks controllable costs data.'
      );
    });
  }

  if (DATABRICKS_RAW_COST_DATASET_ENABLED) {
    // Unlinked diagnostic endpoint for the source comparison page.
    app.get('/api/cost-test', async (_request, response) => {
      try {
        const [sqlDataset, rawDataset] = await Promise.all([
          readControllableCostsNewData(),
          getCachedSqlDataset('controllable-costs-databricks-raw')
        ]);
        const lookup = await getDivisionGroupings();
        response.json(buildCostTestDiagnostics(sqlDataset, rawDataset, name => groupedDivision(name, lookup)));
      } catch (error) {
        logError('cost-test', 'Unable to build cost comparison.', error);
        response.status(500).json({ message: 'Cost comparison failed.', error: error.message });
      }
    });

    app.get('/api/controllable-costs-databricks-raw', async (request, response) => {
      await sendDatasetResponse(
        request,
        response,
        'controllable-costs-databricks-raw',
        async () => {
          const { accountRows, rawSourceCoverage, rawMappedCoverage, mappingDiagnostics, ...cardDataset } =
            await getCachedSqlDataset('controllable-costs-databricks-raw');
          return cardDataset;
        },
        'Unable to read raw Databricks controllable costs data.'
      );
    });
  }

  app.get('/api/controllable-costs-databricks-new', async (request, response) => {
    await sendDatasetResponse(
      request,
      response,
      'controllable-costs-databricks-new',
      async () => {
        const { accountRows, sdsNoFacilityCandidates, rawSourceCoverage, rawMappedCoverage, mappingDiagnostics, ...cardDataset } =
          await getCachedSqlDataset('controllable-costs-databricks-new', {
            refresh: request.query.refresh === '1',
            rejectStale: true
          });
        return cardDataset;
      },
      'Unable to read Databricks controllable costs data.'
    );
  });

  // Temporary compatibility path for the existing comparison-card frontend.
  if (DATABRICKS_PROCESSED_COST_DATASET_ENABLED && !CONTROLLABLE_COSTS_HANA_DATASET_ENABLED) {
    app.get('/api/controllable-costs-hana', async (request, response) => {
      await sendDatasetResponse(
        request,
        response,
        'controllable-costs-databricks',
        () => getCachedSqlDataset('controllable-costs-databricks'),
        'Unable to read processed Databricks controllable costs data.'
      );
    });
  }
}

app.get('/api/sif-incidents', async (request, response) => {
  await sendDatasetResponse(
    request,
    response,
    'sif',
    async () => getSafetyMetricPayload(await getCachedSqlDataset('safety-incidents'), 'sif'),
    'Unable to read SIF data.'
  );
});

app.get('/api/potential-sif-incidents', async (request, response) => {
  await sendDatasetResponse(
    request,
    response,
    'potential-sif',
    async () =>
      getSafetyMetricPayload(await getCachedSqlDataset('safety-incidents'), 'potentialSif'),
    'Unable to read potential SIF data.'
  );
});

app.get('/api/nmfr', async (request, response) => {
  await sendDatasetResponse(
    request,
    response,
    'nmfr',
    readDashboardNmfr,
    'Unable to read NMFR data.'
  );
});

if (LEGACY_LABOR_DATASET_ENABLED) {
  app.get('/api/labor-utilization', async (request, response) => {
    await sendDatasetResponse(
      request,
      response,
      'labor',
      () => getCachedSqlDataset('labor'),
      'Unable to read labor utilization data.'
    );
  });
}

app.get('/api/labor-utilization-new', async (_request, response) => {
  try {
    response.type('application/json').send(await readLaborDashboardResponse());
  } catch (error) {
    logError('labor-new', 'Unable to prepare the labor dashboard response.', error);
    response.status(500).json({ message: 'Unable to read the new labor utilization dataset.', error: error.message });
  }
});

if (LABOR_DATABRICKS_DATASET_ENABLED) {
  app.get('/api/labor-databricks', async (request, response) => {
    await sendDatasetResponse(
      request,
      response,
      'labor-databricks',
      () => getCachedSqlDataset('labor-databricks'),
      'Unable to read Databricks labor hours.'
    );
  });
}

if (LABOR_HANA_DATASET_ENABLED) {
  app.get('/api/labor-utilization-hana', async (request, response) => {
    await sendDatasetResponse(
      request,
      response,
      'labor-hana',
      () => getCachedSqlDataset('labor-hana'),
      'Unable to read HANA labor utilization data.'
    );
  });
}

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(clientDistPath));

  app.get('*', (request, response, next) => {
    if (request.path.startsWith('/api')) {
      next();
      return;
    }

    response.sendFile(path.join(clientDistPath, 'index.html'));
  });
}

const { port, bindHost, connectHost } = await resolveApiHostConfig();

function handleStartupError(error) {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `Port ${port} is already in use. Run \`API_PORT=<open-port> npm run dev\` or stop the process using that port.`
    );
    process.exit(1);
  }

  throw error;
}

function listen(host) {
  return new Promise((resolve, reject) => {
    const candidateServer = app.listen(port, host);

    const onError = (error) => {
      candidateServer.off('listening', onListening);
      reject(error);
    };

    const onListening = () => {
      candidateServer.off('error', onError);
      resolve(candidateServer);
    };

    candidateServer.once('error', onError);
    candidateServer.once('listening', onListening);
  });
}

async function startServer() {
  try {
    return await listen(bindHost);
  } catch (error) {
    handleStartupError(error);
  }
}

const server = await startServer();

console.log(`Server listening on http://${connectHost}:${port}`);
logDebugJson('entra-debug', 'Identity diagnostics enabled.', {
  diagnosticsVersion: IDENTITY_DIAGNOSTICS_VERSION,
  nodeEnvironment: process.env.NODE_ENV || '',
  applicationIdConfigured: Boolean(getEntraApplicationConfig().applicationId),
  objectIdConfigured: Boolean(getEntraApplicationConfig().objectId),
  directoryIdConfigured: Boolean(getEntraApplicationConfig().directoryId),
  expectedProxyArchitecture: 'OAuth2 Proxy sidecar -> 127.0.0.1:8080'
});

const stopLaborDashboardCache = startLaborDashboardCache();
const stopLaborRefresh = startLaborRefreshScheduler();
startSqlDatasetCacheScheduler();
void warmAllSqlDatasetCaches('server startup warm');

async function shutdown() {
  try {
    stopLaborDashboardCache();
    stopLaborRefresh();
    stopSqlDatasetCacheScheduler();
    await closeDatabaseConnection();
  } catch (error) {
    console.error('Error while closing the database connection.', error);
  }

  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
