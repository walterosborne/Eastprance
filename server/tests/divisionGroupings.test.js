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

test('only HQ labor for WS Division Staff moves to Weapon Systems, before division exclusions', async () => {
  const rules = { lookup: new Map([['hq', 'Sector HQ']]), excluded: new Set() };
  const rows = [
    { division: 'HQ', __business_unit_original: 'WS Division Staff', business_unit: 'Sector HQ', entered_hours: 80 },
    { division: 'HQ', business_unit: 'Operations', entered_hours: 12 },
    { division: 'Other', business_unit: 'WS Division Staff', entered_hours: 4 }
  ];
  const move = () => applyDivisionGroupingsToPayload({ rows }, rules, 'labor-new');
  const result = await move();
  assert.deepEqual(result.rows.map(r => [r.division, r.business_unit, r.entered_hours]), [
    ['Weapon Systems', 'WS Division Staff', 80], ['Sector HQ', 'Operations', 12], ['Other', 'WS Division Staff', 4]
  ]);
  assert.equal(result.rows[0].__division_original, 'HQ');
  assert.equal((await applyDivisionGroupingsToPayload({ rows }, rules, 'otd')).rows[0].division, 'Sector HQ');
  rules.excluded.add('weapon systems');
  assert.deepEqual((await move()).rows.map(r => r.entered_hours), [12, 4]);
});
