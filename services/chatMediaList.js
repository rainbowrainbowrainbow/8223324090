'use strict';

/**
 * services/chatMediaList.js - All photos, files and links of one conversation, newest first.
 *
 * The caller has already checked that the person reads the channel. A message shown only to some
 * people (an event card and the replies under it) stays hidden from the rest: visibleCardSql.
 */
const { visibleCardSql } = require('./chatCards/visibility');
const { albumPhotos } = require('./chatAlbums');

const PAGE = 30; // messages, not photos: an album is never cut in two
const LINK = /https?:\/\/[^\s<>"']+/gi;

// A voice note is speech, not a file; other recordings were attached on purpose.
const CONDITIONS = Object.freeze({
    photos: `cm.content_type IN ('image', 'video') AND cm.metadata->'file'->>'url' IS NOT NULL`,
    files: `cm.metadata->'file'->>'url' IS NOT NULL
        AND (cm.content_type = 'file' OR (cm.content_type = 'voice' AND cm.metadata->'file'->>'name' NOT LIKE 'voice-%'))`,
    links: `cm.content ~* 'https?://'`
});
const MEDIA_KINDS = Object.freeze(Object.keys(CONDITIONS));

const shownFile = file => ({ url: file.url, name: file.name || '', size: Number(file.size) || 0, mimeType: file.mimeType || '' });

/** The addresses in a text, without the full stop or bracket that follows them. */
function linksOf(text) {
    const links = (String(text || '').match(LINK) || []).map(link => {
        const trimmed = link.replace(/[.,;:!?»”]+$/, '');
        return trimmed.includes('(') ? trimmed : trimmed.replace(/[).,;:!?]+$/, '');
    });
    return [...new Set(links)];
}

async function listChannelMedia(db, { channelId, userId, kind, before = null }) {
    const { rows } = await db.query(`
        SELECT cm.id, cm.seq, cm.thread_root_id, cm.content, cm.content_type, cm.metadata, cm.created_at, cm.user_id,
               COALESCE(u.name, u.username) AS author_name
          FROM chat_messages cm JOIN users u ON u.id = cm.user_id
         WHERE cm.channel_id = $1 AND ($3::int IS NULL OR cm.seq < $3)
           AND cm.deleted_at IS NULL AND cm.is_scheduled IS DISTINCT FROM TRUE
           AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
           AND ${CONDITIONS[kind]} AND ${visibleCardSql('cm', '$2')}
         ORDER BY cm.seq DESC LIMIT ${PAGE + 1}`, [channelId, userId, before]);
    const page = rows.slice(0, PAGE);
    return {
        items: page.map(row => {
            const album = albumPhotos(row.metadata);
            return {
                messageId: row.id, seq: Number(row.seq), threadRootId: row.thread_root_id || null, createdAt: row.created_at,
                userId: row.user_id, authorName: row.author_name, contentType: row.content_type,
                ...(kind === 'links' ? { links: linksOf(row.content) }
                    : { files: (album.length ? album : [row.metadata.file]).map(shownFile) })
            };
        }),
        nextBefore: rows.length > PAGE ? Number(page.at(-1).seq) : null
    };
}

module.exports = { MEDIA_KINDS, linksOf, listChannelMedia };
