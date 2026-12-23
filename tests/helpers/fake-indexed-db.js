'use strict';

/**
 * A small IndexedDB that can lose its connection the way a phone does in the background:
 * the page still holds the database object, but every transaction on it throws InvalidStateError.
 */
function fakeIndexedDb() {
    const rows = new Map();
    const connections = [];
    const later = (fn) => setImmediate(fn);

    function connect() {
        const db = {
            dead: api.bornDead,
            objectStoreNames: { contains: () => true },
            close() { db.dead = true; },
            transaction() {
                if (db.dead) throw Object.assign(new Error('The database connection is closing.'), { name: 'InvalidStateError' });
                const tx = {};
                const request = (work) => {
                    const req = {};
                    later(() => {
                        req.result = work();
                        if (req.onsuccess) req.onsuccess({ target: req });
                        later(() => tx.oncomplete && tx.oncomplete());
                    });
                    return req;
                };
                tx.objectStore = () => ({
                    put: (row) => request(() => { rows.set(row.key, row); }),
                    get: (key) => request(() => rows.get(key)),
                    delete: (key) => request(() => { rows.delete(key); }),
                    getAll: () => request(() => [...rows.values()]),
                    clear: () => request(() => { rows.clear(); })
                });
                return tx;
            }
        };
        connections.push(db);
        return db;
    }

    const api = {
        bornDead: false,
        rows,
        connections,
        dropConnections() { connections.forEach((db) => { db.dead = true; }); },
        open() {
            const request = {};
            later(() => {
                request.result = connect();
                request.onsuccess({ target: request });
            });
            return request;
        }
    };
    return api;
}

module.exports = { fakeIndexedDb };
