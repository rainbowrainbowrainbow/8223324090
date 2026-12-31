'use strict';

const crypto = require('crypto');

/** The same content always gives the same text, whatever the order of the keys and however it was stored. */
function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(item => canonical(item === undefined ? null : item)).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

/** Dates, undefined and other things JSON cannot hold are settled first, so the hash is the same after the database. */
const plain = value => JSON.parse(JSON.stringify(value ?? null));
const hashOf = value => crypto.createHash('sha256').update(canonical(plain(value))).digest('hex');

module.exports = { canonical, hashOf, plain };
