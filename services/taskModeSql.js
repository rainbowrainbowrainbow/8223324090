'use strict';

const {
    TASK_MODES, PERSONAL_MODES, LEGACY_PERSONAL_MODE, LEGACY_PERSONAL_CATEGORY, DEFAULT_TASK_MODE
} = require('../js/task-mode-policy');

const literals = values => values.map(value => `'${value}'`).join(', ');

function effectiveTaskModeSql(alias = 't') {
    if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid task SQL alias');
    const normalize = column => `LOWER(BTRIM(COALESCE(${alias}.${column}, ''), E' \\t\\n\\r\\f\\013'))`;
    const mode = normalize('task_mode');
    return `(CASE
        WHEN ${mode} IN (${literals(TASK_MODES)}) THEN ${mode}
        WHEN ${mode} = '${LEGACY_PERSONAL_MODE}' OR ${normalize('category')} = '${LEGACY_PERSONAL_CATEGORY}' THEN 'personal'
        ELSE '${DEFAULT_TASK_MODE}'
    END)`;
}

function taskIsPersonalSql(alias = 't') {
    return `(${effectiveTaskModeSql(alias)} IN (${literals(PERSONAL_MODES)}))`;
}

module.exports = { effectiveTaskModeSql, taskIsPersonalSql };
