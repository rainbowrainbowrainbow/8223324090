(function initTaskModePolicy() {
    'use strict';

    const TASK_MODES = Object.freeze(['work', 'personal', 'private', 'system']);
    const PERSONAL_MODES = Object.freeze(['personal', 'private']);
    const LEGACY_PERSONAL_MODE = 'me_only';
    const LEGACY_PERSONAL_CATEGORY = 'personal';
    const DEFAULT_TASK_MODE = 'work';

    function normalizeToken(value) {
        return String(value ?? '').replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '').toLowerCase();
    }

    function normalizeExplicitTaskMode(value) {
        const mode = normalizeToken(value);
        if (mode === LEGACY_PERSONAL_MODE) return 'personal';
        return TASK_MODES.includes(mode) ? mode : null;
    }

    function effectiveTaskMode(task) {
        const explicit = normalizeExplicitTaskMode(task?.taskMode ?? task?.task_mode ?? task?.mode);
        if (explicit) return explicit;
        // This category was historically used as a personal marker. It only fills a missing mode.
        const category = normalizeToken(task?.category ?? task?.taskCategory ?? task?.task_category);
        return category === LEGACY_PERSONAL_CATEGORY ? 'personal' : DEFAULT_TASK_MODE;
    }

    function isPersonalTask(task) {
        return PERSONAL_MODES.includes(effectiveTaskMode(task));
    }

    const policy = Object.freeze({
        TASK_MODES, PERSONAL_MODES, LEGACY_PERSONAL_MODE, LEGACY_PERSONAL_CATEGORY, DEFAULT_TASK_MODE,
        normalizeExplicitTaskMode, effectiveTaskMode, isPersonalTask
    });
    if (typeof module === 'object' && module.exports) module.exports = policy;
    else window.TaskModePolicy = policy;
})();
