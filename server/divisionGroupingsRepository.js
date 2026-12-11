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
      SELECT Name AS original, Name AS division, 1 AS canonical, false AS excluded FROM ${schema}.divisions
      UNION ALL
      SELECT g.Original AS original, d.Name AS division, 0 AS canonical, COALESCE(g.Excluded, false) AS excluded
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
  const excluded = new Set(rows.filter(row => String(row.excluded).toLowerCase() === 'true')
    .map(row => key(row.division)));
  return { lookup, excluded };
}

export async function getDivisionGroupingRules() {
  if (cached && Date.now() - cached.loaded < cacheTime) return cached.rules;
  if (!pending) {
    pending = loadDivisionGroupings().then(rules => {
      cached = { rules, loaded: Date.now() };
      return rules;
    }).finally(() => { pending = null; });
  }
  return pending;
}

export async function getDivisionGroupings() {
  return (await getDivisionGroupingRules()).lookup;
}

export function divisionIsExcluded(value, rules) {
  return rules.excluded.has(key(groupedDivision(value, rules.lookup)));
}

export function groupedDivision(value, lookup) {
  return lookup.get(key(value)) ?? value;
}

export async function applyDivisionGroupingsToPayload(payload, groupingRules, scope) {
  if (!Array.isArray(payload?.rows) || !payload.rows.some(row => row.division)) return payload;
  let rules;
  try {
    rules = groupingRules ?? await getDivisionGroupingRules();
  } catch (error) {
    logError('division-groupings', 'Unable to group divisions. Returning source labels.', error);
    return { ...payload, divisionGroupingWarning: 'Division groupings unavailable.' };
  }
  const rows = [];
  for (const row of payload.rows) {
    let division = groupedDivision(row.division, rules.lookup);
    let result = row;
    if (scope === 'labor-new' && key(division) === 'sector hq'
      && key(row.__business_unit_original || row.business_unit) === 'ws division staff') {
      division = 'Weapon Systems';
      result = { ...row, business_unit: 'WS Division Staff',
        __business_unit_group: 'WS Division Staff', __business_unit_mapped: true };
    }
    if (rules.excluded.size && rules.excluded.has(key(division))) continue;
    rows.push(division === row.division ? result : {
      ...result, division, __division_original: row.__division_original ?? row.division
    });
  }
  return { ...payload, rowCount: rows.length, rows };
}
