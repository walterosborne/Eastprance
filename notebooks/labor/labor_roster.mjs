// Input stays in memory; only grouped data is written to stdout.
import { getLaborRosterConfig, readLaborRosterLookup, joinLaborFacilities,
  isDefenseLaborRow, resolveLaborDivision } from '../../server/laborRosterDatabricksRepository.js';
console.log = console.error;
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const lookup = await readLaborRosterLookup(getLaborRosterConfig(), rows);
if (process.argv[2] === 'snapshot') {
  process.stdout.write(JSON.stringify(joinLaborFacilities(rows, lookup)));
} else if (process.argv[2] === 'coverage') {
  const groups = new Map();
  for (const row of rows) {
    if (!isDefenseLaborRow(row, lookup)) continue;
    const division = resolveLaborDivision(row, lookup) || '';
    const key = JSON.stringify([row.year, row.month, division]);
    const group = groups.get(key) ?? {year: row.year, month: row.month, division, row_count: 0};
    group.row_count += row.row_count;
    groups.set(key, group);
  }
  process.stdout.write(JSON.stringify([...groups.values()]));
} else {
  throw new Error('Unknown roster operation.');
}
