'use strict';

/**
 * services/productRoadmap.js — the internal product roadmap.
 *
 * The text lives only in the database: the repository is public and static files need no login.
 * One settings row keeps the current version and the one before it. The key contains characters
 * that the generic settings API refuses to write, and routes/settings.js never returns it.
 */

const KEY = 'product-roadmap:v1';

const STATUSES = Object.freeze({
    done: { label: 'Готово', hint: 'вже працює в CRM', ready: true },
    release: { label: 'У релізі', hint: 'зроблено, чекає виходу на сайт' },
    progress: { label: 'В роботі', hint: 'робимо зараз або зроблено частину' },
    planned: { label: 'Заплановано', hint: 'вирішили робити' },
    owner: { label: 'Чекає рішення', hint: 'потрібне слово власника' },
    idea: { label: 'Ідея', hint: 'ще обдумуємо' },
    paused: { label: 'Відкладено', hint: 'повернемось пізніше' }
});

const LIMITS = Object.freeze({ sections: 60, items: 200, title: 160, text: 600, version: 24 });

class RoadmapError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.statusCode = statusCode;
    }
}

function text(value, limit, where, { optional = false } = {}) {
    if (optional && (value === undefined || value === null || value === '')) return '';
    const clean = typeof value === 'string' ? value.trim() : '';
    if (!clean || clean.length > limit) throw new RoadmapError(`Перевірте файл: ${where}.`);
    return clean;
}

/** Keeps only the known fields, so an uploaded file cannot bring anything else in. */
function normalizeRoadmap(input) {
    if (!input || typeof input !== 'object' || !Array.isArray(input.sections)) {
        throw new RoadmapError('Це не файл дорожньої карти.');
    }
    const updated = String(input.updated || '');
    const date = new Date(`${updated}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(updated) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== updated) {
        throw new RoadmapError('Перевірте файл: дата оновлення.');
    }
    if (!input.sections.length || input.sections.length > LIMITS.sections) {
        throw new RoadmapError('Перевірте файл: кількість розділів.');
    }
    const ids = new Set();
    const sections = input.sections.map((section, index) => {
        const where = `розділ ${index + 1}`;
        const id = String(section?.id || '');
        if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || ids.has(id)) throw new RoadmapError(`Перевірте файл: ${where}, код розділу.`);
        ids.add(id);
        const title = text(section.title, LIMITS.title, `${where}, назва`);
        if (!Array.isArray(section.items) || !section.items.length || section.items.length > LIMITS.items) {
            throw new RoadmapError(`Перевірте файл: «${title}», кількість пунктів.`);
        }
        const items = section.items.map((item, position) => {
            const place = `«${title}», пункт ${position + 1}`;
            if (typeof item?.status !== 'string' || !Object.hasOwn(STATUSES, item.status)) {
                throw new RoadmapError(`Перевірте файл: ${place}, стан.`);
            }
            const version = text(item.version, LIMITS.version, `${place}, версія`, { optional: true });
            return {
                title: text(item.title, LIMITS.title, `${place}, назва`),
                text: text(item.text, LIMITS.text, `${place}, опис`),
                status: item.status,
                ...(version ? { version } : {})
            };
        });
        return { id, title, items };
    });
    return { updated, version: text(input.version, LIMITS.version, 'версія CRM'), sections };
}

function parse(value) {
    const stored = value ? JSON.parse(value) : {};
    return { current: stored.current || null, previous: stored.previous || null };
}

async function load(db) {
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [KEY]);
    return parse(rows[0]?.value);
}

/** Changes the row under a lock, so two uploads cannot lose the version in between. */
async function change(pool, update) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [KEY, '{}']);
        const { rows } = await client.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [KEY]);
        const next = update(parse(rows[0]?.value));
        await client.query('UPDATE settings SET value = $2 WHERE key = $1', [KEY, JSON.stringify(next)]);
        await client.query('COMMIT');
        return next;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function save(pool, input) {
    const roadmap = normalizeRoadmap(input);
    return change(pool, stored => {
        // The same file sent twice must not push the real previous version out.
        if (JSON.stringify(stored.current) === JSON.stringify(roadmap)) return stored;
        return { current: roadmap, previous: stored.current };
    });
}

/** Swaps the two versions, so pressing it again returns to where one started. */
function restorePrevious(pool) {
    return change(pool, stored => {
        if (!stored.previous) throw new RoadmapError('Попередньої версії ще немає.', 409);
        return { current: stored.previous, previous: stored.current };
    });
}

module.exports = { KEY, STATUSES, RoadmapError, load, normalizeRoadmap, restorePrevious, save };
