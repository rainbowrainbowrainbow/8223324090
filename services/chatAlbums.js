'use strict';

/**
 * services/chatAlbums.js - Several photos in one chat message.
 *
 * An album is ONE message, so a reply, a reaction, a pin, the unread counter, the push and the
 * search treat it like any other. Its photos arrive one by one and wait without a message:
 * nobody can open them (services/parkChatAccess.js needs a live message). Only when all of them
 * are here does one transaction store the message and hand the photos over to it. A broken
 * connection therefore leaves either the whole album or nothing, and a retry sends only what is missing.
 *
 * metadata.album holds all photos, metadata.file repeats the first one: whatever knows only
 * about one file (an older open page, reminders, bookmarks) keeps working.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const {
    prepareChatUploadBlob, publicChatUploadUrl, storeChatUploadBlob, validateChatUploadFile
} = require('./chatUploadStorage');

const ALBUM_MIN_PHOTOS = 2;
const ALBUM_MAX_PHOTOS = 10;
const STAGED_LIFETIME = '1 day';
const SWEEP_EVERY_MS = 60 * 60 * 1000;
const PLACEHOLDER = /^📷 \d+ фото$/;

function albumError(message, code, statusCode = 400, extra = {}) {
    return Object.assign(new Error(message), { code, statusCode, ...extra });
}

const albumPlaceholder = count => (count > 1 ? `📷 ${count} фото` : '📷 Фото');

/** The place of one photo: the same for every retry of the same person's same album. */
function albumPhotoKey(channelId, userId, clientMessageId, index, fileName) {
    const policy = validateChatUploadFile({ originalname: fileName });
    if (policy.kind !== 'image') throw albumError('В альбом можна додати лише фото.', 'album_photos_only');
    const album = crypto.createHash('sha256').update(`${userId}:${clientMessageId}`).digest('hex').slice(0, 40);
    return `channels/${Number(channelId)}/album-${album}-${index}.${policy.ext}`;
}

function readAlbumIndex(value) {
    const index = /^\d{1,2}$/.test(String(value ?? '')) ? Number(value) : -1;
    return index >= 0 && index < ALBUM_MAX_PHOTOS ? index : null;
}

/** The names of the photos in their order, or an error the person can act on. */
function readAlbumNames(files) {
    if (!Array.isArray(files) || files.length < ALBUM_MIN_PHOTOS || files.length > ALBUM_MAX_PHOTOS) {
        throw albumError(`В альбомі може бути від ${ALBUM_MIN_PHOTOS} до ${ALBUM_MAX_PHOTOS} фото.`, 'album_size');
    }
    return files.map(file => {
        const name = typeof file?.name === 'string' ? file.name.trim() : '';
        if (!name || name.length > 255) throw albumError('У фото немає назви або вона задовга.', 'album_photo_name');
        return name;
    });
}

// Photos of an album that was never finished: nobody sees them, so nobody would delete them either.
let lastSweepAt = 0;
async function sweepStagedPhotos(db, now = Date.now()) {
    if (now - lastSweepAt < SWEEP_EVERY_MS) return 0;
    lastSweepAt = now;
    const result = await db.query(
        `DELETE FROM chat_upload_blobs
          WHERE message_id IS NULL AND storage_key LIKE 'channels/%/album-%' AND updated_at < NOW() - $1::interval`,
        [STAGED_LIFETIME]
    );
    return result.rowCount;
}

/**
 * Keeps one photo until its album is sent. `isSent(client)` takes the lock of the album and tells
 * whether the message is already stored: then the photo belongs to it and must stay untouched.
 */
async function stageAlbumPhoto(db, { channelId, userId, clientMessageId, index, file, isSent }) {
    const storageKey = albumPhotoKey(channelId, userId, clientMessageId, index, file.originalname);
    const descriptor = prepareChatUploadBlob(file, { channelId, storageKey });
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const sent = await isSent(client);
        if (!sent) await storeChatUploadBlob(client, file, descriptor, { channelId, userId });
        await client.query('COMMIT');
        return { index, sent };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

function photoMetadata(blob, name) {
    const url = publicChatUploadUrl(blob.storage_key);
    return {
        url, name, size: Number(blob.file_size), mimeType: blob.content_type, type: 'image', duration: 0,
        storageProvider: 'postgres', storageBucket: 'chat_upload_blobs', storageKey: blob.storage_key,
        storagePath: blob.storage_key, storageUrl: url
    };
}

const albumMetadata = photos => ({ file: photos[0], ...(photos.length > 1 ? { album: photos } : {}) });

/** For the transaction that stores the message: the waiting photos become its photos. */
function claimStagedAlbum({ channelId, userId, clientMessageId, names }) {
    const keys = names.map((name, index) => albumPhotoKey(channelId, userId, clientMessageId, index, name));
    return async (client, messageId) => {
        const { rows } = await client.query(
            `UPDATE chat_upload_blobs SET message_id = $1, updated_at = NOW()
              WHERE storage_key = ANY($2::text[]) AND channel_id = $3 AND created_by_user_id = $4 AND message_id IS NULL
              RETURNING storage_key, content_type, file_size`,
            [messageId, keys, channelId, userId]
        );
        const byKey = new Map(rows.map(row => [row.storage_key, row]));
        const missing = keys.flatMap((key, index) => (byKey.has(key) ? [] : [index]));
        if (missing.length) throw albumError('Не всі фото дійшли. Надсилаю їх ще раз.', 'album_parts_missing', 409, { missing });
        return albumMetadata(keys.map((key, index) => photoMetadata(byKey.get(key), names[index])));
    };
}

/** All photos of a message, first to last. A message with one photo has no album. */
function albumPhotos(metadata) {
    return Array.isArray(metadata?.album) ? metadata.album.filter(photo => photo && typeof photo.storageKey === 'string') : [];
}

/** For the transaction of a forwarded album: own copies, because access to a photo follows its message. */
function copyAlbum({ source, targetChannelId, userId }) {
    const photos = albumPhotos(source.metadata);
    const copyId = crypto.randomUUID();
    const keys = photos.map((photo, index) =>
        `channels/${Number(targetChannelId)}/album-${copyId}-${index}${path.extname(photo.storageKey).toLowerCase()}`);
    return async (client, messageId) => {
        const { rows } = await client.query(
            `INSERT INTO chat_upload_blobs
                (channel_id, message_id, storage_key, original_name, content_type, file_size, data, checksum_sha256, created_by_user_id)
             SELECT $1, $2, copy.new_key, blob.original_name, blob.content_type, blob.file_size, blob.data, blob.checksum_sha256, $3
               FROM unnest($4::text[], $5::text[]) AS copy(old_key, new_key)
               JOIN chat_upload_blobs blob ON blob.storage_key = copy.old_key
              WHERE blob.message_id = $6 AND blob.channel_id = $7
             RETURNING storage_key, content_type, file_size`,
            [targetChannelId, messageId, userId, photos.map(photo => photo.storageKey), keys, source.id, source.channel_id]
        );
        if (!photos.length || rows.length !== photos.length) {
            throw albumError('Цей альбом більше не можна переслати', 'file_not_forwardable', 409);
        }
        const byKey = new Map(rows.map(row => [row.storage_key, row]));
        return albumMetadata(keys.map((key, index) => photoMetadata(byKey.get(key), photos[index].name)));
    };
}

/**
 * Takes one photo out of an album. Only the author or a moderator may (`canModerate`).
 * Returns true, or null when there is nothing this person may remove. The last photo is not
 * removed here: that is deleting the message.
 */
async function removeAlbumPhoto(db, { messageId, userId, canModerate, photoName }) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const { rows: [message] } = await client.query(
            'SELECT id, user_id, content, metadata FROM chat_messages WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [messageId]);
        const photos = albumPhotos(message?.metadata);
        const removed = photos.find(photo => path.posix.basename(photo.storageKey) === photoName);
        if (!removed || photos.length < 2 || (!canModerate && Number(message.user_id) !== Number(userId))) {
            await client.query('ROLLBACK');
            return null;
        }
        const left = photos.filter(photo => photo !== removed);
        const { album, ...rest } = message.metadata;
        // edited_at brings the change to those who were offline (the catch-up reads it).
        await client.query('UPDATE chat_messages SET metadata = $1, content = $2, edited_at = NOW() WHERE id = $3', [
            JSON.stringify({ ...rest, ...albumMetadata(left) }),
            PLACEHOLDER.test(message.content) ? albumPlaceholder(left.length) : message.content,
            messageId
        ]);
        await client.query('DELETE FROM chat_upload_blobs WHERE storage_key = $1 AND message_id = $2', [removed.storageKey, messageId]);
        await client.query('COMMIT');
        return true;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

/** The message was deleted: its photos go with it. */
async function removeAlbumBlobs(db, message) {
    const keys = albumPhotos(message?.metadata).map(photo => photo.storageKey);
    if (keys.length) {
        await db.query('DELETE FROM chat_upload_blobs WHERE message_id = $1 AND storage_key = ANY($2::text[])', [message.id, keys]);
    }
}

module.exports = {
    ALBUM_MAX_PHOTOS, ALBUM_MIN_PHOTOS,
    albumPhotoKey, albumPhotos, albumPlaceholder, claimStagedAlbum, copyAlbum,
    readAlbumIndex, readAlbumNames, removeAlbumBlobs, removeAlbumPhoto, stageAlbumPhoto, sweepStagedPhotos
};
