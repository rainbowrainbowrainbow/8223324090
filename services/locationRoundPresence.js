'use strict';

const net = require('node:net');
const { checklistError } = require('./taskChecklists');

const EARTH_RADIUS_M = 6371000;
const POOR_ACCURACY_M = 500;

function distanceMeters(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2
        + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function expandIpv6(ip) {
    const [head, tail] = ip.split('%')[0].toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const middle = tail === undefined ? [] : Array(Math.max(0, 8 - left.length - right.length)).fill('0');
    return [...left, ...middle, ...right].map(part => (parseInt(part, 16) || 0).toString(16));
}

// IPv4 is compared whole; an IPv6 network keeps its /64 prefix while each phone gets its own address.
function networkOf(rawIp) {
    const ip = String(rawIp || '').trim().replace(/^::ffff:(?=\d+\.)/i, '');
    if (net.isIPv4(ip)) return ip;
    if (net.isIPv6(ip)) return `${expandIpv6(ip).slice(0, 4).join(':')}::/64`;
    return null;
}

function isPublicNetwork(network) {
    if (!network) return false;
    if (network.includes('/')) return /^[23]/.test(network) && network.split(':')[0].length === 4;
    const [a, b] = network.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 192 && b === 168) || (a === 169 && b === 254)
        || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127));
}

function readPoint(raw) {
    const point = { lat: Number(raw?.lat), lng: Number(raw?.lng), accuracy: Number(raw?.accuracy) };
    const valid = typeof raw?.lat === 'number' && typeof raw?.lng === 'number' && typeof raw?.accuracy === 'number'
        && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180
        && Number.isFinite(point.accuracy) && point.accuracy >= 0;
    return valid ? point : null;
}

// A switch without its point or saved network cannot check anything yet, so it counts as off.
function activeChecks(settings) {
    return {
        geo: settings.geo_enabled === true && settings.lat !== null && settings.lng !== null,
        wifi: settings.wifi_enabled === true && Boolean(settings.wifi_network)
    };
}

function geoStateFor(settings, geo) {
    if (!geo) {
        throw checklistError('Під час скану перевіряється, що ти в парку. Місце скану може зберігатися до тижня.',
            409, 'ROUND_GEO_REQUIRED');
    }
    if (geo.status === 'denied') {
        throw checklistError('Дозволь доступ до геолокації: без нього обхід не працює.', 403, 'ROUND_GEO_DENIED');
    }
    const point = geo.status === 'ok' ? readPoint(geo) : null;
    if (!point || point.accuracy > Math.max(POOR_ACCURACY_M, settings.radius_m * 3)) return { state: 'unknown' };
    const away = distanceMeters(point, { lat: Number(settings.lat), lng: Number(settings.lng) });
    return { state: away - point.accuracy <= settings.radius_m ? 'in' : 'out', point };
}

// Returns only what the scan log stores. The mark is for the director and never goes back to the round screen.
function evaluatePresence(settings, { geo, ip, acceptUnknown = false } = {}) {
    const active = activeChecks(settings);
    const located = active.geo ? geoStateFor(settings, geo) : { state: 'off' };
    const wifiState = !active.wifi ? 'off' : networkOf(ip) === settings.wifi_network ? 'ok' : 'no';
    const unknown = located.state === 'unknown' && wifiState !== 'ok';
    if (unknown && !acceptUnknown) {
        throw checklistError('Телефон не зміг визначити місце. Спробуй ще раз або закрий пункт вручну.',
            409, 'ROUND_GEO_UNDETERMINED');
    }
    const passed = Number(located.state === 'in') + Number(wifiState === 'ok');
    const enabled = Number(active.geo) + Number(active.wifi);
    const mark = !enabled ? null : !passed ? 'red' : passed === enabled ? 'green' : 'yellow';
    const outside = mark === 'red' && located.state === 'out';
    return {
        geoState: located.state,
        wifiState,
        mark,
        unknown,
        point: outside ? located.point : null
    };
}

function presenceReason({ geo_state: geo, wifi_state: wifi }) {
    if (geo === 'off' && wifi === 'off') return 'Перевірку місця було вимкнено';
    const parts = [];
    if (geo !== 'off') parts.push({ in: 'геолокація: у парку', out: 'геолокація: поза парком', unknown: 'місце не визначилося' }[geo]);
    if (wifi !== 'off') parts.push(wifi === 'ok' ? 'Wi-Fi парку: так' : 'Wi-Fi парку: ні');
    const text = parts.join(', ');
    return text[0].toUpperCase() + text.slice(1);
}

// Several locations scanned within the threshold by one person; computed on read so a changed threshold applies at once.
function fastScanners(scans, settings) {
    if (!settings.fast_enabled) return [];
    const byUser = new Map();
    for (const scan of scans) {
        if (scan.method !== 'scan' || !scan.user_id || !scan.closed_items) continue;
        const entry = byUser.get(scan.user_id) || { userId: scan.user_id, name: scan.user_name, locations: new Set(), times: [] };
        entry.locations.add(scan.location_id);
        entry.times.push(new Date(scan.created_at).getTime());
        byUser.set(scan.user_id, entry);
    }
    return [...byUser.values()].map(entry => ({
        userId: entry.userId,
        name: entry.name,
        locations: entry.locations.size,
        seconds: Math.round((Math.max(...entry.times) - Math.min(...entry.times)) / 1000)
    })).filter(entry => entry.locations >= 3 && entry.seconds <= settings.fast_seconds);
}

module.exports = {
    activeChecks, distanceMeters, evaluatePresence, fastScanners, isPublicNetwork, networkOf, presenceReason, readPoint
};
