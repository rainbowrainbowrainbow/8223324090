/**
 * The colour and icon choice of one category, for «Продукти → Категорії» (decision 38).
 *
 * The page keeps the draft { key, icon, color, group } and saves it; this file draws the
 * choice and writes the picks into the draft. A null icon or colour means the default look.
 */
(() => {
    'use strict';

    const look = () => window.CategoryLook;
    const ALL = '';

    function option(type, key, name, checked, disabled, content) {
        return `<label class="category-look-${type}" title="${escapeHtml(name)}">
            <input type="radio" name="category-look-${type}" value="${key}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
            ${content}<span class="category-look-sr">${escapeHtml(name)}</span></label>`;
    }

    function preview(category, icon) {
        const drawing = look().drawing(icon);
        return `<div class="category-look-card"><span class="category-chip">${drawing}</span><span>12:00–13:00</span><strong>${escapeHtml(category.name)}</strong></div>
            <div class="category-look-tile"><span class="category-chip">${drawing}</span></div>`;
    }

    // Colour, checked options, visible group and preview: everything that follows the draft.
    function sync(editor, category, draft) {
        const { icon, color } = look().resolveLook(category.key, draft);
        editor.className = `category-look-editor ${look().colorClass(color)}`;
        editor.querySelectorAll('[name="category-look-icon"]').forEach(input => {
            input.checked = input.value === icon;
            const group = look().iconGroups.find(item => item.icons.some(entry => entry.key === input.value));
            input.closest('label').hidden = Boolean(draft.group) && group.name !== draft.group;
        });
        editor.querySelectorAll('[name="category-look-color"]').forEach(input => { input.checked = input.value === color; });
        editor.querySelectorAll('[data-look-group]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.lookGroup === (draft.group || ALL)));
        });
        editor.querySelector('.category-look-preview').innerHTML = preview(category, icon);
    }

    function create(category, draft, { locked = false } = {}) {
        const editor = document.createElement('div');
        editor.setAttribute('role', 'group');
        editor.setAttribute('aria-label', `Вигляд категорії «${category.name}»`);
        const disabled = locked ? 'disabled' : '';
        const groups = [ALL, ...look().iconGroups.map(group => group.name)];
        editor.innerHTML = `
            <fieldset><legend>Колір</legend><div class="category-look-colors">${look().colors.map(color => (
                option('color', color.key, color.name, false, locked, `<span class="category-look-swatch ${look().colorClass(color.key)}"></span>`)
            )).join('')}</div></fieldset>
            <fieldset><legend>Значок</legend>
                <div class="category-look-groups" role="group" aria-label="Групи значків">${groups.map(name => (
                    `<button type="button" data-look-group="${escapeHtml(name)}">${escapeHtml(name || 'Усі')}</button>`
                )).join('')}</div>
                <div class="category-look-icons">${look().iconGroups.flatMap(group => group.icons).map(icon => (
                    option('icon', icon.key, icon.name, false, locked, `<span class="category-chip">${look().drawing(icon.key)}</span>`)
                )).join('')}</div></fieldset>
            <div class="category-look-preview-title">Так це побачать на таймлайні</div>
            <div class="category-look-preview" aria-hidden="true"></div>
            <div class="category-look-buttons">
                <button type="button" class="btn-page-primary" data-category-action="look-save" ${disabled}>Зберегти вигляд</button>
                <button type="button" class="btn-page-secondary" data-category-action="look-cancel" ${disabled}>Скасувати</button>
                <button type="button" class="btn-page-secondary" data-look-default ${disabled}>Стандартний вигляд</button>
            </div>`;
        editor.addEventListener('change', event => {
            if (event.target.name === 'category-look-icon') draft.icon = event.target.value;
            else if (event.target.name === 'category-look-color') draft.color = event.target.value;
            else return;
            sync(editor, category, draft);
        });
        editor.addEventListener('click', event => {
            const group = event.target.closest('[data-look-group]');
            if (group) draft.group = group.dataset.lookGroup;
            else if (event.target.closest('[data-look-default]')) Object.assign(draft, { icon: null, color: null });
            else return;
            sync(editor, category, draft);
        });
        sync(editor, category, draft);
        return editor;
    }

    window.CategoryLookPicker = Object.freeze({ create });
})();
