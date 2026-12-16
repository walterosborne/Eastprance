// Keep full labels in tooltips; only axis ticks are shortened.
export const VERTICAL_X_AXIS_HEIGHT = 86;
const MAX_TICK_CHARACTERS = 13;

export function truncateAxisTick(value, context) {
  const label = String(value);
  if (context?.location !== 'tick') return label;
  const characters = Array.from(label);
  return characters.length > MAX_TICK_CHARACTERS
    ? characters.slice(0, MAX_TICK_CHARACTERS - 1).join('') + '…'
    : label;
}

export const verticalXAxis = {
  height: VERTICAL_X_AXIS_HEIGHT,
  tickLabelInterval: () => true,
  tickLabelStyle: { angle: -90, textAnchor: 'end', dominantBaseline: 'central', fontSize: 10 },
  valueFormatter: truncateAxisTick
};

export const TIMELINE_X_AXIS_HEIGHT = 36;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function parseTimelineLabel(value) {
  const label = String(value);
  const month = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})$/.exec(label);
  if (month) return { tick: String(MONTH_NAMES.indexOf(month[1]) + 1), year: month[2] };
  const quarter = /^(Q[1-4]) (\d{4})$/.exec(label);
  if (quarter) return { tick: quarter[1], year: quarter[2] };
  const yearFirstQuarter = /^(\d{4}) (Q[1-4])$/.exec(label);
  if (yearFirstQuarter) return { tick: yearFirstQuarter[2], year: yearFirstQuarter[1] };
  return null;
}

export function getTimelineYearGroups(labels) {
  if (!labels.length || !labels.every(label => parseTimelineLabel(label))) return [];
  const groups = [];
  for (const label of labels) {
    const { year } = parseTimelineLabel(label);
    const group = groups.at(-1);
    if (group?.year === year) group.last = label;
    else groups.push({ year, first: label, last: label });
  }
  return groups;
}

export function timelineXAxis(labels) {
  const isGrouped = getTimelineYearGroups(labels).length > 0;
  return {
    height: TIMELINE_X_AXIS_HEIGHT,
    tickSize: 4,
    tickLabelInterval: () => true,
    tickLabelStyle: { fontSize: isGrouped ? 9 : 10, textAnchor: 'middle' },
    valueFormatter: (value, context) =>
      context?.location === 'tick' && isGrouped
        ? parseTimelineLabel(value)?.tick ?? String(value)
        : String(value)
  };
}
