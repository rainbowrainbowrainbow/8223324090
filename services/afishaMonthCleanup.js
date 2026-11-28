'use strict';

const { validateDate } = require('./booking');
const { insertHistory } = require('./historyLog');
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

function monthBounds(month) {
    const from = typeof month === 'string' ? month + '-01' : '';
    if (!validateDate(from)) throw fail(400, 'Оберіть місяць.');
    const next = new Date(from + 'T12:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    return [from, next.toISOString().slice(0, 10)];
}

const eligible = `a.type IN ('event', 'regular') AND a.template_id IS NULL AND a.promotion_id IS NULL
    AND a.line_id IS NULL AND a.second_line_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.afisha_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM afisha_event_materials m WHERE m.event_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM staff_substitutions s WHERE s.business_context = 'event_genix'
        AND s.source_type = 'afisha' AND s.source_id = a.id::text)`;

async function listAfishaMonthCleanup(db, month) {
    const result = await db.query(`SELECT a.id, a.date, a.time, a.title, a.duration, a.xmin::text AS revision,
        CASE WHEN EXISTS (SELECT 1 FROM history h WHERE h.action = 'afisha_create'
            AND h.business_context = 'event_genix' AND h.data @> jsonb_build_object('id', a.id, 'source', 'afisha_import'))
            THEN 'import' ELSE 'unknown' END AS source
        FROM afisha a WHERE a.date >= $1 AND a.date < $2 AND ${eligible}
        ORDER BY a.date, a.time, a.id`, monthBounds(month));
    return result.rows;
}

async function clearAfishaMonth(pool, month, selected, username) {
    const bounds = monthBounds(month);
    if (!Array.isArray(selected) || !selected.length || selected.length > 300 || selected.some(row =>
        !Number.isInteger(row?.id) || row.id < 1 || row.id > 2147483647 || !/^\d{1,10}$/.test(row.revision))) {
        throw fail(400, 'Оберіть записи для видалення.');
    }
    if (new Set(selected.map(row => row.id)).size !== selected.length) throw fail(400, 'Вибір містить дублікати.');
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
        const { rows } = await client.query(`DELETE FROM afisha a
            USING jsonb_to_recordset($3::jsonb) AS selected(id integer, revision text)
            WHERE a.id = selected.id AND a.xmin::text = selected.revision
                AND a.date >= $1 AND a.date < $2 AND ${eligible}
            RETURNING a.id, a.date, a.time, a.title`, [...bounds, JSON.stringify(selected)]);
        if (rows.length !== selected.length) throw fail(409, 'Список змінився. Перегляньте записи й підтвердьте вибір ще раз.');
        for (const row of rows) {
            await insertHistory(client, { action: 'afisha_delete', username, data: { ...row, source: 'afisha_month_cleanup' } });
        }
        await client.query('COMMIT');
        return rows;
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '40001' || error.code === '23503') throw fail(409, 'Список змінився. Оновіть його перед видаленням.');
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { listAfishaMonthCleanup, clearAfishaMonth };
