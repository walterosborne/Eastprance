import { executeDatabricksQuery } from './databricksQuery.js';
import { logError } from './debugLogger.js';
import { normalizeDivisionValue } from '../shared/scorecardMonths.mjs';

const schema = 'integrated_operations_dev.analytics';
const cacheTime = 5 * 60 * 1000;
let cached;
let pending;

function key(label) {
  return normalizeDivisionValue(label).replace(/\s+/g, ' ').toLowerCase();
}

async function loadDivisionGroupings() {
  const rows = await executeDatabricksQuery({
    scope: 'division-groupings',
    tableName: `${schema}.divisiongroupings`,
    query: `
      SELECT Name AS original, Name AS division, 1 AS canonical FROM ${schema}.divisions
      UNION ALL
      SELECT g.Original AS original, d.Name AS division, 0 AS canonical
      FROM ${schema}.divisiongroupings g JOIN ${schema}.divisions d ON d.Id = g.DivisionId
    `
  });
  const lookup = new Map();
  const canonical = new Set(rows.filter(row => Number(row.canonical) === 1).map(row => key(row.original)));
  for (const row of rows) {
    const original = key(row.original);
    const division = normalizeDivisionValue(row.division);
    if (!original || !division || (!Number(row.canonical) && canonical.has(original))) continue;
    if (lookup.has(original) && lookup.get(original) !== division) {
      throw new Error(`Conflicting division mappings for ${row.original}.`);
    }
    lookup.set(original, division);
  }
  return lookup;
}

export async function getDivisionGroupings() {
  if (cached && Date.now() - cached.loaded < cacheTime) return cached.lookup;
  if (!pending) {
    pending = loadDivisionGroupings().then(lookup => {
      cached = { lookup, loaded: Date.now() };
      return lookup;
    }).finally(() => { pending = null; });
  }
  return pending;
}

export function groupedDivision(value, lookup) {
  return lookup.get(key(value)) ?? value;
}

export async function applyDivisionGroupingsToPayload(payload) {
  if (!Array.isArray(payload?.rows) || !payload.rows.some(row => row.division)) return payload;
  let lookup;
  try {
    lookup = await getDivisionGroupings();
  } catch (error) {
    logError('division-groupings', 'Unable to group divisions. Returning source labels.', error);
    return { ...payload, divisionGroupingWarning: 'Division groupings unavailable.' };
  }
  return { ...payload, rows: payload.rows.map(row => {
    const division = groupedDivision(row.division, lookup);
    return division === row.division ? row : { ...row, division, __division_original: row.division };
  }) };
}
