'use strict';

/**
 * The one way to repeat stored messages in another chat, one or many at once. Everything is read from the database:
 * the text, the file, the author's name. A source this person cannot see is reported as missing and never described.
 */
const chat = require('./chatService');
const albums = require('./chatAlbums');
const { prepareChatUploadBlob, readChatUploadBlobByPath } = require('./chatUploadStorage');
const { resolveClientMessageContentType } = require('./chatMessageContentType');
const { describeForwardedSource, loadForwardedSource } = require('./chatMessageMetadata');

const FORWARD_MAX = 30;

function forwardError(message, code, statusCode) {
    return Object.assign(new Error(message), { code, statusCode });
}

// The blob keeps an ASCII-only name («звіт.txt» becomes «.txt»), so a forwarded copy takes the
// name people see. It never changes the stored type: another extension falls back to the blob name.
function forwardedFileName(shownName, blobName, storageKey) {
    const extension = (value) => (/\.([a-z0-9]{1,10})$/i.exec(String(value || '')) || [])[1]?.toLowerCase() || '';
    const stored = String(blobName || '');
    const ext = extension(stored) || extension(storageKey);
    const shown = String(typeof shownName === 'string' ? shownName : '')
        .split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (shown && shown.length <= 255 && extension(shown) === ext) return shown;
    return stored.replace(/^[-.]*\.(?=[a-z0-9]+$)/i, 'file.');
}

async function copyFile(db, { source, sourceFile, targetChannelId, userId, clientMessageId }) {
    // The blob must belong to the very message being forwarded; metadata alone proves nothing.
    const blob = await readChatUploadBlobByPath(db, sourceFile.storageKey || sourceFile.storagePath || sourceFile.url || '');
    if (!blob || Number(blob.message_id) !== Number(source.id) || Number(blob.channel_id) !== Number(source.channel_id)) {
        throw forwardError('Цей файл більше не можна переслати', 'file_not_forwardable', 409);
    }
    const upload = {
        buffer: blob.data,
        originalname: forwardedFileName(sourceFile.name, blob.original_name, blob.storage_key || sourceFile.storageKey),
        mimetype: blob.content_type,
        size: Number(blob.file_size) || (blob.data ? blob.data.length : 0)
    };
    const stored = prepareChatUploadBlob(upload, { channelId: targetChannelId });
    const duration = parseInt(sourceFile.duration, 10) || 0;
    const metadata = {
        file: {
            url: stored.publicUrl,
            name: upload.originalname,
            size: upload.size,
            mimeType: stored.contentType || upload.mimetype,
            type: stored.kind,
            duration,
            storageProvider: stored.provider,
            storageBucket: stored.bucket,
            storageKey: stored.key,
            storagePath: stored.path,
            storageUrl: stored.publicUrl
        },
        duration,
        forwarded: await describeForwardedSource(db, source)
    };
    const caption = typeof source.content === 'string' ? source.content : '';
    const content = caption || (stored.kind === 'image' ? '📷 Фото' : stored.kind === 'video' ? '🎬 Відео' : '📎 ' + upload.originalname);
    return chat.sendFileMessageWithUpload(targetChannelId, userId, content, stored.kind, metadata, { file: upload, storage: stored, clientMessageId });
}

/** Stores one copy. Answers { message, duplicate, via, mentionedUserIds }; the caller tells the others. */
async function copyMessage(db, { source, targetChannelId, userId, clientMessageId }) {
    const sourceFile = source.metadata?.file;
    if (albums.albumPhotos(source.metadata).length) {
        const copied = await chat.sendFileMessageWithUpload(targetChannelId, userId, source.content, 'image',
            { forwarded: await describeForwardedSource(db, source) },
            { clientMessageId, attach: albums.copyAlbum({ source, targetChannelId, userId }) });
        return { ...copied, via: 'forward', mentionedUserIds: [] };
    }
    if (sourceFile && typeof sourceFile === 'object') {
        return { ...await copyFile(db, { source, sourceFile, targetChannelId, userId, clientMessageId }), via: 'forward', mentionedUserIds: [] };
    }
    const text = String(source.content || '').trim();
    if (!text) throw forwardError('Це повідомлення не можна переслати', 'not_forwardable', 409);
    const catalogMedia = source.metadata?.catalogMedia;
    const sent = await chat.sendMessage(targetChannelId, userId, {
        content: text,
        clientMessageId,
        metadata: { ...(catalogMedia ? { catalogMedia } : {}), forwarded: await describeForwardedSource(db, source) },
        contentType: catalogMedia ? source.content_type : resolveClientMessageContentType(source.content_type, text) || 'text'
    });
    return { ...sent, via: 'message' };
}

/**
 * Repeats messages in the order they stand in their chat. Each copy has its own key made of the key of the whole press,
 * so a second press after a lost answer adds only what is missing. One bad message does not stop the rest;
 * a full minute limit does, and everything after it is reported as waiting.
 *
 * @param {() => string|null} takeSlot counts one new message against the sender's limit, or says why not
 * @param {(copy: object, last: boolean) => void} tell called once for every new copy, after all of them are stored
 */
async function forwardMessages(db, { user, userId, targetChannelId, messageIds, key, takeSlot, tell, onError = () => {} }) {
    const sources = [];
    const failed = [];
    for (const id of messageIds) {
        const source = await loadForwardedSource(db, user, id, chat.getMessageById);
        if (!source) failed.push({ messageId: id, code: 'not_found' });
        else if (Number(source.channel_id) === targetChannelId) failed.push({ messageId: id, code: 'same_channel' });
        else sources.push(source);
    }
    sources.sort((a, b) => Number(a.channel_id) - Number(b.channel_id) || Number(a.seq) - Number(b.seq));

    const sent = [];
    const fresh = [];
    let limited = false;
    for (const source of sources) {
        const messageId = Number(source.id);
        const clientMessageId = `${key}:${messageId}`;
        try {
            const existing = await chat.findExistingClientMessage(targetChannelId, userId, clientMessageId);
            if (existing) { sent.push({ messageId, message: existing }); continue; }
            limited = limited || Boolean(takeSlot());
            if (limited) { failed.push({ messageId, code: 'rate_limited' }); continue; }
            const copy = await copyMessage(db, { source, targetChannelId, userId, clientMessageId });
            sent.push({ messageId, message: copy.message });
            if (!copy.duplicate) fresh.push(copy);
        } catch (error) {
            if (!error.code || !error.statusCode) onError(messageId, error);
            failed.push({ messageId, code: error.statusCode ? error.code : 'failed' });
        }
    }
    fresh.forEach((copy, index) => tell(copy, index === fresh.length - 1));
    return { sent, failed };
}

module.exports = { FORWARD_MAX, copyMessage, forwardMessages };
