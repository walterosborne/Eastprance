import { executeDatabricksQuery } from './databricksQuery.js';
import { getLaborRosterConfig, readLaborRosterLookup, joinLaborFacilities } from './laborRosterDatabricksRepository.js';
import {
  logDebug,
  logError
} from './debugLogger.js';
import { normalizeCostCenter } from './costCenterFacilityKey.js';
import { LABOR_UTILIZATION_NEW_DBM_QUERY } from './dbmQueries/laborUtilizationNewQuery.js';
import { getConnectionConfig, getPool } from './sqlConnection.js';

const REQUIRED_COLUMNS = [
  'year',
  'month',
  'division',
  'business_unit',
  'labor_category',
  'entered_hours'
];

function normalizeHeader(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizeText(value) {
  return String(value ?? '').trim();
}

function normalizeNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
}

function getNormalizedSourceRow(row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [normalizeHeader(key), value])
  );
}

function classifyLaborCategory(value) {
  const normalizedCategory = normalizeText(value).toLowerCase();

  if (normalizedCategory.includes('indirect')) {
    return 'indirect';
  }

  if (normalizedCategory.includes('direct')) {
    return 'direct';
  }

  return 'other';
}

export function normalizeLaborUtilizationNewRow(row, useRosterFacilities = true) {
  const source = getNormalizedSourceRow(row);
  const year = normalizeNumber(source.year);
  const month = normalizeNumber(source.month);
  const enteredHours = normalizeNumber(source.entered_hours);
  const costCenter = normalizeCostCenter(source.cost_center);
  const facility = useRosterFacilities ? normalizeText(source.facility) : '';

  if (
    !Number.isInteger(year)
    || !Number.isInteger(month)
    || month < 1
    || month > 12
    || enteredHours === null
  ) {
    return null;
  }

  return {
    year,
    month,
    division: normalizeText(source.division),
    business_unit: normalizeText(source.business_unit),
    cost_center: costCenter,
    facility: facility || 'Unmapped',
    facility_state: facility ? normalizeText(source.facility_state) : '',
    labor_category: normalizeText(source.labor_category),
    entered_hours: enteredHours
  };
}

function validateSourceColumns(sourceRows, sourceLabel, requireCostCenter = false) {
  const availableColumns = new Set(
    Object.keys(sourceRows[0] ?? {}).map(normalizeHeader)
  );
  const requiredColumns = requireCostCenter
    ? [...REQUIRED_COLUMNS, 'cost_center', 'facility', 'facility_state']
    : REQUIRED_COLUMNS;
  const missingColumns = requiredColumns.filter(
    (columnName) => !availableColumns.has(columnName)
  );

  if (sourceRows.length > 0 && missingColumns.length > 0) {
    throw new Error(
      `${sourceLabel} is missing required columns: ${missingColumns.join(', ')}`
    );
  }
}

// The missing-data workbook exports snapshot values before dashboard formatting.
const snapshotSources = new WeakMap();
export function getLaborSnapshotSource(row) {
  return snapshotSources.get(row);
}

function buildLaborUtilizationPayload(sourceRows, metadata) {
  validateSourceColumns(sourceRows, metadata.sourceLabel, metadata.requireCostCenter);

  const useRosterFacilities = metadata.requireCostCenter === true;
  const rows = sourceRows
    .map(source => {
      const row = normalizeLaborUtilizationNewRow(source, useRosterFacilities);
      if (row) snapshotSources.set(row, source);
      return row;
    })
    .filter(Boolean);
  const mappedRows = rows.filter((row) => row.facility !== 'Unmapped');
  const statesByCity = new Map();

  for (const { facility, facility_state } of mappedRows) {
    if (!facility_state) continue;
    const cityKey = facility.toLowerCase();
    const states = statesByCity.get(cityKey) ?? new Set();
    states.add(facility_state.toUpperCase());
    statesByCity.set(cityKey, states);
  }

  for (const row of mappedRows) {
    if (row.facility_state && statesByCity.get(row.facility.toLowerCase())?.size > 1) {
      row.facility = `${row.facility}, ${row.facility_state}`;
    }
  }
  const years = Array.from(new Set(rows.map((row) => row.year))).sort(
    (left, right) => left - right
  );
  const categoryCounts = rows.reduce(
    (counts, row) => {
      counts[classifyLaborCategory(row.labor_category)] += 1;
      return counts;
    },
    { direct: 0, indirect: 0, other: 0 }
  );
  const totalEnteredHours = Number(
    rows.reduce((sum, row) => sum + row.entered_hours, 0).toFixed(2)
  );

  return {
    source: metadata.source,
    fileName: metadata.fileName ?? null,
    sheetName: metadata.sheetName ?? null,
    queryFile: metadata.queryFile ?? null,
    sourceRowCount: sourceRows.length,
    rowCount: rows.length,
    invalidRowCount: sourceRows.length - rows.length,
    years,
    totalEnteredHours,
    laborCategoryCounts: categoryCounts,
    facilityMapping: {
      source: useRosterFacilities ? 'databricks' : null,
      sheetName: null,
      mappedCostCenterCount: new Set(mappedRows.map((row) => row.cost_center).filter(Boolean)).size,
      eligibleRowCount: rows.length,
      mappedRowCount: mappedRows.length,
      unmappedRowCount: rows.length - mappedRows.length,
      error: null
    },
    rows
  };
}

async function readLaborUtilizationNewDbmData(config, rosterConfig) {
  const pool = await getPool(config, 'dbm');

  logDebug('labor-new', 'Executing DBM labor utilization query.', {
    server: config.server,
    database: config.database,
    querySource: 'embedded-server-query'
  });

  // Labor uses the fiscal roster for facility, division, and BU attribution.
  // Join after DBM preserves MyID and month, then remove employee IDs from the payload.
  const result = await pool.request().query(LABOR_UTILIZATION_NEW_DBM_QUERY);
  const rosterLookup = await readLaborRosterLookup(rosterConfig, result.recordset);
  const joinedRows = joinLaborFacilities(result.recordset, rosterLookup);
  return joinedRows;
}

export async function extractJoinedLaborRows() {
  const rosterConfig = getLaborRosterConfig();
  const { config, missing } = getConnectionConfig('dbm');

  if (missing.length > 0) {
    throw new Error(`Missing DBM environment variables: ${missing.join(', ')}`);
  }

  try {
    return await readLaborUtilizationNewDbmData(config, rosterConfig);
  } catch (error) {
    logError('labor-new', 'DBM labor utilization load failed.', error, {
      server: config.server,
      database: config.database
    });
    throw error;
  }
}

export const laborSnapshot = 'integrated_operations_dev.analytics.templabor1124';

let cachedSnapshot;
let pendingSnapshot;

async function loadLaborSnapshot() {
  const run = query => executeDatabricksQuery({ scope: 'labor-new', tableName: laborSnapshot, query });
  const [latest] = await run(`DESCRIBE HISTORY ${laborSnapshot} LIMIT 1`);
  const version = Number(latest?.version ?? NaN);
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid labor snapshot version.');
  if (cachedSnapshot?.version === version) return cachedSnapshot.payload;
  const source = `${laborSnapshot} VERSION AS OF ${version}`;
  const [count] = await run(`SELECT COUNT(*) AS n, CAST(MAX(labor_update_date) AS DATE) AS source_date FROM ${source}`);
  const rows = [];
  const pageSize = 20000;
  const concurrentPages = 3;
  for (let offset = 0; offset < Number(count.n); offset += pageSize * concurrentPages) {
    const queries = [];
    for (let page = 0; page < concurrentPages; page++) {
      const start = offset + page * pageSize;
      if (start >= Number(count.n)) break;
      queries.push(run(`SELECT year, month, division, business_unit, cost_center, facility,
        facility_state, labor_category, entered_hours FROM ${source}
        WHERE extract_row >= ${start} AND extract_row < ${start + pageSize}`));
    }
    for (const batch of await Promise.all(queries)) {
      for (const row of batch) rows.push(row);
    }
  }
  if (rows.length !== Number(count.n)) throw new Error('Incomplete labor snapshot.');
  const payload = buildLaborUtilizationPayload(rows, {
    source: 'databricks', sourceLabel: laborSnapshot, requireCostCenter: true
  });
  payload.sourceUpdatedAt = count.source_date;
  cachedSnapshot = { version, payload };
  return payload;
}

export function readLaborUtilizationNewData() {
  if (!pendingSnapshot) {
    pendingSnapshot = loadLaborSnapshot().finally(() => { pendingSnapshot = undefined; });
  }
  return pendingSnapshot;
}
