'use strict';

const { createHash } = require('node:crypto');

// Keep the existing platform -> provider id mapping. Only this module writes the
// reserved JSONB envelope, never expose it as a provider receipt to clients.
const KEY = '_deliveryV1';
const PLATFORMS = Object.freeze(['instagram', 'telegram', 'tiktok', 'facebook', 'threads', 'viber']);
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (message = 'Версія допису змінилась. Відкрийте його ще раз.') =>
    Object.assign(new Error(message), { statusCode: 409 });
const channels = post => [...new Set(post.platforms || [])].sort();
const material = post => fingerprint([post.id, post.title, post.body || '', post.hashtags || [],
    post.media_urls || [], channels(post)]);
const targets = (post, accounts) => fingerprint(channels(post).map(name => [name, accounts[name]?.account_id ?? null]));
const stateOf = post => post.platform_post_ids?.[KEY];

function validateChannels(post) {
    const names = channels(post);
    if (!names.length || names.some(name => !PLATFORMS.includes(name))) {
        throw conflict('Виберіть принаймні один підтримуваний канал.');
    }
    return names;
}

function publicPost(post) {
    const { [KEY]: state, ...ids } = post.platform_post_ids || {};
    return { ...post, platform_post_ids: ids, delivery: state?.channels || {},
        approvalCurrent: Boolean(post.approved_by && post.approved_at && state?.version === material(post)) };
}

async function readPost(db, id, revision) {
    const { rows: [post] } = await db.query('SELECT *, xmin::text AS revision FROM content_posts WHERE id = $1', [id]);
    if (!post) throw Object.assign(new Error('Пост не знайдено'), { statusCode: 404 });
    if (!revision || revision !== post.revision) throw conflict();
    return post;
}

// Every transition, including the claim before I/O, compares the exact row
// originally read. A racing edit/worker cannot replace or dispatch that row.
async function updatePost(db, post, fields, { approve = false, due = false } = {}) {
    if (!Object.keys(fields).length) throw conflict('Вкажіть зміни допису.');
    const values = [post.id, post.revision];
    const set = Object.entries(fields).map(([key, value]) => {
        if (key === 'platform_post_ids' || key === 'platform_urls') value = JSON.stringify(value);
        return key + ' = $' + values.push(value);
    });
    if (approve) set.push('approved_at = NOW()');
    if (fields.status === 'published') set.push('published_at = NOW()');
    const { rows: [saved] } = await db.query(
        `UPDATE content_posts SET ${set.join(', ')}, updated_at = NOW()
         WHERE id = $1 AND xmin::text = $2${due ? " AND status = 'scheduled' AND scheduled_at <= NOW()" : ''}
         RETURNING *, xmin::text AS revision`, values);
    if (!saved) throw conflict();
    return saved;
}

function requireEditable(post) {
    if (!['draft', 'pending_approval', 'approved', 'scheduled', 'failed'].includes(post.status)) {
        throw conflict('Публікація вже почалась. Створіть окрему чернетку.');
    }
}

function editFields(post, changes, requestedStatus) {
    requireEditable(post);
    if (requestedStatus !== undefined && !['draft', 'pending_approval'].includes(requestedStatus)) {
        throw conflict('Використайте окрему дію погодження або планування.');
    }
    if (requestedStatus === 'pending_approval' && post.status !== 'draft') throw conflict();
    const changed = material({ ...post, ...changes }) !== material(post);
    if (changed || requestedStatus || post.status === 'failed' ||
        (['approved', 'scheduled'].includes(post.status) && !publicPost(post).approvalCurrent)) {
        return { ...changes, status: requestedStatus || 'draft', approved_by: null, approved_at: null,
            ...(['approved', 'scheduled', 'failed'].includes(post.status) ? { scheduled_at: null } : {}),
            platform_post_ids: {}, platform_urls: {}, published_at: null };
    }
    if (post.status === 'scheduled' && changes.scheduled_at !== undefined &&
        Date.parse(changes.scheduled_at) !== new Date(post.scheduled_at).getTime()) {
        throw conflict('Спочатку поверніть допис до чернеток.');
    }
    return changes;
}

async function accountsFor(db, post, dispatch = false) {
    const columns = dispatch ? '*' : 'platform, account_id';
    const { rows } = await db.query(`SELECT ${columns} FROM social_accounts WHERE platform = ANY($1::text[])`,
        [validateChannels(post)]);
    return Object.fromEntries(rows.map(account => [account.platform, account]));
}

async function approvePost(db, post, userId) {
    if (!userId || !['draft', 'pending_approval'].includes(post.status)) throw conflict();
    const accounts = await accountsFor(db, post);
    const state = { version: material(post), targets: targets(post, accounts), channels: {} };
    return updatePost(db, post, { status: 'approved', approved_by: userId, platform_post_ids: { [KEY]: state } },
        { approve: true });
}

function verifiedState(post, accounts) {
    const state = stateOf(post);
    if (!publicPost(post).approvalCurrent || state.targets !== targets(post, accounts)) {
        throw conflict('Текст, медіа або канал потребують нового погодження.');
    }
    return state;
}

async function schedulePost(db, post, at) {
    if (post.status !== 'approved' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) throw conflict();
    const state = verifiedState(post, await accountsFor(db, post));
    return updatePost(db, post, { status: 'scheduled', scheduled_at: new Date(at).toISOString(),
        platform_post_ids: { ...post.platform_post_ids, [KEY]: { ...state, scheduled: Date.parse(at) } } });
}

function outcome(result) {
    const id = result?.postId;
    if (result?.status === 'failed') return id ? 'unknown' : 'failed';
    if (result?.status === 'pending') return 'pending';
    if (result?.success === false || (result?.status && !['published', 'sent'].includes(result.status))) return 'unknown';
    const confirmed = typeof id === 'number' ? Number.isSafeInteger(id) && id > 0
        : typeof id === 'string' && !/^(?:undefined|null|0|NaN)?$/i.test(id.trim());
    return confirmed ? 'published' : 'unknown';
}

function aggregate(states) {
    const values = Object.values(states);
    if (!values.length) return 'failed';
    if (values.every(value => value === 'published')) return 'published';
    if (values.includes('published')) return 'partial';
    if (values.includes('unknown')) return 'unknown';
    return values.includes('pending') ? 'pending' : 'failed';
}

async function dispatchPost(db, post, send, { due = false } = {}) {
    if (due ? post.status !== 'scheduled' :
        !['approved', 'scheduled', 'partial', 'failed', 'unknown', 'pending'].includes(post.status)) throw conflict();
    let accounts, state;
    try {
        accounts = await accountsFor(db, post, true);
        state = verifiedState(post, accounts);
        if (post.status === 'scheduled' && state.scheduled !== new Date(post.scheduled_at).getTime()) throw conflict();
    } catch (error) {
        // A stale queued item must not consume a scheduler slot forever. The
        // revision and due checks also protect a concurrently corrected post.
        if (due && error.statusCode === 409) {
            await updatePost(db, post, editFields(post, {}, 'draft'), { due: true });
        }
        throw error;
    }
    const names = channels(post);
    const initial = ['approved', 'scheduled'].includes(post.status);
    const ids = { ...post.platform_post_ids };
    const urls = { ...post.platform_urls };
    const statuses = { ...state.channels };
    const queue = names.filter(name => !ids[name] && (initial ? !statuses[name] : statuses[name] === 'failed'));
    if (!queue.length) throw conflict('Немає каналів для безпечного повтору.');
    for (const name of queue) statuses[name] = 'pending';
    ids[KEY] = { ...state, channels: statuses };
    let row = await updatePost(db, post, { status: 'publishing', platform_post_ids: ids }, { due });
    // A process crash leaves a non-replayable pending claim. Persist each receipt
    // before moving on. A lost response must never trigger a blind second send.
    for (const name of queue) {
        const account = accounts[name];
        let result;
        try {
            result = account?.is_connected ? await send(name, post, account) : { status: 'failed' };
            statuses[name] = outcome(result);
        } catch (error) {
            statuses[name] = error.deliveryRejected ? 'failed' : 'unknown';
        }
        if (statuses[name] === 'published') {
            ids[name] = result.postId;
            if (result.postUrl) urls[name] = result.postUrl;
        }
        const status = name === queue.at(-1) ? aggregate(statuses) : 'publishing';
        row = await updatePost(db, row, { status, platform_post_ids: ids, platform_urls: urls });
    }
    const results = {}, errors = {};
    for (const name of names) {
        if (statuses[name] === 'published') results[name] = { postId: ids[name], postUrl: urls[name] || null };
        else errors[name] = statuses[name];
    }
    return { success: row.status === 'published', status: row.status, channels: statuses, results, errors };
}

module.exports = { PLATFORMS, requireEditable, publicPost, readPost, updatePost, editFields, approvePost, schedulePost, dispatchPost, conflict };
