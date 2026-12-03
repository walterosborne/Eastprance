import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { groupPresetDivisions } from '../../client/src/divisionPresetUtils.js';
import { buildBuDivisionEntries } from '../../client/src/buGroupingUtils.js';
import { makeBusinessUnitChildToken, makeBusinessUnitOtherToken, makeBusinessUnitDivisionToken } from '../../client/src/hierarchyFilterUtils.js';

let loads = 0;
await mock.module('../databricksQuery.js', { namedExports: { executeDatabricksQuery: async () => {
  loads++;
  return [
    { original: 'HQ', division: 'Sector HQ', canonical: 0 },
    { original: 'Sector HQ', division: 'Sector HQ', canonical: 1 },
    { original: 'Sector HQ', division: 'Wrong', canonical: 0 },
    { original: 'Legacy WS', division: 'Weapon Systems', canonical: 0, excluded: true },
    { original: 'WS', division: 'Weapon Systems', canonical: 0 },
    { original: 'Weapon Systems', division: 'Weapon Systems', canonical: 1 }
  ];
} } });
const { applyDivisionGroupingsToPayload, getDivisionGroupings } = await import('../divisionGroupingsRepository.js');

test('merged HQ rows retain originals and share a BU heading', async () => {
  const rows = [{ division: 'DS hq', business_unit: 'Operations' }, { division: 'Sector HQ' }, { division: 'Other Division' }];
  const [payload, lookup] = await Promise.all([applyDivisionGroupingsToPayload({ rows }), getDivisionGroupings()]);
  assert.equal(loads, 1);
  assert.deepEqual(payload.rows.map(r => r.division), ['Sector HQ', 'Sector HQ', 'Other Division']);
  assert.equal(rows[0].division, 'DS hq');
  assert.equal(payload.rows[0].__division_original, 'DS hq');
  const [hq, sector] = payload.rows;
  const [heading] = buildBuDivisionEntries([{ division: hq.division, mappedBusinessUnits: [hq.business_unit],
    unmappedBusinessUnits: sector.business_unit ? [] : [''] }]);
  assert.equal(heading.parent, 'Sector HQ');
  assert.deepEqual(heading.children, ['Operations', 'Other']);
  const tokens = division => [makeBusinessUnitDivisionToken(division), makeBusinessUnitOtherToken(division),
    makeBusinessUnitChildToken(division, 'Operations')];
  const saved = {globalFilters: {division: ['DS HQ', 'Sector HQ'], businessUnit: tokens('HQ')},
    laborNew: {filterField: 'division', filterValue: 'HQ'}};
  const restored = groupPresetDivisions(saved, Object.fromEntries(lookup));
  assert.deepEqual(restored.globalFilters, {division: ['Sector HQ'], businessUnit: tokens('Sector HQ')});
  assert.equal(restored.laborNew.filterValue, 'Sector HQ');
});

test('excluded divisions drop canonical and alias rows, including safety rows without BU', async () => {
  const rows = ['DS WS', 'Legacy WS', 'Weapon Systems', 'HQ', ''].map(division => ({ division }));
  const result = await applyDivisionGroupingsToPayload({ rows });
  assert.deepEqual(result.rows.map(row => row.division), ['Sector HQ', '']);
  assert.equal(result.rowCount, 2);
  assert.equal(rows.length, 5);
});
