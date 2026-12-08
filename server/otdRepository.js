import {
  createTimer,
  formatDuration,
  logDebug,
  logError
} from './debugLogger.js';
import { executeDatabricksQuery } from './databricksQuery.js';

const MONTH_COLUMNS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const OTD_TABLE_NAME = 'integrated_operations_dev.analytics.otd';
const OTD_TABLE_SQL = '`integrated_operations_dev`.`analytics`.`otd`';
const DEFAULT_OTD_YEAR = 2026;
function normalizeNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeMeasureType(value) {
  const normalizedValue = String(value ?? '').trim();

  if (normalizedValue === 'Contract Commitment') {
    return 'Contract Commitment';
  }

  if (normalizedValue === 'Actual Delivered' || normalizedValue === 'Actuals Delivered') {
    return 'Actuals Delivered';
  }

  return normalizedValue;
}

function normalizeYear(value, fallbackYear = null) {
  const year = Number(value);
  return Number.isInteger(year) ? year : fallbackYear;
}

function normalizeOtdRow(row, fallbackYear = null) {
  if (!Object.hasOwn(row, 'source_site')) throw new Error('OTD query result is missing the source_site column.');
  const normalizedRow = {
    program: row.Program ?? '',
    division: row.Division ?? '',
    business_unit: row['Business Unit'] ?? '',
    project_id: row['Project ID'] ?? '',
    site: row.source_site ?? '',
    type: row.Type ?? '',
    measure_type: normalizeMeasureType(row.Timeline ?? row['2026'] ?? ''),
    year: normalizeYear(row.Year, fallbackYear)
  };

  for (const month of MONTH_COLUMNS) {
    normalizedRow[month] = normalizeNumber(row[month]);
  }

  return normalizedRow;
}

export async function readOtdData() {
  const stopTimer = createTimer();

  try {
    let revision = '';
    let sourceUpdatedAt = null;
    try {
      const [latest] = await executeDatabricksQuery({
        scope: 'otd', tableName: OTD_TABLE_NAME,
        query: `DESCRIBE HISTORY ${OTD_TABLE_SQL} LIMIT 1`
      });
      if (/^\d+$/.test(String(latest?.version))) {
        revision = ` VERSION AS OF ${latest.version}`;
        sourceUpdatedAt = latest.timestamp;
      }
    } catch (error) {
      logDebug('otd', 'OTD table history unavailable.', { message: error.message });
    }
    const result = await executeDatabricksQuery({
      scope: 'otd',
      tableName: OTD_TABLE_NAME,
      query: `
      SELECT
        \`Timeline\`,
        \`Program\`,
        \`Division\`,
        \`Business Unit\`,
        \`Project ID\`,
        \`Site\` AS source_site,
        \`Type\`,
        \`JAN\`,
        \`FEB\`,
        \`MAR\`,
        \`APR\`,
        \`MAY\`,
        \`JUN\`,
        \`JUL\`,
        \`AUG\`,
        \`SEP\`,
        \`OCT\`,
        \`NOV\`,
        \`DEC\`,
        \`Year\`
      FROM ${OTD_TABLE_SQL}${revision}
      ORDER BY \`Year\` ASC, \`Project ID\` ASC, \`Timeline\` ASC;

    `
    });
    const rows = result.map((row) => normalizeOtdRow(row, DEFAULT_OTD_YEAR));

    logDebug('otd', 'OTD Databricks query completed.', {
      tableName: OTD_TABLE_NAME,
      rowCount: rows.length,
      duration: formatDuration(stopTimer())
    });

    return {
      source: 'databricks',
      sourceUpdatedAt,
      tableName: OTD_TABLE_NAME,
      rowCount: rows.length,
      rows
    };
  } catch (error) {
    logError('otd', 'OTD Databricks query failed.', error, {
      tableName: OTD_TABLE_NAME,
      duration: formatDuration(stopTimer())
    });
    throw error;
  }
}
