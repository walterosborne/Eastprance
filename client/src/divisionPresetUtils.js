import {
  makeBusinessUnitChildToken, makeBusinessUnitDivisionToken, makeBusinessUnitOtherToken,
  parseBusinessUnitFilterToken
} from './hierarchyFilterUtils.js';

export function groupPresetDivisions(state, aliases) {
  const resolve = value => {
    if (typeof value !== 'string') return value;
    const key = value.trim().replace(/^DS\s+/i, '').trim().replace(/\s+/g, ' ').toLowerCase();
    return Object.hasOwn(aliases, key) ? aliases[key] : value;
  };
  const mapValues = (value, fn) => Array.isArray(value) ? [...new Set(value.map(fn))] : fn(value);
  const result = { ...state };
  if (state.globalFilters) {
    const filters = { ...state.globalFilters };
    filters.division = mapValues(filters.division, resolve);
    filters.businessUnit = mapValues(filters.businessUnit, token => {
      const parsed = parseBusinessUnitFilterToken(token);
      const division = resolve(parsed.division);
      if (division === parsed.division) return token;
      if (parsed.type === 'other') return makeBusinessUnitOtherToken(division);
      if (parsed.type === 'division') return makeBusinessUnitDivisionToken(division);
      return makeBusinessUnitChildToken(division, parsed.businessUnit);
    });
    result.globalFilters = filters;
  }
  for (const [key, card] of Object.entries(state)) {
    if (card?.filterField === 'division') {
      result[key] = { ...card, filterValue: mapValues(card.filterValue, resolve) };
    }
  }
  return result;
}
