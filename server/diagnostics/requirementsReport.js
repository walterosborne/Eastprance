import XLSX from 'xlsx-js-style';
import { isScorecardSourceRow, normalizeDivisionValue, OTD_MONTH_COLUMNS } from '../../shared/scorecardMonths.mjs';

const cards = [
  { id: 'cost', tab: 'Cost', color: '4472C4', title: 'Controllable Costs', metric: 'controllableCostsDatabricksNew', scope: 'controllable-costs-databricks-new',
    measure: 'Net cost ($)', amount: row => Number(row.cost) },
  { id: 'labor', tab: 'Labor', color: '548235', title: 'Labor Utilization', metric: 'laborNew', scope: 'labor-new',
    measure: 'Labor hours', amount: row => Number(row.entered_hours) },
  { id: 'escapes', tab: 'Escapes', color: 'C55A11', title: 'Customer Escapes', metric: 'customerEscapes', scope: 'customer-escapes',
    measure: 'Escapes', amount: row => Number(row.software_escapes) + Number(row.hardware_escapes) + Number(row.documentation_escapes) },
  { id: 'otd', tab: 'OTD', color: '008080', title: 'On Time Delivery', metric: 'otd', scope: 'otd',
    measure: 'Contract commitments', amount: row => row.measure_type === 'Contract Commitment'
      ? OTD_MONTH_COLUMNS.reduce((sum, { key }) => sum + Number(row[key] ?? 0), 0) : 0 },
  { id: 'nmfr', tab: 'NMFR', color: '8064A2', title: 'Near Miss Frequency Rate', metric: 'nmfr', scope: 'nmfr', safetyCache: 'safety-nmfr',
    measure: 'Near misses', amount: row => Number(row.near_miss_count) },
  { id: 'potential-sif', tab: 'P-SIF', color: 'BF9000', title: 'Potential SIF', metric: 'potentialSif', scope: 'potential-sif', safetyCache: 'safety-incidents',
    measure: 'Potential SIF incidents', amount: row => Number(row.event_count) },
  { id: 'sif', tab: 'SIF', color: 'A4262C', title: 'SIF', metric: 'sif', scope: 'sif', safetyCache: 'safety-incidents',
    measure: 'SIF incidents', amount: row => Number(row.event_count) }
];

function otdSiteLabel(site) {
  return String(site ?? '').trim();
}

export function findRequirementsCard(id) {
  return cards.find(card => card.id === id);
}

export function renderRequirementsPage() {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>QMI 1.0 requirements test</title><style>body{font:16px/1.5 system-ui;margin:4vw;color:#172536}
    table{border-collapse:collapse}th,td{padding:.65rem .9rem;text-align:left;border-bottom:1px solid #ccd2d7}
    a{display:inline-block;background:#164d75;color:white;padding:.45rem .8rem;border-radius:.3rem}p{max-width:80ch}</style>
    <main><h1>QMI 1.0 requirements test</h1>
    <p>The mapping workbook covers all available card rows after scorecard exclusions, across all months.
    Each sheet shows the percentage of those rows and the percentage of the listed measure assigned to each group.
    For OTD, an empty or Unmapped group falls back to the source site. The blank facility row counts empty source sites. Columns G–M show the source rows behind the totals.
    Labor uses the facility label displayed on the card. Other cards use the facility grouping lookup.</p>
    <p>Percentages are blank when the total is zero. Net cost includes credits, so a group's share can be negative.</p>
    <a href="?report=card-mapping">Download card mapping workbook</a>
    <table><thead><tr><th>Card</th><th>Measure</th><th>Tab prefix</th></tr></thead><tbody>
    ${cards.map(card => `<tr><th scope="row">${card.title}</th><td>${card.measure}</td><td>${card.tab}</td></tr>`).join('')}
    </tbody></table><h2>Missing data report</h2>
    <p>CWI labor rows in Other, labor rows without a resolved roster facility, and cost and customer escape rows without a facility group.</p>
    <a href="?report=missing-data">Download missing data workbook</a></main></html>`;
}

function groupName(value) {
  const label = String(value ?? '').trim().replace(/\s+/g, ' ');
  return !label || /^(?:unknown(?: city)?|unmapped(?:\s*\(.*\))?|n\/a)$/i.test(label) ? 'Unmapped' : label;
}

function addGroup(groups, value, amount, normalize = groupName) {
  const label = normalize(value);
  const key = label.toLowerCase();
  const group = groups.get(key) ?? { label, count: 0, amount: 0 };
  group.count += 1;
  group.amount += amount;
  groups.set(key, group);
}

function percentage(value, total) {
  return total ? { t: 'n', v: value / total, z: '0.00%' } : null;
}

function appendMappingSheets(book, card, rows, combined = false) {
  const divisions = new Map();
  const units = new Map();
  const facilities = new Map();
  const siteDetail = [];
  let count = 0;
  let total = 0;
  for (const row of rows) {
    if (!isScorecardSourceRow(row, card.metric)) continue;
    const amount = card.amount(row);
    if (!Number.isFinite(amount)) throw new Error(`Invalid ${card.measure} value in card data.`);
    count++;
    total += amount;
    addGroup(divisions, normalizeDivisionValue(row.division), amount);
    if (!card.safetyCache) addGroup(units, normalizeDivisionValue(row.__business_unit_group), amount);
    if (card.id === 'otd') {
      const original = otdSiteLabel(row.sourceSite);
      const grouped = otdSiteLabel(row.site);
      const facility = original && grouped && grouped.toLowerCase() !== 'unmapped' ? grouped : original;
      addGroup(facilities, facility, amount, otdSiteLabel);
      siteDetail.push([row.year, row.project_id, row.measure_type, row.sourceSite, row.site, facility, amount]);
    } else if (card.id === 'labor') {
      addGroup(facilities, row.facility, amount, value => value || 'Unmapped');
    } else {
      addGroup(facilities, row.__facility_group, amount);
    }
  }

  const sheets = [['Divisions', 'Division', divisions]];
  if (!card.safetyCache) sheets.push(['Business Units', 'Business unit', units]);
  sheets.push(['Facilities', 'Facility', facilities]);
  const suffixes = { Divisions: 'Div', 'Business Units': 'BU', Facilities: 'Facility' };
  for (const [name, dimension, groups] of sheets) {
    const isOtdFacility = card.id === 'otd' && dimension === 'Facility';
    const missingKey = isOtdFacility ? '' : 'unmapped';
    const unmapped = groups.get(missingKey) ?? { label: isOtdFacility ? '' : 'Unmapped', count: 0, amount: 0 };
    groups.delete(missingKey);
    const sorted = [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    const data = [[dimension, 'Card rows', 'Share of card rows', card.measure, 'Share of measure']];
    for (const group of [...sorted, unmapped, { label: 'Total', count, amount: total }]) {
      data.push([group.label, group.count, percentage(group.count, count), group.amount, percentage(group.amount, total)]);
    }
    const sheet = XLSX.utils.aoa_to_sheet(data);
    sheet['!cols'] = [42, 15, 22, 24, 22].map(wch => ({ wch }));
    if (isOtdFacility) {
      XLSX.utils.sheet_add_aoa(sheet, [
        ['Year', 'Project ID', 'Timeline', 'Databricks Site', 'Dashboard site', 'Facility counted', 'Contract commitments'],
        ...siteDetail
      ], { origin: 'G1' });
      sheet['!cols'].push(...[3, 10, 20, 24, 34, 34, 34, 24].map(wch => ({ wch })));
    }
    sheet['!autofilter'] = { ref: `A1:E${data.length - 1}` };
    XLSX.utils.book_append_sheet(book, sheet, combined ? `${card.tab} ${suffixes[name]}` : name);
  }
}

export async function buildCardMappingWorkbook(readRows) {
  const book = XLSX.utils.book_new();
  const colors = [];
  for (const card of cards) {
    const start = book.SheetNames.length;
    appendMappingSheets(book, card, await readRows(card), true);
    for (let i = start; i < book.SheetNames.length; i++) colors.push(card.color);
  }

  // xlsx-js-style does not serialize worksheet tab colors. Set the OOXML
  // worksheet properties in the generated package before final compression.
  const archive = XLSX.CFB.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
  colors.forEach((color, index) => {
    const part = XLSX.CFB.find(archive, `/xl/worksheets/sheet${index + 1}.xml`);
    const xml = Buffer.from(part.content).toString('utf8');
    const tab = `<tabColor rgb="FF${color}"/>`;
    const colored = /<sheetPr\b/.test(xml)
      ? xml.replace(/<sheetPr\b([^>]*?)(\/?)>/, (_, attrs, closed) =>
        `<sheetPr${attrs}>${tab}${closed ? '</sheetPr>' : ''}`)
      : xml.replace(/<worksheet\b[^>]*>/, opening => `${opening}<sheetPr>${tab}</sheetPr>`);
    part.content = Buffer.from(colored);
    part.size = part.content.length;
  });
  return XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip', compression: true });
}

export function buildRequirementsWorkbook(card, rows) {
  const book = XLSX.utils.book_new();
  appendMappingSheets(book, card, rows);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}

function missingLabel(value) {
  return groupName(value) === 'Unmapped' || /^\(unknown\)$/i.test(String(value).trim());
}

function missingFacility(row, source, id) {
  if (id === 'labor') return missingLabel(source.facility) && missingLabel(row.__facility_group);
  return missingLabel(row.__facility_group);
}

function isCwiOtherBu(row) {
  const division = normalizeDivisionValue(row.__division_original || row.division);
  return /^(?:CWI|C2\s*(?:&|and)\s*Weapons Integration)$/i.test(division)
    && (!row.__business_unit_mapped || normalizeDivisionValue(row.business_unit).toLowerCase() === 'other');
}

export async function buildMissingDataWorkbook(readRows, sourceOf) {
  const book = XLSX.utils.book_new();
  for (const id of ['labor', 'cost', 'escapes']) {
    const card = findRequirementsCard(id);
    const rows = await readRows(card);
    const headers = rows.length ? Object.keys(sourceOf(rows[0])) : [];
    function addSheet(title, matches) {
      const columns = [...headers];
      const sheet = XLSX.utils.aoa_to_sheet([]);
      let count = 0;
      for (const row of rows) {
        if (!isScorecardSourceRow(row, card.metric) || !matches(row, sourceOf(row))) continue;
        if (++count >= 1048576) throw new Error(`Too many rows for Excel sheet ${title}.`);
        XLSX.utils.sheet_add_json(sheet, [sourceOf(row)], { header: columns, skipHeader: true, origin: { r: count, c: 0 } });
      }
      XLSX.utils.sheet_add_aoa(sheet, [columns], { origin: 'A1' });
      if (sheet['!ref']) sheet['!autofilter'] = { ref: sheet['!ref'] };
      XLSX.utils.book_append_sheet(book, sheet, title);
    }
    if (id === 'labor') {
      addSheet('CWI Labor - Other BU', isCwiOtherBu);
    }
    const title = { labor: 'Labor', cost: 'Costs', escapes: 'Escapes' }[id];
    addSheet(`${title} - Unmapped Facility`, (row, source) => missingFacility(row, source, id));
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}
