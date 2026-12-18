'use strict';

// Client-sent messages may be plain text, a GIPHY GIF link or a sticker.
// GIFs are limited to GIPHY media hosts so a message cannot embed arbitrary
// third-party images; stickers are a short emoji or, unless the caller turns it off
// (options.allowExternalSticker === false), an https sticker image.
// Built-in catalog stickers and GIFs do not come through here: they are resolved by
// ID in services/chatMediaCatalog.js.
// Returns the content type to store, or null when the content does not fit it.
function resolveClientMessageContentType(requested, content, options) {
    if (requested === 'gif') {
        return content.length <= 1000 && /^https:\/\/media\d*\.giphy\.com\/[^\s"'<>]+$/i.test(content) ? 'gif' : null;
    }
    if (requested === 'sticker') {
        const allowExternal = !options || options.allowExternalSticker !== false;
        if (allowExternal && /^https:\/\/[^\s"'<>]+$/i.test(content) && content.length <= 1000) return 'sticker';
        return content.length <= 16 && !/[\s<>]/.test(content) && !/^https?:/i.test(content) ? 'sticker' : null;
    }
    return 'text';
}

module.exports = { resolveClientMessageContentType };
