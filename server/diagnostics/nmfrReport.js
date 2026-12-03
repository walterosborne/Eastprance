import XLSX from 'xlsx-js-style';
import { SCORECARD_START_STAMP, isScorecardSourceRow } from '../../shared/scorecardMonths.mjs';
import { getWorkingDaysInMonth } from '../sifRepository.js';

const notes = [
  'Each total includes reported near misses in the row month and the preceding 11 calendar months. Months with no qualifying reports contribute zero. The current month is month to date.',
  'Employee counts use the fiscal month-end snapshot for the row month. Only Defense Systems standard headcount is included. Blank counts indicate a missing snapshot.',
  'The card uses near misses reported in the row month. The rolling total is provided separately for review.',
  'Working days count Monday through Friday for the full calendar month, including weekday holidays.'
];

export function renderNmfrTestPage() {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Near Miss Frequency Rate test</title><style>body{font:16px/1.5 system-ui;margin:4vw;color:#172536}p{max-width:80ch}
    a{display:inline-block;background:#164d75;color:white;padding:.45rem .8rem;border-radius:.3rem}</style>
    <main><h1>Near Miss Frequency Rate test</h1><p><a href="?download=xlsx">Download monthly Excel workbook</a></p>
    ${notes.map(note => `<p>${note}</p>`).join('')}</main></html>`;
}

const monthIndex = (year, month) => year * 12 + month - 1;

export function buildNmfrTestWorkbook(rows, months, now = new Date()) {
  const monthly = new Map();
  for (const row of rows) {
    if (!isScorecardSourceRow(row, 'nmfr')) continue;
    const index = monthIndex(row.year, row.month);
    monthly.set(index, (monthly.get(index) ?? 0) + Number(row.near_miss_count));
  }

  const divisions = [...new Set([...months.values()].flatMap(counts => [...counts.keys()]))].sort();
  const data = [['Month', 'Near misses (trailing 12 months)', 'Total employees', ...divisions, 'Working days']];
  const start = new Date(SCORECARD_START_STAMP);
  const last = monthIndex(now.getUTCFullYear(), now.getUTCMonth() + 1);
  for (let index = monthIndex(start.getUTCFullYear(), start.getUTCMonth() + 1); index <= last; index++) {
    const year = Math.floor(index / 12);
    const month = index % 12 + 1;
    let rolling = 0;
    for (let offset = 0; offset < 12; offset++) rolling += monthly.get(index - offset) ?? 0;
    const counts = months.get(year * 100 + month);
    const total = counts ? [...counts.values()].reduce((sum, n) => sum + n, 0) : null;
    data.push([new Date(year, month - 1, 1), rolling, total, ...divisions.map(name => counts ? counts.get(name) ?? 0 : null), getWorkingDaysInMonth(year, month)]);
  }

  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(data, { dateNF: 'mmm yyyy' });
  sheet['!cols'] = data[0].map(label => ({ wch: Math.max(14, label.length + 3) }));
  sheet['!autofilter'] = { ref: sheet['!ref'] };
  XLSX.utils.book_append_sheet(book, sheet, 'Monthly NMFR inputs');
  const definitions = XLSX.utils.aoa_to_sheet([['Report notes'], ...notes.map(note => [note])]);
  definitions['!cols'] = [{ wch: 100 }];
  for (let i = 1; i <= notes.length; i++) definitions['A' + (i + 1)].s = { alignment: { wrapText: true } };
  definitions['!rows'] = [{}, ...notes.map(() => ({ hpt: 45 }))];
  XLSX.utils.book_append_sheet(book, definitions, 'Notes');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}
