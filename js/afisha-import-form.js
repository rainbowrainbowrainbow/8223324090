/* Shared Afisha schedule preview and save flow. */
(function () {
    'use strict';

    const eventNouns = { one: 'захід', few: 'заходи', many: 'заходів', other: 'заходу' };
    const pluralRules = new Intl.PluralRules('uk');

    function bind(form, { request, onSaved, onBusy }) {
        const date = form.elements.importDate;
        const month = form.elements.importMonth;
        const text = form.elements.importText;
        const action = form.querySelector('[data-import-action]');
        const status = form.querySelector('[data-import-status]');
        const list = form.querySelector('[data-import-preview]');
        const fields = [date, month, text].filter(Boolean);
        let preview = null;
        let busy = false;
        const timeFields = () => [...list.querySelectorAll('input[type="time"]')];

        function clearPreview() {
            preview = null;
            list.replaceChildren();
            list.hidden = true;
        }

        function syncAction() {
            action.disabled = !text.value.trim() || timeFields().some(input => !input.value);
            action.textContent = preview
                ? (preview.promotionCount ? 'Зберегти імпорт' : `Додати ${preview.count} ${eventNouns[pluralRules.select(preview.count)]}`)
                : 'Перевірити розклад';
        }

        async function submit() {
            if (busy || action.disabled) return;
            const previous = preview;
            const commit = Boolean(previous);
            const draft = commit ? { ...previous.draft, times: timeFields().map(input => input.value) } : {
                month: month?.value || date?.value.slice(0, 7),
                ...(date ? { date: date.value } : {}),
                text: text.value
            };
            busy = true;
            action.setAttribute('aria-disabled', 'true');
            for (const field of [...fields, ...timeFields()]) field.readOnly = true;
            onBusy?.(true);
            status.textContent = commit ? 'Додаємо події…' : 'Перевіряємо розклад…';
            try {
                const result = await request({ ...draft, commit });
                if (commit) {
                    text.value = '';
                    clearPreview();
                    status.textContent = `Додано подій: ${result.created}. Акцій: ${result.promotionsCreated || 0}. Пропущено дублікатів: ${result.skipped}.`;
                    await onSaved?.(result, previous.dates);
                    return;
                }
                const promotions = result.promotions || [];
                list.replaceChildren(...result.items.map(item => {
                    const row = document.createElement('li');
                    const time = document.createElement('input');
                    time.type = 'time';
                    time.value = item.time;
                    time.required = true;
                    time.setAttribute('aria-label', `Час: ${item.date} · ${item.title}`);
                    row.append(`${item.date} · `, time, ` · ${item.title} · ${item.duration} хв`);
                    if (!time.value) row.append(' · Уточніть час');
                    return row;
                }), ...promotions.map(item => {
                    const row = document.createElement('li');
                    row.textContent = `${item.starts_on} — ${item.ends_on} · ${item.title} · Акція`;
                    return row;
                }));
                list.hidden = false;
                preview = { draft, count: result.items.length, promotionCount: promotions.length,
                    dates: [...new Set(result.items.map(item => item.date))] };
                status.textContent = `Подій у списку: ${result.items.length}. Акцій: ${promotions.length}.${result.repeated ? ` Повторів у тексті: ${result.repeated}.` : ''} Наявні дублікати буде пропущено.`;
                if (timeFields().some(input => !input.value)) status.textContent += ' Уточніть пропущений або нерозбірливий час.';
            } catch (error) {
                status.textContent = error.message;
            } finally {
                for (const field of [...fields, ...timeFields()]) field.readOnly = false;
                busy = false;
                action.removeAttribute('aria-disabled');
                syncAction();
                onBusy?.(false);
            }
        }

        form.addEventListener('input', event => {
            if (busy) return;
            if (list.contains(event.target)) {
                syncAction();
                return;
            }
            clearPreview();
            syncAction();
            const hint = action.disabled ? '' : 'Перевірте дати й час перед додаванням.';
            if (status.textContent !== hint) status.textContent = hint;
        });
        form.addEventListener('submit', event => {
            event.preventDefault();
            submit();
        });
        syncAction();
    }

    window.AfishaImportForm = { bind };
})();
