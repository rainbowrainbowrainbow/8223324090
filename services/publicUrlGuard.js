'use strict';

// The server opens links that people post in the chat, so it may only reach public web addresses:
// never this machine, the private network or the hosting provider's metadata service.

const dns = require('node:dns');
const net = require('node:net');

const blockedV4 = new net.BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) blockedV4.addSubnet(address, prefix, 'ipv4');

// Only global unicast IPv6 is public. The exceptions carry an IPv4 address inside or are reserved.
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new net.BlockList();
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
    blockedV6.addSubnet(address, prefix, 'ipv6');
}

function isPublicAddress(address) {
    const family = net.isIP(address);
    if (family === 4) return !blockedV4.check(address, 'ipv4');
    if (family === 6) return publicV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
    return false;
}

/** Parses an http(s) address on a standard port without credentials; a literal IP must be public. */
function parsePublicUrl(value, base) {
    let url;
    try { url = new URL(value, base); } catch { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.port || url.username || url.password) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicAddress(host)) return null;
    return url;
}

/**
 * A `lookup` for http(s).request. The check runs on the very addresses the socket connects to,
 * so a name cannot resolve to a public address for the check and to a private one for the request.
 */
function createPublicLookup(resolve = dns.lookup) {
    return function publicLookup(hostname, options, callback) {
        resolve(hostname, { ...options, all: true }, (err, addresses) => {
            if (err) return callback(err);
            if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) {
                return callback(Object.assign(new Error('Address is not public'), { code: 'ADDRESS_NOT_PUBLIC' }));
            }
            if (options?.all) return callback(null, addresses);
            return callback(null, addresses[0].address, addresses[0].family);
        });
    };
}

module.exports = { createPublicLookup, isPublicAddress, parsePublicUrl };
