import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const cwi = 'DS C2 & Weapons Integration';
const sds = 'DS Strategic Deterrent Systems';
await mock.module('../sqlConnection.js', {
  namedExports: {
    getConnectionConfig: (scope) => {
      assert.equal(scope, 'dbm', 'lookup tables must not need the default SQL connection');
      return { config: {}, missing: [] };
    },
    formatSqlIdentifier: (name) => name,
    getPool: async () => ({
      request: () => ({
        query: async (sql) => {
          if (sql.includes('ranked_hierarchy')) {
            assert.match(sql, /\[rpt\]\.\[cost_center_load_hierarchy\]/);
            assert.doesNotMatch(sql, /last_modified_date/);
            return { recordset: [
              { cost_center: 'CWI1', division: cwi, business_unit: 'CWI BU' },
              { cost_center: 'SDS1', division: sds, business_unit: 'SDS BU' },
              { cost_center: 'TDA87FC0', division: sds, business_unit: 'SDS BU' }
            ] };
          }
          throw new Error(`Unexpected SQL query: ${sql}`);
        }
      })
    })
  }
});

const {
  readControllableCostsDatabricksNewData,
  readControllableCostsDatabricksRawData
} = await import('../controllableCostsDatabricksRepository.js');

const columns = ['year', 'month', 'cost_center', 'gl_account_cost_element', 'cost_element_description', 'cost'];
const row = (center, account, cost) => [2025, 1, center, account, 'Rent', cost];
const result = (rows, extra = {}) => ({
  statement_id: 'cost-test',
  status: { state: 'SUCCEEDED' },
  manifest: { schema: { columns: columns.map((name) => ({ name })) } },
  result: { data_array: rows, ...extra }
});

function historyResponse() {
  return Response.json({
    ...result([['42']]),
    manifest: { schema: { columns: [{ name: 'version' }] } }
  });
}

function lookupResponse(init) {
  if (init?.method !== 'POST') return null;
  const statement = JSON.parse(init.body).statement;
  if (!statement.includes('`integrated_operations_dev`.`analytics`')) return null;
  assert.doesNotMatch(statement, /TRY_CONVERT|nvarchar|\[ecosystem_source\]/);
  let columns, rows;
  if (statement.includes('`costcenterkey`')) {
    columns = ['cost_center', 'facility'];
    rows = [['CWI1', 'Facility A'], ['SDS1', 'Facility B']];
  } else if (statement.includes('`cost_element_key`')) {
    columns = ['Cost Category ', 'Cost Element', 'Cost Element Description', 'Controllable'];
    rows = [['2 Rent - Land & Building', '4300591', 'Rent', 'Controllable']];
  } else {
    assert.ok(statement.includes('`cost_category_key`'));
    columns = ['Cost Category', 'Controllable'];
    rows = [['2 Rent - Land & Building', 'Controllable']];
  }
  return Response.json({
    ...result(rows),
    manifest: { schema: { columns: columns.map((name) => ({ name })) }, total_row_count: rows.length }
  });
}

function setConnection(t) {
  for (const [key, value] of Object.entries({
    DATABRICKS_HOST: 'databricks.example.test',
    DATABRICKS_TOKEN: 'test-token',
    DATABRICKS_SQL_WAREHOUSE_ID: 'test-warehouse'
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
  }
}

test('new ledger preserves credits, QMI scope, central SDS facilities and chunked results', async (t) => {
  setConnection(t);
  let statement;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const lookup = lookupResponse(init);
    if (lookup) return lookup;
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.statement.startsWith('DESCRIBE HISTORY')) return historyResponse();
      if (body.parameters.length) return Response.json(result([]));
      statement = body.statement;
      return Response.json(result([
        row('CWI1', '0004300591', 100),
        row('SDS1', '4300591', 200),
        row('TDA87FC0', '4300591', 50),
        row('CWI1', '4300625', 999), // SDS-only account must not enter CWI.
        row('UNKNOWN', '4300591', 999)
      ], { next_chunk_internal_link: '/api/2.0/sql/statements/cost-test/result/chunks/1' }));
    }
    return Response.json({ data_array: [row('CWI1', '4300591', -25)] });
  });
  const payload = await readControllableCostsDatabricksNewData();
  assert.match(statement, /FROM `source_systems_dev`.`sql_central_integration`.`lfc_transaction_details_s3`/);
  assert.match(statement, /UPPER\(TRIM\(CAST\(RCNTR AS STRING\)\)\) AS cost_center/);
  assert.match(statement, /TRY_CAST\(KSL AS DOUBLE\) AS cost/);
  assert.doesNotMatch(statement, /DOC_NET_VALUE|ABS\(/);
  assert.equal(payload.tableName, 'source_systems_dev.sql_central_integration.lfc_transaction_details_s3');
  assert.equal(payload.amountField, 'KSL');
  assert.equal(payload.sourceKind, 'new');
  assert.equal(payload.totalCost, 325);
  assert.equal(payload.rows.find((r) => r.facility === 'Facility A').cost, 75);
  assert.equal(payload.rows.find((r) => r.facility === 'Strategic Deterrent Facility/Operations').cost, 50);
  assert.ok(payload.rows.every((r) => r.controllable === 'Controllable'));
  assert.equal(payload.excludedBySqlScopeRowCount, 1);
  assert.equal(payload.hierarchyUnmatchedRowCount, 1);
});

test('existing raw card retains its original table and amount field', async (t) => {
  setConnection(t);
  let statement;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const lookup = lookupResponse(init);
    if (lookup) return lookup;
    statement = JSON.parse(init.body).statement;
    return Response.json(result([row('CWI1', '4300591', -12)]));
  });
  const payload = await readControllableCostsDatabricksRawData();
  assert.match(statement, /FROM `finance_dev`.`analytics`.`dev_cv_transaction_details`/);
  assert.match(statement, /TRY_CAST\(DOC_NET_VALUE AS DOUBLE\) AS cost/);
  assert.equal(payload.amountField, 'DOC_NET_VALUE');
  assert.equal(payload.totalCost, -12);
});

test('new ledger fails explicitly when the source cannot be queried', async (t) => {
  setConnection(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'TABLE_NOT_FOUND' }, { status: 404 }));
  await assert.rejects(readControllableCostsDatabricksNewData(), /TABLE_NOT_FOUND/);
});

test('Databricks labor uses signed hour quantities and the QMI cost-center hierarchy', async (t) => {
  setConnection(t);
  const { readLaborDatabricksData } = await import('../laborDatabricksRepository.js');
  const laborColumns = ['year', 'month', 'cost_center', 'entered_hours'];
  let statement;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const lookup = lookupResponse(init);
    if (lookup) return lookup;
    statement = JSON.parse(init.body).statement;
    return Response.json({
      ...result([
        ['2025', '1', 'CWI1', '120.50'],
        ['2025', '2', 'SDS1', '-2.25'],
        ['2025', '2', 'TDA87FC0', '0'],
        ['2025', '2', 'UNKNOWN', '5']
      ]),
      manifest: { schema: { columns: laborColumns.map((name) => ({ name })) } }
    });
  });
  const payload = await readLaborDatabricksData();
  assert.ok(statement.includes('FROM source_systems_dev.sql_central_integration.lfc_transaction_details_s3'));
  assert.ok(statement.includes("TRIM(RACCT) LIKE '00041%'"));
  assert.ok(statement.includes("UPPER(TRIM(RUNIT)) = 'H'"));
  assert.ok(statement.includes('TRY_CAST(NET_MSL AS DECIMAL(24, 4))'));
  assert.ok(statement.includes('SUM(hours_quantity) AS entered_hours'));
  assert.ok(statement.includes('year * 100 + month < YEAR(CURRENT_DATE()) * 100 + MONTH(CURRENT_DATE())'));
  assert.doesNotMatch(statement, /\bKSL\b|labor_category/);
  assert.equal(payload.sourceRowCount, 4);
  assert.deepEqual(payload.rows, [
    {
      year: 2025, month: 1, cost_center: 'CWI1', division: cwi,
      business_unit: 'CWI BU', facility: 'Facility A', entered_hours: 120.5
    },
    {
      year: 2025, month: 2, cost_center: 'SDS1', division: sds,
      business_unit: 'SDS BU', facility: 'Facility B', entered_hours: -2.25
    },
    {
      year: 2025, month: 2, cost_center: 'TDA87FC0', division: sds,
      business_unit: 'SDS BU', facility: 'Unmapped', entered_hours: 0
    }
  ]);
});

test('new ledger continues short inline pages through the last completed month', async (t) => {
  setConnection(t);
  const originalFetch = globalThis.fetch;
  let statement;
  globalThis.fetch = async (url, init) => {
    const lookup = lookupResponse(init);
    if (lookup) return lookup;
    const body = JSON.parse(init.body);
    statement = body.statement;
    assert.equal(body.disposition, 'INLINE');
    if (statement.startsWith('DESCRIBE HISTORY')) return historyResponse();
    assert.match(statement, /VERSION AS OF 42/);
    if (!body.parameters.length) return Response.json(result([row('CWI1', '4300591', -7)]));
    const center = body.parameters.find((parameter) => parameter.name === 'cost_center').value;
    if (center === 'SDS1') return Response.json(result([]));
    assert.equal(center, 'CWI1');
    return Response.json({
      ...result([]),
      manifest: { schema: { columns: columns.map((name) => ({ name })) }, total_row_count: 1 },
      result: { data_array: [row('SDS1', '4300591', 20)] }
    });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    delete globalThis.__qmiDatabricksLargeResultFetchEnabled;
  });
  const { enableDatabricksExternalLinksForCostResults } = await import('../databricksExternalLinksFetch.js');
  enableDatabricksExternalLinksForCostResults();
  const payload = await readControllableCostsDatabricksNewData();
  const now = new Date();
  assert.ok(statement.includes(`year < ${now.getUTCFullYear()}`));
  assert.ok(statement.includes(`month <= ${now.getUTCMonth()}`));
  assert.equal(payload.totalCost, 13);
});

