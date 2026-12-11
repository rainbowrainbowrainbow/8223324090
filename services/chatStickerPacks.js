'use strict';

/**
 * Shape sticker pack rows for GET /api/chat/stickers.
 *
 * Only packs that actually contain stickers are returned. Empty seeded packs
 * stay in the database untouched; they are simply not offered to the client.
 * When no pack has stickers the list is empty and the chat page falls back to
 * its built-in pack.
 */
function buildStickerPackList(packRows, stickerRows) {
    const stickersByPack = new Map();
    for (const s of stickerRows || []) {
        if (!stickersByPack.has(s.pack_id)) stickersByPack.set(s.pack_id, []);
        stickersByPack.get(s.pack_id).push({ id: s.id, emoji: s.emoji, url: s.url, altText: s.alt_text });
    }
    return (packRows || [])
        .map(p => ({
            id: p.id,
            name: p.name,
            description: p.description,
            coverUrl: p.cover_url,
            isDefault: p.is_default,
            stickers: stickersByPack.get(p.id) || []
        }))
        .filter(p => p.stickers.length > 0);
}

module.exports = { buildStickerPackList };
