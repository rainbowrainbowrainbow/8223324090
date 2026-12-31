/**
 * lib/social-publishers/instagram.js — Instagram Graph API publisher (v42.3)
 */
const BasePublisher = require('./base');
const { createLogger } = require('../../utils/logger');
const log = createLogger('InstagramPublisher');

class InstagramPublisher extends BasePublisher {
    constructor() { super('instagram'); }

    format(post) {
        let text = post.body || '';
        const hashtags = (post.hashtags || []).join(' ');
        if (hashtags && !text.includes('#')) {
            text += '\n\n' + hashtags;
        }
        if (text.length > 2200) text = text.substring(0, 2195) + '...';
        return { caption: text, imageUrl: post.media_urls?.[0] || null };
    }

    async send(formatted, account) {
        const igUserId = account.account_id;
        const token = account.access_token;
        if (!igUserId || !token) throw this.rejected('Instagram credentials не налаштовані');
        if (!formatted.imageUrl) throw this.rejected('Instagram вимагає зображення');

        const graphUrl = 'https://graph.facebook.com/v19.0';

        // Step 1: Create media container
        const createRes = await fetch(`${graphUrl}/${igUserId}/media`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                image_url: formatted.imageUrl,
                caption: formatted.caption,
                access_token: token
            })
        });
        const createData = await createRes.json();
        if (!createRes.ok || createData.error || !createData.id) {
            throw this.rejected('IG media create failed', createRes.status === 429);
        }
        const creationId = createData.id;

        // Step 2: Publish
        const pubRes = await fetch(`${graphUrl}/${igUserId}/media_publish`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                creation_id: creationId,
                access_token: token
            })
        });
        const pubData = await pubRes.json();
        // Meta returns the published media ID as a numeric string. Keep its
        // precision and allow documented caption/tag warnings on a confirmed ID.
        // https://developers.facebook.com/docs/graph-api/reference/shadow-ig-user/media_publish
        const id = pubData?.id;
        const error = pubData?.error;
        // An ID alongside an error is not a definite rejection, even on 429.
        const rejected = id === undefined && pubRes.status >= 400 && pubRes.status < 500 &&
            typeof error?.message === 'string' && error.message.trim() &&
            (pubData.success === undefined || pubData.success === false) &&
            (pubData.ok === undefined || pubData.ok === false) &&
            pubData.status === undefined && pubData.status_code === undefined;
        if (rejected) throw this.rejected('IG publish failed', pubRes.status === 429);

        const confirmed = pubRes.status === 200 && pubRes.ok === true &&
            typeof id === 'string' && /^[1-9][0-9]*$/.test(id) &&
            error == null && pubData.error_code == null &&
            (pubData.success === undefined || pubData.success === true) &&
            (pubData.ok === undefined || pubData.ok === true) &&
            (pubData.status === undefined || pubData.status === 'published') &&
            (pubData.status_code === undefined || pubData.status_code === 'PUBLISHED');
        if (!confirmed) return { status: 'unknown' };
        log.info(`Published to Instagram: ${id}`);
        return { id, url: `https://instagram.com/p/${id}` };
    }
}

module.exports = InstagramPublisher;
