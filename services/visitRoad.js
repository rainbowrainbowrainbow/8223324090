'use strict';

/** The road between events of one host on one day. Pure rules, no database: docs/specs/agency-mode.md */

const toMinutes = time => { const [hours, minutes] = String(time).split(':').map(Number); return hours * 60 + minutes; };
const sameText = value => String(value || '').trim().toLowerCase().replace(/[\s.,]+/g, ' ').trim();

/** One stop is everything the host does at one address in a row, whatever event it belongs to. */
function dayStops(entries) {
    const stops = [];
    const ordered = [...entries].sort((a, b) => toMinutes(a.time) - toMinutes(b.time));
    for (const entry of ordered) {
        const start = toMinutes(entry.time);
        const end = start + (Number(entry.duration) || 0);
        const place = sameText(entry.visit?.address) || null;
        const last = stops.at(-1);
        if (last && place && last.place === place) {
            last.end = Math.max(last.end, end);
            last.entries.push(entry);
            last.leaving = entry.visit;
        } else {
            stops.push({ place, start, end, visit: entry.visit, leaving: entry.visit, entries: [entry] });
        }
    }
    let previous = null;
    for (const stop of stops) {
        // An address that is not known yet has no road to count and does not hide the road from the last known one.
        if (!stop.place) continue;
        stop.setup = stop.visit.setupMinutes;
        stop.pack = stop.leaving.packMinutes;
        stop.road = previous ? Math.max(previous.leaving.roadMinutes, stop.visit.roadMinutes) : stop.visit.roadMinutes;
        stop.arriveAt = stop.start - stop.setup;
        stop.leaveAt = stop.arriveAt - stop.road;
        stop.readyAt = stop.end + stop.pack;
        stop.from = previous;
        stop.missing = previous && previous.place !== stop.place ? Math.max(0, previous.readyAt - stop.leaveAt) : 0;
        previous = stop;
    }
    return stops;
}

/** Pairs of stops with known addresses between which the host does not make it. */
function roadClashes(entries) {
    return dayStops(entries).flatMap(stop => (stop.missing ? [{ from: stop.from, to: stop, missing: stop.missing }] : []));
}

module.exports = { dayStops, roadClashes, sameText, toMinutes };
