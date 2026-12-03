import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const { readOtdData } = await import('../otdRepository.js');
const { readSafetyEventMetricsData, readSafetyNmfrData, buildNmfrDataset, getSafetyMetricPayload } = await import('../sifRepository.js');
const { executeDatabricksQuery } = await import('../databricksQuery.js');

function connect(t) {
  for (const [name, value] of Object.entries({
    DATABRICKS_LABOR_ROSTER_CATALOG: 'human_resources', DATABRICKS_LABOR_ROSTER_SCHEMA: 'mart',
    DATABRICKS_LABOR_ROSTER_TABLE: 'roster_fiscal_month_end_non_sensitive',
    DATABRICKS_HOST: 'https://warehouse.example.test/',
    DATABRICKS_TOKEN: 'test-token',
    DATABRICKS_SQL_WAREHOUSE_ID: 'test-warehouse'
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous);
  }
}
function result(columns, rows, extra = {}) {
  return {
    statement_id: 'test-statement',
    status: { state: 'SUCCEEDED' },
    manifest: { schema: { columns: columns.map((name) => ({ name })) }, total_row_count: rows.length },
    result: { data_array: rows },
    ...extra
  };
}
const safetyColumns = ['year', 'month', 'division', 'site', 'sif_count', 'potential_sif_count', 'near_miss_count'];

test('OTD reads Databricks across reporting years and preserves the API row contract', async (t) => {
  connect(t);
  const columns = ['Timeline', 'Program', 'Division', 'Business Unit', 'Project ID', 'Site', 'Type', 'JAN', 'FEB', 'Year'];
  const rows = [
    ['Contract Commitment', 'Program A', 'Weapon Systems', 'WS Armament Systems', 'P1', 'Facility A', 'Delivery', '10', null, '2025'],
    ['Actuals Delivered', 'Program A', 'Weapon Systems', 'WS Armament Systems', 'P1', 'Facility A', 'Delivery', '8', '2', '2026']
  ];
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(url, /^https:\/\/warehouse.example.test\/api\/2.0\/sql\/statements/);
    assert.equal(init.headers.Authorization, 'Bearer test-token');
    if (init.method === 'POST') {
      posts += 1;
      const body = JSON.parse(init.body);
      assert.equal(body.warehouse_id, 'test-warehouse');
      assert.match(body.statement, /FROM `integrated_operations_dev`\.`analytics`\.`otd`/);
      assert.match(body.statement, /`Business Unit`/);
      assert.doesNotMatch(body.statement, /\[|ecosystem_source/);
      return Response.json(result(columns, rows.slice(0, 1), {
        manifest: { schema: { columns: columns.map((name) => ({ name })) }, total_row_count: 2 },
        result: { data_array: rows.slice(0, 1), next_chunk_internal_link: '/api/2.0/sql/statements/test-statement/result/chunks/1' }
      }));
    }
    return Response.json({ data_array: rows.slice(1) });
  });
  const payload = await readOtdData();
  assert.equal(posts, 1);
  assert.equal(payload.source, 'databricks');
  assert.equal(payload.tableName, 'integrated_operations_dev.analytics.otd');
  assert.equal(payload.rowCount, 2);
  assert.deepEqual(payload.rows.map((r) => r.year), [2025, 2026]);
  assert.deepEqual(payload.rows.map((r) => r.JAN), [10, 8]);
  assert.equal(payload.rows[0].FEB, null);
  assert.equal(payload.rows[1].measure_type, 'Actuals Delivered');
  assert.equal(payload.rows[0].business_unit, 'WS Armament Systems');
  assert.equal(payload.rows[0].project_id, 'P1');
});

test('SIF and pSIF use Databricks monthly totals without a SQL connection', async (t) => {
  connect(t);
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const statement = JSON.parse(init.body).statement;
    assert.match(statement, /FROM `integrated_operations_dev`\.`analytics`\.`safety_events`/);
    assert.match(statement, /TRY_CAST\(source\.`Date` AS DATE\)/);
    assert.match(statement, /source\.`sif_flag` = 0\s+AND source\.`potential_sif_flag` = 1/);
    assert.match(statement, /source\.`potential_sif_flag` = 0\s+AND source\.`near_miss_flag` = 1/);
    assert.doesNotMatch(statement, /TRY_CONVERT|\[/);
    return Response.json(result(safetyColumns, [['2026', '1', ' DS Weapon Systems ', ' Facility A ', '2', '3', '4']]));
  });
  const payload = await readSafetyEventMetricsData();
  const sif = getSafetyMetricPayload(payload, 'sif');
  const psif = getSafetyMetricPayload(payload, 'potentialSif');
  assert.equal(sif.source, 'databricks');
  assert.equal(sif.tableName, 'integrated_operations_dev.analytics.safety_events');
  assert.equal(sif.rows[0].actual_value, 2);
  assert.equal(psif.rows[0].actual_value, 3);
  assert.equal(sif.rows[0].division, 'DS Weapon Systems');
  assert.equal(sif.rows[0].site, 'Facility A');
  assert.equal(sif.rows[0].date, '2026-01-01');
  assert.equal(payload.metrics.nmfr, undefined);
});

test('NMFR uses each fiscal snapshot, division exclusions and standard headcount only', async t => {
  connect(t);
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const sql = JSON.parse(init.body).statement;
    if (sql.includes('safety_events')) {
      return Response.json(result(safetyColumns, [1, 2, 4].map(month => [2026, month, 'WS', 'A', 0, 0, 4])));
    }
    assert.match(sql, /FROM `human_resources`\.`mart`\.`roster_fiscal_month_end_non_sensitive`/);
    assert.match(sql, /COUNT_IF\(is_standard_headcount = 1\)/);
    assert.doesNotMatch(sql, /myid|worker_id|is_active/i);
    return Response.json(result(['year', 'month', 'division', 'employee_count'], [
      [2026, 1, 'WS', 100], [2026, 1, 'Excluded', 40], [2026, 2, 'WS', 200], [2026, 3, 'WS', 250]
    ]));
  });
  const { payload, months } = buildNmfrDataset(await readSafetyNmfrData(), name => name === 'Excluded' ? null : name);
  const rates = Object.fromEntries(payload.rows.map(row => [row.month, row.actual_value]));
  assert.deepEqual(rates, { 1: 45.45, 2: 25, 3: 0, 4: null });
  const { buildNmfrTestWorkbook } = await import('../diagnostics/nmfrReport.js');
  const { default: XLSX } = await import('xlsx');
  const book = XLSX.read(buildNmfrTestWorkbook(payload.rows, months, new Date('2026-04-15Z')));
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: null });
  assert.deepEqual(rows[0].slice(2), ['Total employees', 'WS', 'Working days']);
  assert.deepEqual(rows.slice(-4).map(row => row.slice(1)), [
    [4, 100, 100, 22], [8, 200, 200, 20], [8, 250, 250, 22], [12, null, null, 22]
  ]);
});

test('Databricks failures propagate instead of showing local file data', async (t) => {
  connect(t);
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ message: 'TABLE_NOT_FOUND' }, { status: 404 }));
  await assert.rejects(readOtdData(), /TABLE_NOT_FOUND/);
  await assert.rejects(readSafetyEventMetricsData(), /TABLE_NOT_FOUND/);
  await assert.rejects(readSafetyNmfrData(), /TABLE_NOT_FOUND/);
});

test('Databricks transport polls running statements and rejects incomplete or failed results', async (t) => {
  connect(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json(++calls === 1
    ? { statement_id: 'test-statement', status: { state: 'RUNNING' } }
    : result(['value'], [['12']])));
  const args = { scope: 'test', tableName: 'test', query: 'SELECT 12' };
  assert.deepEqual(await executeDatabricksQuery(args), [{ value: '12' }]);
  assert.equal(calls, 2);
  t.mock.method(globalThis, 'fetch', async () => Response.json(result(['value'], [], {
    manifest: { total_row_count: 1, truncated: true }
  })));
  await assert.rejects(executeDatabricksQuery(args), /Incomplete Databricks result/);
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    status: { state: 'FAILED', error: { message: 'Permission denied' } }
  }));
  await assert.rejects(executeDatabricksQuery(args), /Permission denied/);
  delete process.env.DATABRICKS_TOKEN;
  await assert.rejects(executeDatabricksQuery(args), /Missing Databricks environment variables: DATABRICKS_TOKEN/);
});
