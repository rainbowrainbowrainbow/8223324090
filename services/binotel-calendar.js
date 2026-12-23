'use strict';

// Kyiv calendar helpers shared by the telephony journal and the Binotel client.
const KYIV_TIME_ZONE = 'Europe/Kyiv';

function kyivOffsetMilliseconds(instant) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: KYIV_TIME_ZONE,
    timeZoneName: 'longOffset',
  }).formatToParts(new Date(instant));
  const offset = parts.find(part => part.type === 'timeZoneName')?.value || '';
  const match = offset.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (!match) throw new Error('Europe/Kyiv offset is unavailable');
  const sign = match[1] === '+' ? 1 : -1;
  return sign * ((Number(match[2]) * 60 + Number(match[3])) * 60 * 1000);
}

function kyivMidnightUtc(parts) {
  const localUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
  let instant = localUtc;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const next = localUtc - kyivOffsetMilliseconds(instant);
    if (next === instant) return new Date(next).toISOString();
    instant = next;
  }
  return new Date(instant).toISOString();
}

function nextCalendarDay(parts) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

// Splits [startAt, endAt) into Kyiv calendar days. A day may last 23 or 25 hours.
function kyivDays(startAt, endAt) {
  const end = new Date(endAt).getTime();
  const days = [];
  let cursor = new Date(startAt).getTime();
  while (cursor < end) {
    const local = new Date(cursor + kyivOffsetMilliseconds(cursor));
    const next = new Date(kyivMidnightUtc(nextCalendarDay({
      year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate(),
    }))).getTime();
    days.push({ start: Math.floor(cursor / 1000), end: Math.floor(Math.min(next, end) / 1000) });
    cursor = next;
  }
  return days;
}

module.exports = { kyivDays, kyivMidnightUtc, nextCalendarDay };
