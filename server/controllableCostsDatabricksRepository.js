import { readCostCenterFacilityRows, readCostClassificationRows } from './databricksLookupRepository.js';
import { createRawCostTrace } from './diagnostics/costTestDiagnostics.js';
import {
  createTimer,
  formatDuration,
  logDebug,
  logError
} from './debugLogger.js';
import {
  getConnectionConfig,
  getPool
} from './sqlConnection.js';

const DATABRICKS_PROCESSED_TABLE_NAME = 'finance_dev.analytics.cost_vis_full';
const DATABRICKS_PROCESSED_TABLE_SQL = '`finance_dev`.`analytics`.`cost_vis_full`';
const DATABRICKS_RAW_TABLE_NAME = 'finance_dev.analytics.dev_cv_transaction_details';
const DATABRICKS_RAW_TABLE_SQL = '`finance_dev`.`analytics`.`dev_cv_transaction_details`';
export const DATABRICKS_NEW_TABLE_NAME = 'source_systems_dev.sql_central_integration.lfc_transaction_details_s3';
const DATABRICKS_NEW_TABLE_SQL = '`source_systems_dev`.`sql_central_integration`.`lfc_transaction_details_s3`';
const POLL_INTERVAL_MS = 2000;
const MAX_WAIT_MS = 180000;
const TERMINAL_FAILURE_STATES = new Set(['FAILED', 'CANCELED', 'CLOSED']);

const CWI_DIVISION = 'DS C2 & Weapons Integration';
const SDS_DIVISION = 'DS Strategic Deterrent Systems';
const SDS_CENTRAL_COST_CENTERS = new Set([
  'TDA87FC0',
  'TDA87FO0',
  'TDB84FAC',
  'TDB84FCO',
  'TDA87FL0',
  'TDA10H1C'
]);

const CWI_GL_ACCOUNTS = new Set([
  8320037,
  4300591, 4300887, 4301077,
  4301048, 4301050, 4301231,
  4300626,
  4300852, 4300630,
  4300884, 4300699, 4300702, 4300704, 4300705,
  4300701, 4300700, 4300671, 4300643, 4300305,
  4300669, 4300698, 4300680, 4300395,
  4300703, 4300666, 4300807, 4300652,
  4301102, 4301013, 4301104, 4300628, 4301101, 4301103
]);

const SDS_GL_ACCOUNTS = new Set([
  8320037,
  4300591, 4300625, 4300887, 4301077,
  4301048, 4301049, 4301050, 4301231,
  4300626,
  4300852, 4300630, 8320479,
  4300884, 4300699, 4300702, 4300704, 4300705,
  4300701, 4300700, 4300671, 4300643, 4300305,
  4300669, 4300698, 4300680,
  4300703, 4300805, 4300666, 4300807,
  4301102, 4301013, 4301104, 4300628
]);

// Databricks pre-filter uses the union so the warehouse does not return unrelated
// G/Ls. The raw source is then filtered again after the QMI hierarchy join so the
// CWI and SDS populations exactly match the SQL extract's division-specific rules.
const DATABRICKS_GL_FILTER_SQL = `
  AND (
    gl_account_number BETWEEN 4100000 AND 4109999
    OR gl_account_number IN (
      8320037,
      4300305, 4300395, 4300591, 4300625, 4300626, 4300628, 4300630,
      4300643, 4300652, 4300666, 4300669, 4300671, 4300680, 4300698,
      4300699, 4300700, 4300701, 4300702, 4300703, 4300704, 4300705,
      4300805, 4300807, 4300852, 4300884, 4300887, 4301013, 4301048,
      4301049, 4301050, 4301077, 4301101, 4301102, 4301103, 4301104,
      4301231, 8320479
    )
  )`;

const DATABRICKS_PROCESSED_COST_QUERY = `
WITH normalized AS (
  SELECT
    TRY_CAST(Fiscal_Year AS INT) AS year,
    TRY_CAST(Posting_Period AS INT) AS month,
    UPPER(TRIM(CAST(new_Cost_Center AS STRING))) AS cost_center,
    CASE
      WHEN REGEXP_REPLACE(TRIM(CAST(GL_Account AS STRING)), '^0+', '') = '' THEN '0'
      ELSE REGEXP_REPLACE(TRIM(CAST(GL_Account AS STRING)), '^0+', '')
    END AS gl_account_cost_element,
    TRY_CAST(
      CASE
        WHEN REGEXP_REPLACE(TRIM(CAST(GL_Account AS STRING)), '^0+', '') = '' THEN '0'
        ELSE REGEXP_REPLACE(TRIM(CAST(GL_Account AS STRING)), '^0+', '')
      END AS BIGINT
    ) AS gl_account_number,
    TRIM(CAST(Cost_Category AS STRING)) AS cost_category,
    TRIM(CAST(ACCT_NAME AS STRING)) AS cost_element_description,
    TRY_CAST(DOC_NET_VALUE AS DOUBLE) AS cost
  FROM ${DATABRICKS_PROCESSED_TABLE_SQL}
  WHERE CC_Bus_Unit_Lvl_2 LIKE '%Defense Systems%'
)
SELECT
  year,
  month,
  cost_center,
  gl_account_cost_element,
  cost_category,
  MAX(cost_element_description) AS cost_element_description,
  SUM(cost) AS cost
FROM normalized
WHERE year >= 2025
  AND month BETWEEN 1 AND 12
  AND cost_center IS NOT NULL
  AND cost_center <> ''
  AND cost IS NOT NULL
  ${DATABRICKS_GL_FILTER_SQL}
GROUP BY
  year,
  month,
  cost_center,
  gl_account_cost_element,
  cost_category
ORDER BY
  year,
  month,
  cost_center,
  gl_account_cost_element,
  cost_category
`;

function buildLedgerCostQuery(tableSql, amountField, { version, after = false, pageSize } = {}) {
  return `
WITH normalized AS (
  SELECT
    TRY_CAST(GJAHR AS INT) AS year,
    TRY_CAST(POPER AS INT) AS month,
    UPPER(TRIM(CAST(RCNTR AS STRING))) AS cost_center,
    CASE
      WHEN REGEXP_REPLACE(TRIM(CAST(RACCT AS STRING)), '^0+', '') = '' THEN '0'
      ELSE REGEXP_REPLACE(TRIM(CAST(RACCT AS STRING)), '^0+', '')
    END AS gl_account_cost_element,
    TRY_CAST(
      CASE
        WHEN REGEXP_REPLACE(TRIM(CAST(RACCT AS STRING)), '^0+', '') = '' THEN '0'
        ELSE REGEXP_REPLACE(TRIM(CAST(RACCT AS STRING)), '^0+', '')
      END AS BIGINT
    ) AS gl_account_number,
    TRIM(CAST(GL_TXT50 AS STRING)) AS cost_element_description,
    TRY_CAST(${amountField} AS DOUBLE) AS cost
  FROM ${tableSql}${version === undefined ? '' : ` VERSION AS OF ${version}`}
)
SELECT
  year,
  month,
  cost_center,
  gl_account_cost_element,
  MAX(cost_element_description) AS cost_element_description,
  SUM(cost) AS cost
FROM normalized
WHERE year >= 2025
  AND month BETWEEN 1 AND 12
  AND cost_center IS NOT NULL
  AND cost_center <> ''
  AND cost IS NOT NULL
  ${DATABRICKS_GL_FILTER_SQL}
  ${after ? `AND struct(year, month, cost_center, gl_account_cost_element) >
    struct(:year AS year, :month AS month, :cost_center AS cost_center,
           :gl_account_cost_element AS gl_account_cost_element)` : ''}
GROUP BY
  year,
  month,
  cost_center,
  gl_account_cost_element
ORDER BY
  year,
  month,
  cost_center,
  gl_account_cost_element
${pageSize ? `LIMIT ${pageSize}` : ''}
`;
}

const DATABRICKS_RAW_COST_QUERY = buildLedgerCostQuery(DATABRICKS_RAW_TABLE_SQL, 'DOC_NET_VALUE');
const COST_PAGE_SIZE = 10000;
const COST_PAGE_BYTE_LIMIT = 4 * 1024 * 1024;

function normalizeText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
}

function normalizeInteger(value) {
  const numericValue = normalizeNumber(value);
  return Number.isInteger(numericValue) ? numericValue : null;
}

function normalizeCostCenter(value) {
  return normalizeText(value).toUpperCase();
}

function normalizeCostElementIdentifier(value) {
  const normalizedValue = normalizeText(value);
  const numericMatch = /^(\d+)(?:\.0+)?$/.exec(normalizedValue);

  if (numericMatch) {
    try {
      return BigInt(numericMatch[1]).toString();
    } catch {
      // Fall through for nonstandard identifiers.
    }
  }

  return normalizedValue.toUpperCase();
}

function normalizeMatchText(value) {
  return normalizeText(value).toLowerCase();
}

function normalizeKeyControllability(value) {
  const normalizedValue = normalizeMatchText(value);

  if (normalizedValue === 'controllable') return 'Controllable';
  if (normalizedValue === 'uncontrollable') return 'Uncontrollable';
  return 'Unclassified';
}

function getNumericGlAccount(value) {
  const normalizedValue = normalizeCostElementIdentifier(value);
  const numericValue = Number(normalizedValue);
  return Number.isInteger(numericValue) ? numericValue : null;
}

function isLaborGl(glAccount) {
  return glAccount >= 4100000 && glAccount <= 4109999;
}

function isAllowedRawGlForDivision(division, glAccount) {
  if (!Number.isInteger(glAccount)) return false;
  if (isLaborGl(glAccount)) return division === CWI_DIVISION || division === SDS_DIVISION;
  if (division === CWI_DIVISION) return CWI_GL_ACCOUNTS.has(glAccount);
  if (division === SDS_DIVISION) return SDS_GL_ACCOUNTS.has(glAccount);
  return false;
}

function getRawCostCategory(division, glAccount) {
  if (!isAllowedRawGlForDivision(division, glAccount)) return '';

  if (isLaborGl(glAccount) || glAccount === 8320037) return '1 Labor';

  if (division === CWI_DIVISION) {
    if ([4300591, 4300887, 4301077].includes(glAccount)) return '2 Rent - Land & Building';
    if ([4301048, 4301050, 4301231].includes(glAccount)) return '3 Depreciation & LHI';
    if (glAccount === 4300626) return '4 Property Taxes';
    if ([4300852, 4300630].includes(glAccount)) return '5 Insurance';
    if ([
      4300884, 4300699, 4300702, 4300704, 4300705, 4300701, 4300700,
      4300671, 4300643, 4300305, 4300669, 4300698, 4300680, 4300395
    ].includes(glAccount)) return '6 Maintenance & Repairs';
    if ([4300703, 4300666, 4300807, 4300652].includes(glAccount)) return '7 Services';
    if ([4301102, 4301013, 4301104, 4300628, 4301101, 4301103].includes(glAccount)) {
      return '8 Utilities';
    }
  }

  if (division === SDS_DIVISION) {
    if ([4300591, 4300625, 4300887, 4301077].includes(glAccount)) {
      return '2 Rent - Land & Building';
    }
    if ([4301048, 4301049, 4301050, 4301231].includes(glAccount)) {
      return '3 Depreciation & LHI';
    }
    if (glAccount === 4300626) return '4 Property Taxes';
    if ([4300852, 4300630, 8320479].includes(glAccount)) return '5 Insurance';
    if ([
      4300884, 4300699, 4300702, 4300704, 4300705, 4300701, 4300700,
      4300671, 4300643, 4300305, 4300669, 4300698, 4300680
    ].includes(glAccount)) return '6 Maintenance & Repairs';
    if ([4300703, 4300805, 4300666, 4300807].includes(glAccount)) return '7 Services';
    if ([4301102, 4301013, 4301104, 4300628].includes(glAccount)) return '8 Utilities';
  }

  return '';
}

function getCostElementMatchRank(costRow, keyRow) {
  const costCategoryMatches =
    normalizeMatchText(keyRow.costCategory) === normalizeMatchText(costRow.cost_category);
  const descriptionMatches =
    normalizeMatchText(keyRow.costElementDescription)
      === normalizeMatchText(costRow.cost_element_description);

  if (costCategoryMatches && descriptionMatches) return 0;
  if (costCategoryMatches) return 1;
  if (descriptionMatches) return 2;
  return 3;
}

function resolveCostElementKey(costRow, costElementKeysByIdentifier) {
  const identifier = normalizeCostElementIdentifier(costRow.gl_account_cost_element);
  const candidates = costElementKeysByIdentifier.get(identifier) ?? [];

  return candidates.reduce((bestMatch, candidate) => {
    if (!bestMatch) return candidate;

    return getCostElementMatchRank(costRow, candidate)
      < getCostElementMatchRank(costRow, bestMatch)
      ? candidate
      : bestMatch;
  }, null);
}

function requiredDatabricksEnvironment() {
  const host = normalizeText(process.env.DATABRICKS_HOST);
  const token = normalizeText(process.env.DATABRICKS_TOKEN);
  const warehouseId = normalizeText(process.env.DATABRICKS_SQL_WAREHOUSE_ID);
  const missing = [];

  if (!host) missing.push('DATABRICKS_HOST');
  if (!token) missing.push('DATABRICKS_TOKEN');
  if (!warehouseId) missing.push('DATABRICKS_SQL_WAREHOUSE_ID');

  if (missing.length > 0) {
    throw new Error(`Missing Databricks environment variables: ${missing.join(', ')}`);
  }

  return {
    host: host.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
    token,
    warehouseId
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function networkFailureMessage(error, url) {
  const cause = error?.cause;
  const code = cause?.code || cause?.errno || error?.code || '';
  const detail = cause?.message || error?.message || String(error);
  const hints = [];

  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) {
    hints.push('DNS could not resolve the Databricks hostname.');
  }

  if (
    String(code).includes('CERT')
    || String(code).includes('TLS')
    || /certificate|self[- ]signed|unable to verify/i.test(detail)
  ) {
    hints.push('TLS certificate validation failed; the corporate CA may need to be provided to Node.');
  }

  if (['ECONNREFUSED', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    hints.push('The HTTPS connection could not be established; check VPN/firewall access to Databricks.');
  }

  return new Error(
    [
      `Unable to reach Databricks endpoint: ${url}`,
      `Network error${code ? ` (${code})` : ''}: ${detail}`,
      ...hints.map((hint) => `Hint: ${hint}`)
    ].join('\n'),
    { cause: error }
  );
}

async function databricksRequest(connection, pathOrUrl, options = {}) {
  const url = /^https?:\/\//i.test(pathOrUrl)
    ? pathOrUrl
    : `https://${connection.host}${pathOrUrl}`;
  let response;

  try {
    response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${connection.token}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
  } catch (error) {
    throw networkFailureMessage(error, url);
  }

  const text = await response.text();
  let body = {};

  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { message: text };
    }
  }

  if (!response.ok) {
    const detail = body?.message || body?.error?.message || response.statusText || 'Unknown Databricks error';
    throw new Error(`Databricks request failed (${response.status}): ${detail}`);
  }

  return body;
}

async function waitForStatement(connection, statementResponse) {
  let response = statementResponse;
  const startedAt = Date.now();

  while (response?.status?.state === 'PENDING' || response?.status?.state === 'RUNNING') {
    if (!response.statement_id) {
      throw new Error('Databricks returned a pending statement without a statement_id.');
    }

    if (Date.now() - startedAt >= MAX_WAIT_MS) {
      throw new Error(`Timed out waiting for Databricks statement ${response.statement_id}.`);
    }

    await sleep(POLL_INTERVAL_MS);
    response = await databricksRequest(
      connection,
      `/api/2.0/sql/statements/${encodeURIComponent(response.statement_id)}`
    );
  }

  return response;
}

function formatRows(columns, data) {
  return data.map((row) => {
    const formatted = {};

    row.forEach((value, index) => {
      formatted[columns[index]?.name || `column_${index + 1}`] = value;
    });

    return formatted;
  });
}

async function collectStatementRows(connection, response) {
  const columns = response?.manifest?.schema?.columns || [];
  const rows = [...(response?.result?.data_array || [])];
  let nextChunkLink = response?.result?.next_chunk_internal_link || null;

  while (nextChunkLink) {
    const chunk = await databricksRequest(connection, nextChunkLink);
    const chunkResult = chunk?.result ?? chunk;

    for (const row of chunkResult?.data_array || []) {
      rows.push(row);
    }
    nextChunkLink = chunkResult?.next_chunk_internal_link || null;
  }

  const expectedRowCount = response?.manifest?.total_row_count;
  if (expectedRowCount != null && rows.length !== Number(expectedRowCount)) {
    throw new Error(
      `Incomplete Databricks cost result: received ${rows.length} of ${expectedRowCount ?? 'unknown'} rows.`
    );
  }

  return formatRows(columns, rows);
}

async function executeDatabricksCostQuery({ scope, tableName, query, parameters = [], byteLimit }) {
  const connection = requiredDatabricksEnvironment();

  logDebug(scope, 'Executing Databricks cost query.', {
    tableName,
    warehouseId: connection.warehouseId
  });

  const initialResponse = await databricksRequest(connection, '/api/2.0/sql/statements', {
    method: 'POST',
    body: JSON.stringify({
      warehouse_id: connection.warehouseId,
      statement: query,
      parameters,
      ...(byteLimit ? { byte_limit: byteLimit } : {}),
      disposition: 'INLINE',
      format: 'JSON_ARRAY',
      wait_timeout: '10s',
      on_wait_timeout: 'CONTINUE'
    })
  });
  const response = await waitForStatement(connection, initialResponse);
  const state = response?.status?.state;

  if (TERMINAL_FAILURE_STATES.has(state)) {
    const detail = response?.status?.error?.message || 'No additional error detail returned.';
    throw new Error(`Databricks statement ended in ${state}: ${detail}`);
  }

  if (state !== 'SUCCEEDED') {
    throw new Error(`Unexpected Databricks statement state: ${state || 'UNKNOWN'}`);
  }

  if (response.manifest?.truncated && !byteLimit) {
    throw new Error('Incomplete Databricks cost result: statement was truncated.');
  }
  const rows = await collectStatementRows(connection, response);
  return { rows, truncated: Boolean(response.manifest?.truncated) };
}

async function readLedgerCostPages({ scope, tableName }) {
  // Pin all pages to one ledger revision so postings during a refresh cannot
  // move groups across the cursor or mix amounts from different revisions.
  const history = await executeDatabricksCostQuery({
    scope, tableName, query: `DESCRIBE HISTORY ${DATABRICKS_NEW_TABLE_SQL} LIMIT 1`
  });
  const version = String(history.rows[0]?.version);
  if (!/^\d+$/.test(version)) throw new Error('Missing Databricks cost ledger version.');

  const rows = [];
  let parameters = [];
  while (true) {
    const page = await executeDatabricksCostQuery({
      scope, tableName, parameters, byteLimit: COST_PAGE_BYTE_LIMIT,
      query: buildLedgerCostQuery(DATABRICKS_NEW_TABLE_SQL, 'KSL', {
        version, after: parameters.length > 0, pageSize: COST_PAGE_SIZE
      })
    });
    for (const row of page.rows) rows.push(row);
    // A short inline response can still have ledger groups after its cursor.
    if (!page.truncated && page.rows.length === 0) {
      return { rows, sourceUpdatedAt: history.rows[0].timestamp };
    }

    const last = page.rows.at(-1);
    if (!last) throw new Error('Databricks cost page exceeded the byte limit before returning a row.');
    const next = ['year', 'month', 'cost_center', 'gl_account_cost_element'].map((name) => ({
      name,
      type: name === 'year' || name === 'month' ? 'INT' : 'STRING',
      value: String(last[name])
    }));
    if (parameters.length && next.every(({ value }, i) => value === parameters[i].value)) {
      throw new Error('Databricks cost cursor did not advance.');
    }
    parameters = next;
  }
}

export async function readDbmDimensionLookups() {
  const { config, missing } = getConnectionConfig('dbm');

  if (missing.length > 0) {
    throw new Error(`Missing SAP/DBM database environment variables: ${missing.join(', ')}`);
  }

  const pool = await getPool(config, 'dbm');
  const [hierarchyResult, facilityRows] = await Promise.all([
    pool.request().query(`
      WITH ranked_hierarchy AS (
        SELECT
          UPPER(LTRIM(RTRIM(COST_CENTER))) AS cost_center,
          NULLIF(LTRIM(RTRIM(LEV03_DESC)), '') AS division,
          NULLIF(LTRIM(RTRIM(LEV04_DESC)), '') AS business_unit,
          ROW_NUMBER() OVER (
            PARTITION BY UPPER(LTRIM(RTRIM(COST_CENTER)))
            ORDER BY created_date DESC, id DESC
          ) AS rn
        FROM [rpt].[cost_center_load_hierarchy]
        WHERE LTRIM(RTRIM(LEV02)) = 'NGRBT'
          AND NULLIF(LTRIM(RTRIM(COST_CENTER)), '') IS NOT NULL
      )
      SELECT cost_center, division, business_unit
      FROM ranked_hierarchy
      WHERE rn = 1;
    `),
    readCostCenterFacilityRows()
  ]);

  return {
    hierarchyByCostCenter: new Map(
      hierarchyResult.recordset.map((row) => [
        normalizeCostCenter(row.cost_center),
        {
          division: normalizeText(row.division),
          businessUnit: normalizeText(row.business_unit)
        }
      ])
    ),
    facilityByCostCenter: new Map(
      facilityRows.map((row) => [
        normalizeCostCenter(row.cost_center),
        {
          source: row,
          facility: normalizeText(row.facility),
          city: normalizeText(row.facility_city),
          state: normalizeText(row.facility_state)
        }
      ])
    )
  };
}

async function readControllabilityLookups() {
  const { elementRows, categoryRows } = await readCostClassificationRows();

  const valuesByIdentifier = new Map();

  elementRows.forEach((row) => {
    const normalizedRow = {
      costCategory: normalizeText(row.cost_category),
      costElement: normalizeCostElementIdentifier(row.cost_element),
      costElementDescription: normalizeText(row.cost_element_description),
      controllable: normalizeKeyControllability(row.controllable)
    };
    const rows = valuesByIdentifier.get(normalizedRow.costElement) ?? [];

    rows.push(normalizedRow);
    valuesByIdentifier.set(normalizedRow.costElement, rows);
  });

  return {
    valuesByIdentifier,
    controllabilityByCategory: new Map(
      categoryRows.map((row) => [
        normalizeMatchText(row.cost_category),
        normalizeKeyControllability(row.controllable)
      ])
    )
  };
}

function aggregateComparisonRows(rows) {
  const buckets = new Map();

  rows.forEach((row) => {
    const key = [
      row.year,
      row.month,
      row.division,
      row.business_unit,
      row.facility,
      row.facility_city,
      row.facility_state,
      row.cost_category,
      row.controllable
    ].join('\u001f');
    const existing = buckets.get(key);

    if (existing) {
      existing.cost += row.cost;
      return;
    }

    buckets.set(key, { ...row });
  });

  return [...buckets.values()]
    .map((row) => ({
      ...row,
      cost: Number(row.cost.toFixed(2))
    }))
    .sort((left, right) => (
      left.year - right.year
      || left.month - right.month
      || left.division.localeCompare(right.division)
      || left.business_unit.localeCompare(right.business_unit)
      || left.facility.localeCompare(right.facility)
      || left.cost_category.localeCompare(right.cost_category)
      || left.controllable.localeCompare(right.controllable)
    ));
}

function resolveControllability(sourceRow, costCategory, glAccount, controllability) {
  const normalizedCostRow = {
    cost_category: costCategory,
    cost_element_description: normalizeText(sourceRow.cost_element_description),
    gl_account_cost_element: glAccount
  };
  const matchedKey = resolveCostElementKey(
    normalizedCostRow,
    controllability.valuesByIdentifier
  );
  const categoryControllability = controllability.controllabilityByCategory.get(
    normalizeMatchText(costCategory)
  );

  return matchedKey?.controllable && matchedKey.controllable !== 'Unclassified'
    ? matchedKey.controllable
    : (categoryControllability ?? 'Unclassified');
}

function aggregateAccountRows(rows) {
  const buckets = new Map();
  rows.forEach((row) => {
    const key = [
      row.year, row.month, row.division, row.business_unit,
      row.gl_account_cost_element, row.cost_category, row.controllable,
      row.cost_center, row.facility, row.cost_element_description
    ].join('\u001f');
    const existing = buckets.get(key);
    if (existing) existing.cost += row.cost;
    else buckets.set(key, {
      year: row.year, month: row.month, division: row.division,
      business_unit: row.business_unit,
      gl_account_cost_element: row.gl_account_cost_element,
      cost_center: row.cost_center, facility: row.facility,
      cost_element_description: row.cost_element_description,
      cost_category: row.cost_category,
      controllable: row.controllable,
      cost: row.cost
    });
  });
  return [...buckets.values()].map((row) => ({
    ...row, cost: Number(row.cost.toFixed(2))
  }));
}

function getRawSourceCoverage(rows) {
  const months = new Map();
  rows.forEach((row) => {
    const year = normalizeInteger(row.year);
    const month = normalizeInteger(row.month);
    if (year == null || month == null || month < 1 || month > 12) return;
    const key = `${year}-${month}`;
    const entry = months.get(key) ?? { year, month, rowCount: 0, cost: 0 };
    entry.rowCount += 1;
    entry.cost += normalizeNumber(row.cost) ?? 0;
    months.set(key, entry);
  });
  return [...months.values()].sort((a, b) => a.year - b.year || a.month - b.month)
    .map((entry) => ({ ...entry, cost: Number(entry.cost.toFixed(2)) }));
}

function buildMappedPayload({
  sourceRows,
  dimensions,
  controllability,
  tableName,
  sourceKind,
  sourceFilter,
  exactSqlExtractScope,
  reportOnly = false,
  amountField = 'DOC_NET_VALUE'
}) {
  const mappedRows = [];
  // Keep the SDS missing-facility scenario separate from the scorecard rows.
  const sdsNoFacilityCandidates = [];
  const trace = exactSqlExtractScope && !reportOnly ? createRawCostTrace() : null;
  let invalidSourceRowCount = 0;
  let hierarchyUnmatchedRowCount = 0;
  let excludedBySqlScopeRowCount = 0;
  let facilityMappedRowCount = 0;
  let facilityUnmappedRowCount = 0;
  let unclassifiedSourceRowCount = 0;

  sourceRows.forEach((sourceRow) => {
    const year = normalizeInteger(sourceRow.year);
    const month = normalizeInteger(sourceRow.month);
    const cost = normalizeNumber(sourceRow.cost);
    const costCenter = normalizeCostCenter(sourceRow.cost_center);
    const glAccount = normalizeCostElementIdentifier(sourceRow.gl_account_cost_element);
    const numericGlAccount = getNumericGlAccount(glAccount);
    const traceRow = {
      year, month, cost, cost_center: costCenter,
      gl_account_cost_element: glAccount,
      cost_element_description: normalizeText(sourceRow.cost_element_description)
    };

    if (
      !Number.isInteger(year)
      || !Number.isInteger(month)
      || month < 1
      || month > 12
      || cost === null
      || !costCenter
      || !Number.isInteger(numericGlAccount)
    ) {
      trace?.record(traceRow, 'invalid');
      invalidSourceRowCount += 1;
      return;
    }

    const hierarchy = dimensions.hierarchyByCostCenter.get(costCenter);

    if (!hierarchy) {
      trace?.record(traceRow, 'no_hierarchy');
      hierarchyUnmatchedRowCount += 1;
      return;
    }

    let costCategory = normalizeText(sourceRow.cost_category);
    let facilityMapping = dimensions.facilityByCostCenter.get(costCenter);
    let facility = facilityMapping?.facility || `Unmapped (CC ${costCenter})`;
    let facilityCity = facilityMapping?.city || '';
    let facilityState = facilityMapping?.state || '';

    if (exactSqlExtractScope) {
      costCategory = getRawCostCategory(hierarchy.division, numericGlAccount);

      if (!costCategory) {
        const outcome = hierarchy.division === CWI_DIVISION || hierarchy.division === SDS_DIVISION
          ? 'account_rule' : 'outside_division';
        trace?.record(traceRow, outcome, hierarchy, facilityMapping?.facility ?? '');
        excludedBySqlScopeRowCount += 1;
        return;
      }

      const isSyntheticSdsFacility =
        hierarchy.division === SDS_DIVISION && SDS_CENTRAL_COST_CENTERS.has(costCenter);

      if (reportOnly) {
        // Match the displayed organization for filtering, but export the lookup result
        // alongside the ledger query row, even when the lookup has no address.
        const source = {
          ...sourceRow,
          division: hierarchy.division,
          business_unit: hierarchy.businessUnit,
          facility: facilityMapping?.source.facility ?? null,
          facility_city: facilityMapping?.source.facility_city ?? null,
          facility_state: facilityMapping?.source.facility_state ?? null
        };
        mappedRows.push({ ...source, facility: isSyntheticSdsFacility
          ? 'Strategic Deterrent Facility/Operations' : facility, reportSource: source });
        return;
      }

      // Match the original SQL extract: the hierarchy, division-specific G/L,
      // and facility key must all resolve. Retain rejected 2025 SDS candidates
      // only for the /cost-test diagnostic while the cost-center key is updated.
      if (!facilityMapping?.facility && !isSyntheticSdsFacility) {
        if (year === 2025 && hierarchy.division === SDS_DIVISION) {
          sdsNoFacilityCandidates.push({
            year, month,
            division: hierarchy.division,
            business_unit: hierarchy.businessUnit,
            gl_account_cost_element: glAccount,
            cost_center: costCenter,
            facility: 'Unmapped',
            cost_category: costCategory,
            cost_element_description: normalizeText(sourceRow.cost_element_description),
            controllable: resolveControllability(
              sourceRow, costCategory, glAccount, controllability
            ),
            cost
          });
        }
        trace?.record(traceRow, 'no_facility', hierarchy);
        excludedBySqlScopeRowCount += 1;
        return;
      }

      if (isSyntheticSdsFacility) {
        facility = 'Strategic Deterrent Facility/Operations';
        facilityCity = '';
        facilityState = '';
        facilityMapping = null;
      }
    } else if (!costCategory) {
      costCategory = 'Other';
    }

    const controllable = resolveControllability(
      sourceRow,
      costCategory,
      glAccount,
      controllability
    );

    if (facilityMapping?.facility) {
      facilityMappedRowCount += 1;
    } else {
      facilityUnmappedRowCount += 1;
    }

    if (controllable === 'Unclassified') unclassifiedSourceRowCount += 1;

    trace?.record(traceRow, 'included', hierarchy, facility);
    mappedRows.push({
      date: `${year}-${String(month).padStart(2, '0')}-01`,
      year,
      month,
      quarter: `Q${Math.floor((month - 1) / 3) + 1}`,
      sector: 'Defense Systems',
      division: hierarchy.division,
      business_unit: hierarchy.businessUnit,
      facility,
      address: facility,
      facility_city: facilityCity,
      facility_state: facilityState,
      cost_category: costCategory,
      gl_account_cost_element: glAccount,
      cost_center: costCenter,
      cost_element_description: normalizeText(sourceRow.cost_element_description),
      controllable,
      cost
    });
  });

  if (reportOnly) return { rows: mappedRows, rowCount: mappedRows.length, tableName, sourceRowCount: sourceRows.length };
  const rows = aggregateComparisonRows(mappedRows).map(({
    gl_account_cost_element, cost_center, cost_element_description, ...row
  }) => row);
  const years = [...new Set(rows.map((row) => row.year))].sort((left, right) => left - right);

  return {
    source: 'databricks',
    sourceKind,
    tableName,
    sourceFilter,
    glAccountFilter: exactSqlExtractScope
      ? 'Exact division-specific G/L population from create_qmi_controllable_costs_new_extract.sql'
      : 'Union of G/L accounts used by create_qmi_controllable_costs_new_extract.sql',
    amountField,
    sourceRowCount: sourceRows.length,
    invalidSourceRowCount,
    hierarchyMatchedRowCount: mappedRows.length,
    hierarchyUnmatchedRowCount,
    excludedBySqlScopeRowCount,
    facilityMappedSourceRowCount: facilityMappedRowCount,
    facilityUnmappedSourceRowCount: facilityUnmappedRowCount,
    unclassifiedSourceRowCount,
    rowCount: rows.length,
    totalCost: Number(rows.reduce((sum, row) => sum + row.cost, 0).toFixed(2)),
    years,
    rows,
    // Used only by the unlinked /cost-test diagnostic page.
    ...(exactSqlExtractScope ? {
      accountRows: aggregateAccountRows(mappedRows),
      sdsNoFacilityCandidates: aggregateAccountRows(sdsNoFacilityCandidates),
      rawSourceCoverage: getRawSourceCoverage(sourceRows),
      rawMappedCoverage: getRawSourceCoverage(mappedRows),
      mappingDiagnostics: trace.finish()
    } : {})
  };
}

async function readFiscalMonthEnds() {
  const tableName = 'common.core.enterprise_calendar';
  try {
    const { rows } = await executeDatabricksCostQuery({
      scope: 'cost-fiscal-calendar',
      tableName,
      query: `
        WITH periods AS (
          SELECT fiscal_year_period, MIN(date_sql) AS first_day, MAX(date_sql) AS last_day
          FROM common.core.enterprise_calendar
          WHERE date_sql >= date_sub(current_date(), 60) AND fiscal_year_period IS NOT NULL
          GROUP BY fiscal_year_period
        ), boundaries AS (
          SELECT last_day, LEAD(first_day) OVER (ORDER BY first_day) AS next_start
          FROM periods
        )
        SELECT CAST(last_day AS STRING) AS month_end
        FROM boundaries
        WHERE next_start = date_add(last_day, 1)
        ORDER BY last_day
        LIMIT 18`
    });
    return rows.map(row => row.month_end);
  } catch (error) {
    logError('cost-fiscal-calendar', 'Unable to read fiscal month ends.', error, { tableName });
    return [];
  }
}

async function readDatabricksCostDataset({
  scope,
  tableName,
  query,
  readSourceRows = executeDatabricksCostQuery,
  sourceKind,
  sourceFilter,
  exactSqlExtractScope = false,
  reportOnly = false,
  amountField = 'DOC_NET_VALUE'
}) {
  const stopTimer = createTimer();

  logDebug(scope, `Starting Databricks ${sourceKind} controllable costs load.`, {
    tableName
  });

  try {
    const [ledger, dimensions, controllability, fiscalMonthEnds] = await Promise.all([
      readSourceRows({ scope, tableName, query }),
      readDbmDimensionLookups(),
      reportOnly ? null : readControllabilityLookups(),
      reportOnly ? [] : readFiscalMonthEnds()
    ]);
    const payload = buildMappedPayload({
      sourceRows: ledger.rows,
      dimensions,
      controllability,
      tableName,
      sourceKind,
      sourceFilter,
      exactSqlExtractScope,
      reportOnly,
      amountField
    });

    payload.sourceUpdatedAt = ledger.sourceUpdatedAt;
    payload.fiscalMonthEnds = fiscalMonthEnds;

    logDebug(scope, `Databricks ${sourceKind} controllable costs load completed.`, {
      tableName: payload.tableName,
      sourceRowCount: payload.sourceRowCount,
      rowCount: payload.rowCount,
      years: payload.years,
      hierarchyUnmatchedRowCount: payload.hierarchyUnmatchedRowCount,
      excludedBySqlScopeRowCount: payload.excludedBySqlScopeRowCount,
      facilityUnmappedSourceRowCount: payload.facilityUnmappedSourceRowCount,
      unclassifiedSourceRowCount: payload.unclassifiedSourceRowCount,
      totalCost: payload.totalCost,
      duration: formatDuration(stopTimer())
    });

    return payload;
  } catch (error) {
    logError(scope, `Databricks ${sourceKind} controllable costs load failed.`, error, {
      tableName,
      duration: formatDuration(stopTimer())
    });
    throw error;
  }
}

// Processed comparison: the other group's finished cost_vis_full table.
export async function readControllableCostsDatabricksData() {
  return readDatabricksCostDataset({
    scope: 'controllable-costs-databricks',
    tableName: DATABRICKS_PROCESSED_TABLE_NAME,
    query: DATABRICKS_PROCESSED_COST_QUERY,
    sourceKind: 'processed',
    sourceFilter: "CC_Bus_Unit_Lvl_2 LIKE '%Defense Systems%'",
    exactSqlExtractScope: false
  });
}

// Raw comparison: Databricks' CV transaction-details table, with QMI applying
// the same hierarchy, facility, division-specific G/L, category, and
// controllability rules used by the SQL Server controllable-cost extract.
export async function readControllableCostsDatabricksRawData() {
  return readDatabricksCostDataset({
    scope: 'controllable-costs-databricks-raw',
    tableName: DATABRICKS_RAW_TABLE_NAME,
    query: DATABRICKS_RAW_COST_QUERY,
    sourceKind: 'raw',
    sourceFilter: `${CWI_DIVISION}; ${SDS_DIVISION} via QMI cost-center hierarchy`,
    exactSqlExtractScope: true
  });
}

// Sector ledger with signed KSL and the existing QMI cost classification rules.
export async function readControllableCostsDatabricksNewData({ reportOnly = false } = {}) {
  return readDatabricksCostDataset({
    scope: 'controllable-costs-databricks-new',
    tableName: DATABRICKS_NEW_TABLE_NAME,
    readSourceRows: readLedgerCostPages,
    sourceKind: 'new',
    sourceFilter: `${CWI_DIVISION}; ${SDS_DIVISION} via QMI cost-center hierarchy`,
    exactSqlExtractScope: true,
    reportOnly,
    amountField: 'KSL'
  });
}
