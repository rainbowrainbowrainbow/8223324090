'use strict';

(() => {
    const date = document.getElementById('queueDate');
    const status = document.getElementById('queueStatus');
    const list = document.getElementById('queueList');
    let requestNumber = 0;
    let canEdit = false;
    let canMarkReady = false;
    let previous = null;

    // Use only the rooms, times and menu lines already visible to this kitchen.
    function announceChanges(servings) {
        const next = servings.map(row => ({ key: JSON.stringify([row.room, row.time, row.items]),
            label: (row.room || 'Без кімнати') + ' о ' + row.time }));
        if (previous && previous.date === date.value && !canEdit) {
            const remaining = next.slice();
            const removed = previous.rows.filter(item => {
                const i = remaining.findIndex(current => current.key === item.key);
                if (i < 0) return true;
                remaining.splice(i, 1);
                return false;
            });
            const notice = document.getElementById('queueChange');
            if (notice && (remaining.length || removed.length)) {
                notice.textContent = [
                    removed.length ? 'Знято з черги — ' + removed.map(item => item.label).join(', ') : '',
                    remaining.length ? 'Додано до черги — ' + remaining.map(item => item.label).join(', ') : ''
                ].filter(Boolean).join('. ');
                notice.hidden = false;
            }
        }
        previous = { date: date.value, rows: next };
    }

    function element(tag, text, className) {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    async function request(path, options = {}) {
        const headers = getAuthHeaders(Boolean(options.body));
        headers['X-Business-Context'] = 'event_genix';
        headers['X-Business-Scope'] = 'single';
        const response = await apiFetchWithAuthRetry('/api/kitchen-queue' + path, { ...options, headers, cache: 'no-store' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Не вдалося виконати дію.');
        return data;
    }

    function editor(serving) {
        const form = element('form', undefined, 'queue-edit');
        const label = element('label', 'Новий час видачі');
        const input = element('input');
        input.type = 'time';
        input.value = serving.time;
        input.required = true;
        label.append(input);
        const button = element('button', 'Зберегти час');
        button.type = 'submit';
        form.append(label, button);
        form.addEventListener('submit', async event => {
            event.preventDefault();
            if (!input.value || input.value === serving.time) return;
            button.disabled = input.disabled = true;
            try {
                await request('/' + encodeURIComponent(serving.bookingId) + '?businessContext=event_genix', {
                    method: 'PATCH',
                    body: JSON.stringify({ from: serving.time, to: input.value, version: serving.version })
                });
                await load();
            } catch (error) {
                status.textContent = error.message;
            } finally {
                button.disabled = input.disabled = false;
            }
        });
        return form;
    }

    function today() {
        return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    }

    // «Готово» is one state for this page and the event cards in the chat.
    function readyMark(serving) {
        const box = element('div', undefined, 'queue-ready');
        if (serving.readyAt) {
            box.append(element('span', '✓ Готово о ' + new Date(serving.readyAt).toLocaleTimeString('uk-UA', {
                timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit'
            }), 'queue-ready-at'));
        }
        if (canMarkReady) {
            const button = element('button', serving.readyAt ? 'Ще не готово' : 'Готово', serving.readyAt ? '' : 'is-primary');
            button.type = 'button';
            button.dataset.ready = serving.key;
            button.setAttribute('aria-label', button.textContent + ': видача ' + serving.time + ', ' + (serving.room || 'кімнату не вказано'));
            button.addEventListener('click', async () => {
                button.disabled = true;
                button.textContent = 'Зберігаю…';
                try {
                    await request('/ready?businessContext=event_genix', {
                        method: 'PUT', body: JSON.stringify({ date: date.value, key: serving.key, ready: !serving.readyAt })
                    });
                    await load();
                    list.querySelector('[data-ready="' + serving.key + '"]')?.focus({ preventScroll: true });
                } catch (error) {
                    status.textContent = error.message === 'Failed to fetch' ? 'Не збереглось. Спробуйте ще раз.' : error.message;
                    button.disabled = false;
                    button.textContent = serving.readyAt ? 'Ще не готово' : 'Готово';
                }
            });
            box.append(button);
        }
        return box;
    }

    function servingRow(serving) {
        const row = element('li', undefined, 'queue-serving');
        const time = element('time', serving.time, 'queue-time');
        time.dateTime = serving.time;
        const items = element('ul', undefined, 'queue-items');
        for (const item of serving.items) {
            items.append(element('li', [item.title, '×', String(item.quantity).replace('.', ','), item.servingUnit].filter(Boolean).join(' ')));
        }
        row.append(time, element('strong', serving.room || 'Кімнату не вказано'), items);
        if (serving.readyAt || canMarkReady) row.append(readyMark(serving));
        if (canEdit) row.append(editor(serving));
        return row;
    }

    async function load() {
        if (!date.value) return;
        const sequence = ++requestNumber;
        try {
            const data = await request('?businessContext=event_genix&date=' + encodeURIComponent(date.value));
            if (sequence !== requestNumber) return;
            canEdit = data.canEdit;
            canMarkReady = data.canMarkReady === true && date.value === today();
            announceChanges(data.servings);
            list.replaceChildren(...data.servings.map(servingRow));
            status.textContent = data.servings.length ? '' : 'На цю дату видач немає.';
            status.classList.toggle('queue-status--empty', !data.servings.length);
        } catch (error) {
            if (sequence !== requestNumber) return;
            list.replaceChildren();
            status.classList.remove('queue-status--empty');
            status.textContent = error.message;
        }
    }

    async function init() {
        try {
            const user = await apiVerifyToken();
            if (!user) {
                if (handleTransientAuthSessionBootstrap({ containerId: 'main-content' })) return;
                rememberAuthReturnRoute('kitchen-queue-login');
                window.location.assign('/');
                return;
            }
            AppState.currentUser = user;
            await hydrateBusinessOperatingProfile(user);
            if (!(await hydrateActionPermissions(user))) {
                showAuthenticatedPageShell({ markRuntimeReady: false });
                renderPermissionBootstrapError({ containerId: 'main-content', retry: () => window.location.reload() });
                return;
            }
            if (!enforceCurrentPageAccess(user)) return;
            showAuthenticatedPageShell();
        } catch (error) {
            if (handleTransientAuthSessionBootstrap({ error, containerId: 'main-content' })) return;
            showAuthenticatedPageShell({ markRuntimeReady: false });
            status.textContent = 'Не вдалося відкрити чергу. Оновіть сторінку.';
            return;
        }
        date.value = new URLSearchParams(window.location.search).get('date') || '';
        if (!date.value) {
            date.value = today();
        }
        date.addEventListener('change', () => {
            const url = new URL(window.location.href);
            if (date.value) url.searchParams.set('date', date.value);
            else url.searchParams.delete('date');
            history.replaceState(history.state, '', url);
            previous = null;
            document.getElementById('queueChange').hidden = true;
            list.replaceChildren();
            void load();
        });
        document.getElementById('queueRefresh').addEventListener('click', load);
        setInterval(() => { if (!canEdit && !document.hidden) void load(); }, 15000);
        void load();
    }

    document.addEventListener('DOMContentLoaded', init, { once: true });
})();
