'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const storage = new AsyncLocalStorage();
const configured = Boolean(process.env.TRUSTED_LEAD_QA_DATABASE_URL);

// The scoped database is supplied by the server only after checking the registry.
// The dedicated pool never borrows connections from the application database.
function inLeadQa() {
    return Boolean(storage.getStore());
}

function scopedPool(primary) {
    return new Proxy(primary, {
        get(target, name, receiver) {
            if (name === 'connect' || name === 'query') {
                return (...args) => (storage.getStore() || target)[name](...args);
            }
            return Reflect.get(target, name, receiver);
        }
    });
}

module.exports = { configured, inLeadQa, scopedPool, runWithLeadQa: (db, fn) => storage.run(db, fn) };
