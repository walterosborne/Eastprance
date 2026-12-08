import {
  createTimer,
  formatDuration,
  logDebug,
  logError
} from './debugLogger.js';
import { getLaborRosterConfig } from './laborRosterDatabricksRepository.js';
import { executeDatabricksQuery } from './databricksQuery.js';

const SIF_KPI_ID = 5;
const POTENTIAL_SIF_KPI_ID = 6;
const NMFR_KPI_ID = 4;
const INCIDENT_ORG_UNIT_NAME = 'Defense';
const SAFETY_EVENTS_TABLE_NAME = 'integrated_operations_dev.analytics.safety_events';
const SAFETY_EVENTS_TABLE_SQL = '`integrated_operations_dev`.`analytics`.`safety_events`';
const METRIC_DEFINITIONS = {
  sif: {
    kpiId: SIF_KPI_ID,
    kpiName: 'Significant Injuries or Fatalities (SIF)',
    kpiUpper: 'SIF INCIDENTS'
  },
  potentialSif: {
    kpiId: POTENTIAL_SIF_KPI_ID,
    kpiName: 'Potential Significant Injuries or Fatalities (pSIF)',
    kpiUpper: 'POTENTIAL SIF INCIDENTS'
  },
  nmfr: {
    kpiId: NMFR_KPI_ID,
    kpiName: 'Near Miss Frequency Rate (NMFR)',
    kpiUpper: 'NEAR MISS FREQUENCY RATE'
  }
};

function normalizeNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeInteger(value) {
  const number = normalizeNumber(value);
  return Number.isInteger(number) ? number : null;
}

function normalizeText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function padMonth(month) {
  return String(month).padStart(2, '0');
}

function formatMonthStartDate(year, month) {
  return `${year}-${padMonth(month)}-01`;
}

export function getWorkingDaysInMonth(year, month) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let workingDayCount = 0;

  for (let day = 1; day <= lastDay; day += 1) {
    const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

    if (dayOfWeek !== 0 && dayOfWeek !== 6) {
      workingDayCount += 1;
    }
  }

  return workingDayCount;
}

export function calculateNmfr(nearMissCount, employeeCount, workingDays) {
  if (!Number.isFinite(employeeCount) || employeeCount <= 0) {
    return 0;
  }

  if (!Number.isFinite(workingDays) || workingDays <= 0) {
    return 0;
  }

  return Number(((200000 * nearMissCount) / (employeeCount * 8 * workingDays)).toFixed(2));
}

function createMetricRow(metricKey, year, month, actualValue, extras = {}) {
  const metricDefinition = METRIC_DEFINITIONS[metricKey];

  return {
    kpi_id: metricDefinition.kpiId,
    kpi_name: metricDefinition.kpiName,
    kpi_upper: metricDefinition.kpiUpper,
    org_unit_type: 'Bus unit',
    org_unit_name: INCIDENT_ORG_UNIT_NAME,
    date: formatMonthStartDate(year, month),
    actual_value: actualValue,
    year,
    month,
    ...extras
  };
}

function buildMetricPayloadsFromMonthlyCounts(monthlyCounts) {
  const orderedMonths = [...monthlyCounts].sort((left, right) => {
    if (left.year !== right.year) {
      return left.year - right.year;
    }

    return left.month - right.month;
  });

  const sifRows = [];
  const potentialSifRows = [];

  orderedMonths.forEach((row) => {
    const sifCount = Number(row.sif_count ?? 0);
    const potentialSifCount = Number(row.potential_sif_count ?? 0);

    sifRows.push(
      createMetricRow('sif', row.year, row.month, sifCount, {
        division: row.division,
        site: row.site,
        event_count: sifCount
      })
    );
    potentialSifRows.push(
      createMetricRow('potentialSif', row.year, row.month, potentialSifCount, {
        division: row.division,
        site: row.site,
        event_count: potentialSifCount
      })
    );

  });

  const metrics = {
    sif: {
      kpiId: SIF_KPI_ID,
      rowCount: sifRows.length,
      rows: sifRows
    },
    potentialSif: {
      kpiId: POTENTIAL_SIF_KPI_ID,
      rowCount: potentialSifRows.length,
      rows: potentialSifRows
    }
  };

  return metrics;
}

async function readSafetyMonthlyCounts() {
  const result = await executeDatabricksQuery({
    scope: 'safety',
    tableName: SAFETY_EVENTS_TABLE_NAME,
    query: `
    WITH parsed_events AS (
      SELECT
        TRY_CAST(source.\`Date\` AS DATE) AS \`event_date\`,
        TRIM(COALESCE(source.\`Division\`, '')) AS \`division\`,
        TRIM(COALESCE(source.\`Site\`, '')) AS \`site\`,
        COALESCE(TRY_CAST(source.\`SIF\` AS int), 0) AS \`sif_flag\`,
        COALESCE(TRY_CAST(source.\`pSIF\` AS int), 0) AS \`potential_sif_flag\`,
        COALESCE(TRY_CAST(source.\`Near Miss\` AS int), 0) AS \`near_miss_flag\`
      FROM ${SAFETY_EVENTS_TABLE_SQL} AS source
    ),
    classified_events AS (
      SELECT
        YEAR(source.\`event_date\`) AS \`year\`,
        MONTH(source.\`event_date\`) AS \`month\`,
        source.\`division\` AS \`division\`,
        source.\`site\` AS \`site\`,
        CASE
          WHEN source.\`sif_flag\` = 1 THEN 1
          ELSE 0
        END AS \`sif_count\`,
        CASE
          WHEN source.\`sif_flag\` = 0
            AND source.\`potential_sif_flag\` = 1 THEN 1
          ELSE 0
        END AS \`potential_sif_count\`,
        CASE
          WHEN source.\`sif_flag\` = 0
            AND source.\`potential_sif_flag\` = 0
            AND source.\`near_miss_flag\` = 1 THEN 1
          ELSE 0
        END AS \`near_miss_count\`
      FROM parsed_events AS source
      WHERE source.\`event_date\` IS NOT NULL
    )
    SELECT
      \`year\`,
      \`month\`,
      \`division\`,
      \`site\`,
      SUM(\`sif_count\`) AS \`sif_count\`,
      SUM(\`potential_sif_count\`) AS \`potential_sif_count\`,
      SUM(\`near_miss_count\`) AS \`near_miss_count\`
    FROM classified_events
    WHERE \`year\` IS NOT NULL
      AND \`month\` BETWEEN 1 AND 12
    GROUP BY
      \`year\`,
      \`month\`,
      \`division\`,
      \`site\`
    HAVING
      SUM(\`sif_count\`) + SUM(\`potential_sif_count\`) + SUM(\`near_miss_count\`) > 0
    ORDER BY
      \`year\` ASC,
      \`month\` ASC,
      \`division\` ASC,
      \`site\` ASC;
  `
  });

  return result.map((row) => ({
    year: normalizeInteger(row.year),
    month: normalizeInteger(row.month),
    division: normalizeText(row.division),
    site: normalizeText(row.site),
    sif_count: normalizeInteger(row.sif_count) ?? 0,
    potential_sif_count: normalizeInteger(row.potential_sif_count) ?? 0,
    near_miss_count: normalizeInteger(row.near_miss_count) ?? 0
  }));
}

export async function readSafetyEventMetricsData() {
  const stopTimer = createTimer();

  try {
    const monthlyCounts = await readSafetyMonthlyCounts();
    const payload = {
      source: 'databricks',
      tableName: SAFETY_EVENTS_TABLE_NAME,
      rowCount: monthlyCounts.length,
      metrics: buildMetricPayloadsFromMonthlyCounts(monthlyCounts)
    };
    logDebug('safety', 'Safety incident Databricks query completed.', {
      tableName: payload.tableName,
      rowCount: payload.rowCount,
      duration: formatDuration(stopTimer())
    });
    return payload;
  } catch (error) {
    logError('safety', 'Safety incident Databricks query failed.', error, {
      tableName: SAFETY_EVENTS_TABLE_NAME,
      duration: formatDuration(stopTimer())
    });
    throw error;
  }
}

export async function readSafetyNmfrData() {
  const { tableSql } = getLaborRosterConfig();
  const [events, headcounts] = await Promise.all([
    readSafetyMonthlyCounts(),
    executeDatabricksQuery({
      scope: 'nmfr-standard-headcount', tableName: tableSql,
      query: `
        WITH snapshots AS (
          SELECT CAST(effective_date AS DATE) AS snapshot_date,
                 YEAR(effective_date) AS year, MONTH(effective_date) AS month,
                 TRIM(org_structure_lvl3) AS division, is_standard_headcount,
                 MAX(CAST(effective_date AS DATE)) OVER (
                   PARTITION BY YEAR(effective_date), MONTH(effective_date)
                 ) AS last_snapshot
          FROM ${tableSql}
          WHERE effective_date IS NOT NULL AND UPPER(TRIM(org_structure_lvl2)) LIKE '%DEFENSE%'
        )
        SELECT year, month, division, COUNT_IF(is_standard_headcount = 1) AS employee_count
        FROM snapshots WHERE snapshot_date = last_snapshot
        GROUP BY year, month, division
      `
    })
  ]);
  return { events, headcounts, source: 'databricks', tableName: SAFETY_EVENTS_TABLE_NAME };
}

// Grouped headcounts are shared by the card and workbook, including division exclusions.
export function buildNmfrDataset({ events, headcounts, source, tableName, refreshedAt }, resolveDivision) {
  const months = new Map();
  for (const row of headcounts) {
    const period = Number(row.year) * 100 + Number(row.month);
    const counts = months.get(period) ?? new Map();
    months.set(period, counts);
    const division = resolveDivision(row.division || 'Unmapped');
    if (division != null) counts.set(division, (counts.get(division) ?? 0) + Number(row.employee_count));
  }
  const totals = new Map([...months].map(([period, counts]) =>
    [period, [...counts.values()].reduce((sum, n) => sum + n, 0)]));
  const observed = new Set();
  const rows = [];
  function add(row) {
    const { year, month, division, site, near_miss_count } = row;
    const period = year * 100 + month;
    const employees = totals.get(period) ?? null;
    const days = getWorkingDaysInMonth(year, month);
    rows.push(createMetricRow('nmfr', year, month,
      employees > 0 ? calculateNmfr(near_miss_count, employees, days) : null,
      { division, site, near_miss_count, employee_count: employees, working_days: days }));
    observed.add(period);
  }
  for (const row of events) {
    if (resolveDivision(row.division) != null) add(row);
  }
  for (const [period, employees] of totals) {
    if (employees > 0 && !observed.has(period)) add({
      year: Math.floor(period / 100), month: period % 100, division: '', site: '', near_miss_count: 0
    });
  }
  return { months, payload: { rows, rowCount: rows.length, source, tableName, refreshedAt, kpiId: NMFR_KPI_ID,
    orgUnitName: INCIDENT_ORG_UNIT_NAME } };
}

export function getSafetyMetricPayload(safetyMetricsPayload, metricKey) {
  const metricPayload = safetyMetricsPayload.metrics?.[metricKey];

  if (!metricPayload) {
    throw new Error(`Unknown safety metric key: ${metricKey}`);
  }

  return {
    source: safetyMetricsPayload.source,
    refreshedAt: safetyMetricsPayload.refreshedAt,
    tableName: safetyMetricsPayload.tableName,
    rowCount: metricPayload.rowCount,
    kpiId: metricPayload.kpiId,
    orgUnitName: INCIDENT_ORG_UNIT_NAME,
    rows: metricPayload.rows
  };
}
