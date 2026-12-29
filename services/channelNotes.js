'use strict';

/**
 * Quick notes with a channel audience (quick_notes.channel_id).
 *
 * - is_shared + channel_id: a channel note, for current members of that channel only.
 * - channel_id without is_shared: the author's private note kept in that chat.
 * - no channel_id: a board note; it follows the older board rules and is never a channel note.
 *
 * Channel access is the chat's own decision (the guards of /api/chat plus
 * canReadParkChatChannel), so a former member, an archived channel or another
 * business closes a channel note exactly like it closes the messages.
 */

const { resolveCapability } = require('./accountAccessPolicy');
const { legacyBusinessSurfaceAccess } = require('./legacyBusinessSurface');
const { canRequestParkWorkModule } = require('./parkWorkModuleAccess');
const { positiveId, canReadParkChatChannel, loadReadableParkChatChannelIds } = require('./parkChatAccess');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { loadAccountBusinesses } = require('./accountBusinessScope');
const { includesParkRecords } = require('../middleware/businessScopeGuard');
const { createLogger } = require('../utils/logger');

const log = createLogger('ChannelNotes');

const NOTE_TEXT_MAX = 4000;
// quick_notes.text is VARCHAR(200); the whole text lives in full_text (migration 487).
const NOTE_HEAD_MAX = 200;
const NOTE_TOO_LONG_MESSAGE = `Нотатка задовга: максимум ${NOTE_TEXT_MAX} символів.`;

// An edit by older code changes only `text`; then full_text no longer matches and is ignored.
function noteTextSql(alias) {
    return `CASE WHEN ${alias}.full_text IS NOT NULL AND left(${alias}.full_text, ${NOTE_HEAD_MAX}) = ${alias}.text
        THEN ${alias}.full_text ELSE ${alias}.text END`;
}

function normalizeNoteText(value) {
    if (typeof value !== 'string') return { error: 'text обов\'язковий', code: 'note_text_required' };
    const text = value.split(String.fromCharCode(0)).join('').trim();
    if (!text) return { error: 'text обов\'язковий', code: 'note_text_required' };
    if (text.length > NOTE_TEXT_MAX) return { error: NOTE_TOO_LONG_MESSAGE, code: 'note_too_long' };
    return { text };
}

// The same three request guards every /api/chat route passes.
function canRequestChat(req) {
    return Boolean(req.user) && resolveCapability(req.user, 'chat.access').allowed === true
        && legacyBusinessSurfaceAccess(req, 'chat').available === true
        && canRequestParkWorkModule(req, 'chat');
}

async function canUseNoteChannel(db, req, channelId) {
    return canRequestChat(req) && await canReadParkChatChannel(db, req.user, channelId);
}

async function loadNoteChannelIds(db, req) {
    return canRequestChat(req) ? [...await loadReadableParkChatChannelIds(db, req.user)] : [];
}

// Only a shared channel note has an audience; a private note belongs to its author alone.
function isChannelNote(note) {
    return note?.is_shared === true && positiveId(note.channel_id) !== null;
}

// Shared notes without a channel are the board of Park. People who work only in another
// business neither read nor write it, and their older shared notes are not shown there.
async function loadBoardNoteAudience(db, req) {
    if (!includesParkRecords(req)) return { open: false, foreignAuthors: [] };
    const foreignAuthors = [...await loadAccountBusinesses(db)]
        .filter(([, businesses]) => !businesses.has(DEFAULT_BUSINESS_CONTEXT)).map(([id]) => id);
    return { open: true, foreignAuthors };
}

// The author's own note. A channel note also needs current membership of its channel.
async function loadOwnNote(db, req, noteId) {
    const id = positiveId(noteId);
    if (!id) return null;
    const { rows: [note] } = await db.query('SELECT * FROM quick_notes WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    if (!note) return null;
    return !isChannelNote(note) || await canUseNoteChannel(db, req, note.channel_id) ? note : null;
}

function shapeNote(row, viewerId) {
    const text = row.note_text ?? row.text;
    const channelId = positiveId(row.channel_id);
    return {
        id: row.id,
        text,
        content: text,
        title: row.title || '',
        pinned: row.pinned || false,
        createdAt: row.created_at,
        updatedAt: row.updated_at || null,
        isShared: row.is_shared || false,
        visibleToDepts: row.visible_to_depts || null,
        channelId,
        visibility: !row.is_shared ? 'private' : (channelId ? 'channel' : 'board'),
        isOwn: Number(row.user_id) === Number(viewerId),
        authorName: row.author_name || null
    };
}

// The event carries no note text: each client re-reads the list, so every reader is checked again.
function emitChannelNoteEvent(channelId, noteId, action) {
    try {
        const { broadcastToChannel } = require('./websocket');
        Promise.resolve(broadcastToChannel(Number(channelId), 'chat:note', {
            channelId: Number(channelId), noteId: Number(noteId), action
        })).catch(err => log.error('Channel note event failed', err));
    } catch (err) {
        log.error('Channel note event failed', err);
    }
}

module.exports = {
    NOTE_TEXT_MAX,
    NOTE_HEAD_MAX,
    NOTE_TOO_LONG_MESSAGE,
    noteTextSql,
    normalizeNoteText,
    canUseNoteChannel,
    loadNoteChannelIds,
    isChannelNote,
    loadBoardNoteAudience,
    loadOwnNote,
    shapeNote,
    emitChannelNoteEvent
};
