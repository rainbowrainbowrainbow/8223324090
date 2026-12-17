'use strict';

// Built-in chat media catalog (stickers and GIFs shipped with the CRM).
// Messages carry a stable catalog ID; the server checks it here, decides what the
// message looks like and never trusts a client-supplied path or URL. The assets
// live under assets/chat-media/ and are served as ordinary static files.

const fs = require('node:fs');
const path = require('node:path');

const MEDIA_ROOT = path.join(__dirname, '..', 'assets', 'chat-media');
const KIND_BY_PREFIX = Object.freeze({ 'eg-s-': 'sticker', 'eg-g-': 'gif' });
const ID_PATTERN = /^eg-[sg]-[a-z0-9-]{1,40}$/;

let cache = null;

function loadCatalog() {
    if (cache) return cache;
    const raw = JSON.parse(fs.readFileSync(path.join(MEDIA_ROOT, 'catalog.json'), 'utf8'));
    const byId = new Map();
    for (const [list, kind] of [[raw.stickers, 'sticker'], [raw.gifs, 'gif']]) {
        for (const item of list || []) {
            if (!ID_PATTERN.test(item.id) || KIND_BY_PREFIX[item.id.slice(0, 5)] !== kind) {
                throw new Error(`Invalid chat media catalog id: ${item.id}`);
            }
            byId.set(item.id, Object.freeze({ ...item, kind }));
        }
    }
    cache = Object.freeze({ raw, byId });
    return cache;
}

function getCatalogItem(id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null;
    return loadCatalog().byId.get(id) || null;
}

// Text stand-in stored as the message content, so conversation lists, push
// notifications, replies and older clients show something readable.
function catalogPlaceholderText(item) {
    return `${item.kind === 'gif' ? 'GIF' : 'Стікер'} «${item.title}»`;
}

// Resolves a client request to a stored message shape.
// Returns { ok: true, item, content, catalogMedia } or { ok: false, error }.
function resolveCatalogMessage(requestedType, catalogMediaId) {
    const item = getCatalogItem(catalogMediaId);
    if (!item) return { ok: false, error: 'Unknown chat media id' };
    if (requestedType !== item.kind) return { ok: false, error: 'Chat media id does not match the message type' };
    return {
        ok: true,
        item,
        contentType: item.kind,
        content: catalogPlaceholderText(item),
        catalogMedia: { id: item.id, kind: item.kind }
    };
}

function listCatalogAssets() {
    const { raw } = loadCatalog();
    return [...(raw.stickers || []), ...(raw.gifs || [])].flatMap((item) => [item.file, item.preview]);
}

module.exports = { MEDIA_ROOT, getCatalogItem, catalogPlaceholderText, resolveCatalogMessage, listCatalogAssets };
