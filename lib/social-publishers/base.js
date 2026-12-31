/**
 * lib/social-publishers/base.js — Base class for social media publishers (v42.3)
 */
class BasePublisher {
    constructor(platform) {
        this.platform = platform;
    }

    rejected(message, retryable = false) {
        return Object.assign(new Error(message), { deliveryRejected: true, retryable });
    }

    async publish(post, account) {
        if (!account || !account.is_connected) {
            throw this.rejected(`${this.platform} не підключено`);
        }
        const formatted = this.format(post);
        const result = await this.send(formatted, account);
        return { postId: result?.id, postUrl: result?.url, status: result?.status, success: result?.success };
    }

    format(post) {
        return { text: post.body || '', media: post.media_urls?.[0] || null };
    }

    async send(/* formatted, account */) {
        throw this.rejected(`${this.platform} publisher не реалізований. Використовуйте ручний постинг.`);
    }
}

module.exports = BasePublisher;
