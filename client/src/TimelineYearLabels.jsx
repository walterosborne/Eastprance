import { useDrawingArea, useXScale } from '@mui/x-charts/hooks';
import { getTimelineYearGroups } from './chartAxis.mjs';

// Use the chart's actual point/band coordinates, so the year row stays aligned
// when axis widths, visible date ranges or chart widths change.
export function TimelineYearLabels({ labels }) {
  const scale = useXScale();
  const { top, height } = useDrawingArea();
  const groups = getTimelineYearGroups(labels);
  if (typeof scale !== 'function' || !groups.length) return null;
  const bandOffset = typeof scale.bandwidth === 'function' ? scale.bandwidth() / 2 : 0;
  return (
    <g aria-hidden="true" pointerEvents="none">
      {groups.map(({ year, first, last }) => {
        const start = scale(first);
        const end = scale(last);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
        return (
          <text
            key={year + first}
            x={(start + end) / 2 + bandOffset}
            y={top + height + 29}
            textAnchor="middle"
            fontSize={10}
            fontWeight={600}
            fill="var(--chart-text)"
          >
            {year}
          </text>
        );
      })}
    </g>
  );
}
