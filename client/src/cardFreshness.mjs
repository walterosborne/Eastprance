const eastern = 'America/New_York';
const calendarDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric'
});
const easternDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: eastern, year: 'numeric', month: '2-digit', day: '2-digit'
});
const refreshTime = new Intl.DateTimeFormat('en-US', {
  timeZone: eastern, month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
});

function sourceDay(value) {
  if (!value) return null;
  // A SQL DATE is already a business date. Delta history returns a timestamp.
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? easternDay.format(date) : null;
}

function projectedDate(kind, year, monthIndex) {
  const firstWeekday = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  const day = kind === 'labor' ? 5 : 15 + (8 - firstWeekday) % 7;
  return new Date(Date.UTC(year, monthIndex, day));
}

export function cardFreshness(kind, state, now = new Date()) {
  if (kind === 'live') {
    const date = new Date(state.refreshedAt || NaN);
    return Number.isFinite(date.getTime())
      ? `Live data · Last refreshed ${refreshTime.format(date)}.`
      : 'Live data · Last refresh time unavailable.';
  }

  const updated = sourceDay(state.sourceUpdatedAt);
  const last = updated
    ? `Last updated ${calendarDate.format(new Date(updated + 'T00:00:00Z'))}`
    : 'Last update date unavailable';
  let next = 'the day after fiscal month-end';
  const today = easternDay.format(now);
  if (kind === 'cost') {
    // Optional year-specific fiscal dates until the calendar table is available.
    const candidates = (state.fiscalMonthEnds || []).flatMap(value => {
      if (!/^\d{4}-\d\d-\d\d$/.test(value)) return [];
      const end = new Date(value + 'T00:00:00Z');
      if (!Number.isFinite(end.getTime()) || end.toISOString().slice(0, 10) !== value) return [];
      end.setUTCDate(end.getUTCDate() + 1);
      const date = end.toISOString().slice(0, 10);
      return date >= today && date !== updated ? [date] : [];
    });
    const first = candidates.sort()[0];
    if (first) next = calendarDate.format(new Date(first + 'T00:00:00Z'));
  } else {
    const [year, month, day] = today.split('-').map(Number);
    const deadline = projectedDate(kind, year, month - 1).getUTCDate();
    const alreadyUpdated = kind === 'labor'
      ? updated?.slice(0, 7) === today.slice(0, 7)
      : updated === today && day === deadline;
    const nextMonth = day > deadline || alreadyUpdated ? month : month - 1;
    const end = projectedDate(kind, year, nextMonth);
    next = kind === 'labor'
      ? `${end.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} 1–5, ${end.getUTCFullYear()}`
      : calendarDate.format(end);
  }
  return `${last} · Next update expected ${next}.`;
}
