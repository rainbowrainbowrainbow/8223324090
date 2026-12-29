'use strict';

// Puts one synthetic row into each named table, for tests that only ask "who can read or change it".
// Links to other tables are not checked while the rows go in. Disposable databases only.
const LABEL = /name|title|descr|text|content|note|message|body|subject|comment|summary|address|question|answer/;

function syntheticValue(column, mark, checks) {
    const { name, type, limit } = column;
    if (name === 'id' && /char|text/.test(type)) return '1';
    if (/char|text/.test(type)) {
        const check = checks.find(text => new RegExp(`\\b${name}\\b`).test(text) && /ANY|=/.test(text));
        const allowed = check?.match(new RegExp(`\\b${name}\\b[^']*'([^']+)'`));
        const value = allowed ? allowed[1] : LABEL.test(name) ? `${mark} ${name}` : name;
        return limit ? value.slice(0, limit) : value;
    }
    if (/int|numeric|double|real/.test(type)) return 1;
    if (/timestamp|date/.test(type)) return new Date();
    if (/^time/.test(type)) return '12:00';
    if (type === 'boolean') return true;
    if (/json|ARRAY/.test(type)) return '{}';
    if (type === 'uuid') return '00000000-0000-4000-8000-000000000001';
    return null;
}

/** `tables`: { table: overrides }. Returns { table: inserted row }. */
async function insertSyntheticRows(db, tables, mark) {
    const client = await db.connect();
    const rows = {};
    try {
        await client.query('SET session_replication_role = replica');
        for (const [table, overrides] of Object.entries(tables)) {
            const { rows: columns } = await client.query(`SELECT column_name AS name, data_type AS type,
                    character_maximum_length AS limit, is_nullable = 'YES' AS nullable, column_default IS NOT NULL AS filled,
                    (is_identity = 'YES' OR is_generated = 'ALWAYS') AS generated
                FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table]);
            if (!columns.length) throw new Error(`No table ${table}`);
            const { rows: checks } = await client.query(`SELECT pg_get_constraintdef(oid) AS text FROM pg_constraint
                WHERE contype = 'c' AND conrelid = $1::regclass`, [table]);
            const values = {};
            for (const column of columns) {
                if (column.generated || column.filled) continue;
                if (column.nullable && !(LABEL.test(column.name) && /char|text/.test(column.type))) continue;
                values[column.name] = syntheticValue(column, mark, checks.map(row => row.text));
            }
            Object.assign(values, overrides);
            const names = Object.keys(values);
            try {
                rows[table] = (await client.query(`INSERT INTO ${table} (${names.map(name => `"${name}"`).join(', ')})
                    VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING *`, Object.values(values))).rows[0];
            } catch (error) {
                throw new Error(`Synthetic row for ${table}: ${error.message}`);
            }
        }
    } finally {
        await client.query('SET session_replication_role = DEFAULT');
        client.release();
    }
    return rows;
}

module.exports = { insertSyntheticRows };
