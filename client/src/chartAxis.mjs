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
