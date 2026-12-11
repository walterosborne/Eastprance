import { getFacilityGroupings, applyFacilityGroupingsToPayload } from './facilityGroupingsRepository.js';
import { getBuGroupings, applyBuGroupingsToPayload } from './buGroupingsRepository.js';
import { getDivisionGroupingRules, applyDivisionGroupingsToPayload } from './divisionGroupingsRepository.js';
import { readLaborUtilizationNewData } from './laborUtilizationNewRepository.js';

let cached;
let pending;

function sortedLookup(lookup) {
  return [...lookup].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
}

async function prepareResponse() {
  const [snapshot, facilities, units, divisions] = await Promise.all([
    readLaborUtilizationNewData(), getFacilityGroupings(), getBuGroupings(), getDivisionGroupingRules()
  ]);
  const signature = JSON.stringify([
    sortedLookup(facilities.lookup), [...facilities.excluded].sort(),
    sortedLookup(units.lookup), [...units.excludedGroups].sort(), [...units.excludedOriginals].sort(),
    sortedLookup(divisions.lookup), [...divisions.excluded].sort()
  ]);
  // The snapshot loader returns the same object while the Delta version is unchanged.
  if (cached?.snapshot === snapshot && cached.signature === signature) return cached.body;
  const facilityRows = await applyFacilityGroupingsToPayload(snapshot, 'labor-new', facilities);
  const buRows = await applyBuGroupingsToPayload(facilityRows, 'labor-new', units);
  const grouped = await applyDivisionGroupingsToPayload(buRows, divisions, 'labor-new');
  const body = Buffer.from(JSON.stringify(grouped));
  cached = { snapshot, signature, body };
  return body;
}

function refresh() {
  if (!pending) pending = prepareResponse().finally(() => { pending = undefined; });
  return pending;
}

export function readLaborDashboardResponse() {
  return cached?.body ?? refresh();
}

export function startLaborDashboardCache() {
  const check = () => refresh().catch(error => console.error('[labor-dashboard] Refresh failed:', error.message));
  void check();
  const timer = setInterval(check, 5 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
