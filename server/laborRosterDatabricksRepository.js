import { executeDatabricksQuery } from './databricksQuery.js';

// The fiscal month-end roster is approved only for Labor Utilization attribution and the monthly standard-headcount denominator for Near Miss Frequency Rate (NMFR), including diagnostics for those uses.
const INVALID_CITIES = new Set(['UNKNOWN CITY', 'UNKNOWN', 'N/A']);
// A bounded batch keeps each response below Databricks' 26 MB INLINE limit.
const MYID_BATCH_SIZE = 500;
const MAX_CONCURRENT_BATCHES = 3;
const normalizeText = (value) => String(value ?? '').trim();
const normalizeId = (value) => normalizeText(value).toUpperCase();

export function getLaborRosterConfig(env = process.env) {
  const names = ['DATABRICKS_LABOR_ROSTER_CATALOG', 'DATABRICKS_LABOR_ROSTER_SCHEMA', 'DATABRICKS_LABOR_ROSTER_TABLE'];
  const values = names.map((name) => normalizeText(env[name]));
  const missing = names.filter((_name, index) => !values[index]);
  if (missing.length) {
    throw new Error(`Missing labor roster environment variables: ${missing.join(', ')}`);
  }
  values.forEach((value, index) => {
    if (/[\x00-\x1f\x7f]/.test(value)) {
      throw new Error(`Invalid identifier in ${names[index]}.`);
    }
  });
  // Quote each identifier separately; configuration is never interpolated as SQL syntax.
  return { tableSql: values.map((value) => '`' + value.replace(/`/g, '``') + '`').join('.') };
}

const monthKey = (myid, year, month) => JSON.stringify([normalizeId(myid), Number(year), Number(month)]);

function snapshotDate(value) {
  const match = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  return { year, month, iso: `${match[1]}-${match[2]}-${match[3]}` };
}

function compareCandidates(left, right) {
  if (left.date !== right.date) return left.date > right.date ? 1 : -1;
  if (left.standard !== right.standard) return Number(left.standard) - Number(right.standard);
  return left.workerId.localeCompare(right.workerId, undefined, { numeric: true });
}

export function buildLaborRosterLookup(rows, { includeDivision = false } = {}) {
  const candidates = new Map();
  const causes = new Map();
  const required = ['myid', 'city', 'state', 'sector', 'effective_date', 'is_standard_headcount', 'worker_id'];
  if (includeDivision) required.push('division');
  for (const row of rows) {
    if (required.some((field) => !Object.hasOwn(row, field))) {
      throw new Error('Databricks labor roster is missing required MyID, location, sector, or fiscal snapshot fields.');
    }
    const id = normalizeId(row.myid);
    const date = snapshotDate(row.effective_date);
    if (!id || !date) continue;
    const remote = normalizeId(row.location_name).includes('TELECOMMUTING');
    const city = remote ? 'Remote/Telecommute' : normalizeText(row.city);
    const state = remote ? '' : normalizeText(row.state);
    const candidate = {
      city, state, sector: normalizeId(row.sector),
      division: normalizeText(row.division),
      businessUnit: normalizeText(row.business_unit),
      facilityKey: JSON.stringify([city.toUpperCase(), state.toUpperCase()]),
      date: date.iso,
      standard: ['1', 'TRUE', 'Y', 'YES'].includes(normalizeId(row.is_standard_headcount)),
      workerId: normalizeId(row.worker_id)
    };
    const key = monthKey(id, date.year, date.month);
    const previous = candidates.get(key);
    const comparison = previous ? compareCandidates(candidate, previous.best) : 1;
    if (comparison > 0) candidates.set(key, {
      best: candidate, conflict: false, sectors: new Set(), divisions: new Map(), businessUnits: new Map()
    });
    else if (comparison === 0) {
      if (candidate.facilityKey !== previous.best.facilityKey) previous.conflict = true;
    }
    if (comparison >= 0) {
      const match = candidates.get(key);
      if (candidate.sector) match.sectors.add(candidate.sector.includes('DEFENSE'));
      if (candidate.division) match.divisions.set(normalizeId(candidate.division), candidate.division);
      if (candidate.businessUnit) match.businessUnits.set(normalizeId(candidate.businessUnit), candidate.businessUnit);
    }
  }

  const lookup = new Map();
  // Diagnostic division coverage is independent of whether the location is usable.
  if (includeDivision) {
    lookup.unmappedCauses = causes;
    lookup.invalidCities = new Map();
  }
  lookup.sectors = new Map();
  lookup.divisions = new Map();
  lookup.businessUnits = new Map();
  for (const [key, { best, conflict, sectors, divisions, businessUnits }] of candidates) {
    const defense = sectors.size === 1 ? sectors.values().next().value : null;
    if (defense !== null) lookup.sectors.set(key, defense);
    if (defense !== true) {
      if (includeDivision) causes.set(key, 'No unambiguous Defense sector roster row');
      continue;
    }
    if (divisions.size === 1) lookup.divisions.set(key, divisions.values().next().value);
    if (businessUnits.size === 1) lookup.businessUnits.set(key, businessUnits.values().next().value);
    if (includeDivision) {
      if (conflict) causes.set(key, 'Conflicting locations on tied roster rows');
      else if (!best.city || INVALID_CITIES.has(best.city.toUpperCase())) {
        causes.set(key, 'Missing or invalid roster city');
        lookup.invalidCities.set(key, best.city || '(blank)');
      }
      else causes.delete(key);
    }
    if (!conflict && best.city && !INVALID_CITIES.has(best.city.toUpperCase())) {
      lookup.set(key, { city: best.city, state: best.state, facilityKey: best.facilityKey, snapshotDate: best.date });
    }
  }
  if (includeDivision) lookup.divisionDiagnostics = {
    rows: rows.filter(row => normalizeId(row.sector).includes('DEFENSE')).length,
    populated: rows.filter(row => normalizeId(row.sector).includes('DEFENSE') && normalizeText(row.division)).length,
    resolved: lookup.divisions.size
  };
  return lookup;
}

export async function readLaborRosterLookup(config = getLaborRosterConfig(), laborRows = [], { includeDivision = false, allMonths = false } = {}) {
  try {
    const ids = [...new Set(laborRows.map((row) => normalizeId(row.my_id)).filter(Boolean))];
    let firstPeriod = Infinity;
    let lastPeriod = -Infinity;
    for (const row of laborRows) {
      const period = Number(row.year) * 100 + Number(row.month);
      if (!Number.isInteger(period)) continue;
      firstPeriod = Math.min(firstPeriod, period);
      lastPeriod = Math.max(lastPeriod, period);
    }
    if (!ids.length || !Number.isFinite(firstPeriod)) return new Map();
    const batches = [];
    for (let index = 0; index < ids.length; index += MYID_BATCH_SIZE) {
      batches.push(ids.slice(index, index + MYID_BATCH_SIZE));
    }
    const rows = [];
    for (let index = 0; index < batches.length; index += MAX_CONCURRENT_BATCHES) {
      const results = await Promise.all(batches.slice(index, index + MAX_CONCURRENT_BATCHES).map((batch) =>
        executeDatabricksQuery({
      scope: 'labor-roster',
      tableName: 'configured Databricks labor roster',
      query: `
        -- Return only the most relevant snapshot for each MyID/month.
        -- DENSE_RANK retains tied locations so the app can leave conflicts unmapped.
        WITH ranked AS (
          SELECT
            CAST(\`myid\` AS STRING) AS myid,
            TRIM(CAST(\`work_city\` AS STRING)) AS city,
            TRIM(CAST(\`work_state_code\` AS STRING)) AS state,
            CAST(\`location_name\` AS STRING) AS location_name,
            CAST(\`org_structure_lvl2\` AS STRING) AS sector,
            CAST(\`org_structure_lvl3\` AS STRING) AS division,
            CAST(\`org_structure_lvl4\` AS STRING) AS business_unit,
            CAST(\`effective_date\` AS STRING) AS effective_date,
            CAST(\`is_standard_headcount\` AS STRING) AS is_standard_headcount,
            CAST(\`worker_id\` AS STRING) AS worker_id,
            DENSE_RANK() OVER (
              PARTITION BY UPPER(TRIM(CAST(\`myid\` AS STRING))),
                YEAR(\`effective_date\`), MONTH(\`effective_date\`)
              ORDER BY \`effective_date\` DESC,
                \`is_standard_headcount\` DESC, \`worker_id\` DESC
            ) AS roster_rank
          FROM ${config.tableSql}
          WHERE \`effective_date\` IS NOT NULL
            AND UPPER(TRIM(CAST(\`myid\` AS STRING))) IN (
              ${batch.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ')}
            )
            ${allMonths ? '' : `AND YEAR(effective_date) * 100 + MONTH(effective_date) BETWEEN ${firstPeriod} AND ${lastPeriod}`}
        )
        SELECT myid, city, state, location_name, sector, effective_date, is_standard_headcount, worker_id, division, business_unit
        FROM ranked
        WHERE roster_rank = 1
      `
        })
      ));
      for (const result of results) {
        for (const row of result) rows.push(row);
      }
    }
    const lookup = buildLaborRosterLookup(rows, { includeDivision });
    if (allMonths) return lookup;

    const missingWs = new Map();
    for (const row of laborRows) {
      const id = normalizeId(row.my_id);
      if (id && isDefenseLaborRow(row, lookup) && isWsLabor(row, lookup) &&
          !lookupMonthlyLaborFacility(row, lookup)) missingWs.set(id, row);
    }
    lookup.latestWsLocations = new Map();
    if (missingWs.size) {
      const history = await readLaborRosterLookup(config, [...missingWs.values()], { allMonths: true });
      for (const [key, location] of history) {
        const [id] = JSON.parse(key);
        const latest = lookup.latestWsLocations.get(id);
        if (!latest || latest.snapshotDate < location.snapshotDate) lookup.latestWsLocations.set(id, location);
      }
    }
    return lookup;
  } catch (error) {
    const failure = new Error(`Unable to load the configured Databricks labor roster: ${error.message}`, { cause: error });
    failure.code = 'LABOR_ROSTER_UNAVAILABLE';
    throw failure;
  }
}

export function lookupMonthlyLaborFacility(row, rosterLookup) {
  return rosterLookup.get(monthKey(row.my_id, row.year, row.month));
}

export function isDefenseLaborRow(row, lookup) {
  const sector = lookup.sectors?.get(monthKey(row.my_id, row.year, row.month));
  return sector ?? (normalizeId(row.cost_center_sector) === 'NGRBT');
}

export function resolveLaborDivision(row, lookup) {
  return lookup.divisions?.get(monthKey(row.my_id, row.year, row.month)) ?? row.division;
}

export function isWsLabor(row, lookup) {
  const division = resolveLaborDivision(row, lookup);
  return normalizeId(division).replace(/^DS\s+/, '') === 'WEAPON SYSTEMS';
}

export function resolveLaborFacility(row, lookup) {
  const monthly = lookupMonthlyLaborFacility(row, lookup);
  if (monthly || !isWsLabor(row, lookup)) return monthly;
  return lookup.latestWsLocations?.get(normalizeId(row.my_id));
}

export function joinLaborFacilities(laborRows, rosterLookup) {
  const totals = new Map();
  for (const row of laborRows) {
    if (!isDefenseLaborRow(row, rosterLookup)) continue;
    const employeeMonth = monthKey(row.my_id, row.year, row.month);
    const facility = resolveLaborFacility(row, rosterLookup);
    const result = {
      year: row.year,
      month: row.month,
      division: resolveLaborDivision(row, rosterLookup),
      business_unit: rosterLookup.businessUnits?.get(employeeMonth) ?? row.business_unit,
      cost_center: row.cost_center,
      facility: facility?.city ?? '',
      facility_state: facility?.state ?? '',
      labor_category: row.labor_category
    };
    const key = JSON.stringify(Object.values(result));
    const hours = row.entered_hours == null ? NaN : Number(row.entered_hours);
    if (!Number.isFinite(hours)) throw new Error('Invalid labor hours returned by the DBM query.');
    const existing = totals.get(key);
    if (existing) existing.entered_hours += hours;
    else totals.set(key, { ...result, entered_hours: hours });
  }
  // Return the original facility-level shape; employee identifiers stay on the server.
  return [...totals.values()].map((row) => ({ ...row, entered_hours: Number(row.entered_hours.toFixed(2)) }));
}

