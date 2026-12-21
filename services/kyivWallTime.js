'use strict';

const KYIV_TIME_ZONE = 'Europe/Kyiv';

const kyivFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: KYIV_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
});

function kyivParts(date) {
    return kyivFormatter.formatToParts(date).reduce((acc, part) => {
        if (part.type !== 'literal') acc[part.type] = Number(part.value);
        return acc;
    }, {});
}

function kyivOffsetMsAt(utcDate) {
    const parts = kyivParts(utcDate);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second || 0);
    return asUtc - utcDate.getTime();
}

// Preserve the existing two-pass rule: spring gaps move forward and
// the repeated autumn hour resolves to the later instant.
function kyivWallTimeToUtc(dateText, minutesOfDay) {
    const [year, month, day] = String(dateText || '').split('-').map(Number);
    if (!year || !month || !day) return null;
    const hours = Math.floor(minutesOfDay / 60);
    const minutes = minutesOfDay % 60;
    const wallAsUtc = Date.UTC(year, month - 1, day, hours, minutes, 0);
    const firstGuess = new Date(wallAsUtc);
    const offset = kyivOffsetMsAt(firstGuess);
    let utc = new Date(wallAsUtc - offset);
    const refinedOffset = kyivOffsetMsAt(utc);
    if (refinedOffset !== offset) utc = new Date(wallAsUtc - refinedOffset);
    return utc;
}

module.exports = { KYIV_TIME_ZONE, kyivWallTimeToUtc };
