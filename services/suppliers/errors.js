'use strict';

/** An answer for the person: `message` is shown as is, `code` is for the page. */
class SupplierError extends Error {
    constructor(statusCode, code, message, extra = {}) {
        super(message);
        this.name = 'SupplierError';
        this.statusCode = statusCode;
        this.code = code;
        this.extra = extra;
    }
}

function badField(field, message) {
    return new SupplierError(400, 'invalid_field', message, { field });
}

function sendSupplierError(res, error, log, label) {
    if (error instanceof SupplierError) {
        return res.status(error.statusCode).json({ success: false, code: error.code, error: error.message, ...error.extra });
    }
    // A number or a text that does not fit its column is a mistake in the form, not a failure of the server.
    if (['22001', '22003', '22P02', '22007', '22008'].includes(error?.code)) {
        return res.status(400).json({ success: false, code: 'invalid_value', error: 'Перевірте введені числа, дати й довжину тексту.' });
    }
    log.error(label, error);
    return res.status(500).json({ success: false, code: 'server_error', error: 'Не вдалося виконати дію. Спробуйте ще раз.' });
}

/** BEGIN / COMMIT / ROLLBACK around `work(client)`. */
async function inTransaction(pool, work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { SupplierError, badField, inTransaction, sendSupplierError };
