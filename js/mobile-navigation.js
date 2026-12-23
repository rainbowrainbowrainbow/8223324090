(() => {
    'use strict';
    const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    const path = location.pathname.replace(/\.html$/, '');
    const query = new URLSearchParams(location.search);
    const chat = window.CrmChatApp?.active;
    const launch = standalone && (query.get('source') === 'crm-app' ||
        (chat && path === '/chat' && query.get('source') === 'chat-app' && !query.has('channelId') && !query.has('panel')));
    // A cold CRM launch must not inherit a previous chat window's tab marker.
    if (standalone && query.get('source') === 'crm-app') {
        try { sessionStorage.removeItem('crm:chat-app'); } catch {}
    }
    let launched = false;
    let generation = 0;
    let current;
    let dialog;
    let trigger;
    let initialized = false;
    let installOffered = false;
    window.CrmMobile = {
        get enabled() { return current?.enabled === true; },
        get available() { return Boolean(current) && !(standalone && !current.enabled); },
        open
    };

    function element(tag, text, className) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function button(text, fn) {
        const node = element('button', text);
        node.type = 'button';
        node.addEventListener('click', fn);
        return node;
    }

    function link(text, href) {
        const node = element('a', text);
        node.href = href;
        return node;
    }

    function select(name, entries, value) {
        const node = element('select');
        node.id = node.name = name;
        for (const [key, text] of entries) node.add(new Option(text, key));
        node.value = value;
        return node;
    }

    function label(text, control) {
        const node = element('label', text);
        node.htmlFor = control.id;
        return node;
    }

    function status() {
        const node = element('p');
        node.setAttribute('role', 'status');
        return node;
    }

    async function request(suffix = '', body) {
        const response = await apiFetchWithAuthRetry('/api/mobile-navigation' + suffix, {
            method: body ? 'PUT' : 'GET', cache: 'no-store', headers: getAuthHeaders(Boolean(body)),
            body: body ? JSON.stringify(body) : undefined
        });
        if (!response.ok) throw new Error(String(response.status));
        return response.json();
    }

    function roleLabel(role) {
        return typeof ROLE_NAMES !== 'undefined' && ROLE_NAMES[role] || role;
    }

    async function editor(container) {
        const notice = status();
        notice.textContent = 'Завантажуємо налаштування…';
        container.replaceChildren(notice);
        try {
            const { policy, roles, staff } = await request('/policy');
            const form = element('form');
            form.method = 'post';
            form.setAttribute('aria-label', 'Доступ до мобільної CRM');
            const group = element('fieldset');
            group.append(element('legend', 'Доступ за роллю'));
            const checks = roles.slice().reverse().map(role => {
                const input = element('input');
                input.type = 'checkbox';
                input.id = 'mobile-' + role;
                input.name = role;
                input.checked = policy.roles.includes(role);
                const row = element('div', '', 'mobile-row');
                row.append(input, label(roleLabel(role), input));
                group.append(row);
                return input;
            });
            const employees = element('fieldset');
            employees.append(element('legend', 'Співробітники'),
                element('p', 'Персональне рішення має пріоритет над роллю. Щоб скасувати виняток, виберіть «За роллю».'));
            const search = element('input');
            search.type = 'search';
            search.id = search.name = 'mobile-search';
            employees.append(label('Пошук за іменем або роллю', search), search);
            const list = element('div', '', 'mobile-list');
            const overrides = staff.map(person => {
                const row = element('div');
                const mode = select('staff-' + person.id, [['', 'За роллю'], ['true', 'Дозволити'], ['false', 'Заборонити']],
                    String(policy.users[person.id] ?? ''));
                const title = (person.name || 'Акаунт') + ' · ' + roleLabel(person.role) + ' · №' + person.id;
                row.append(label(title, mode), mode);
                list.append(row);
                return { row, mode, id: person.id, title: title.toLowerCase() };
            });
            search.oninput = () => {
                for (const { row, title } of overrides) row.hidden = !title.includes(search.value.trim().toLowerCase());
            };
            employees.append(list);
            const save = element('button', 'Зберегти зміни', 'mobile-primary');
            save.type = 'submit';
            form.append(group, employees, save, notice);
            form.onsubmit = async event => {
                event.preventDefault();
                save.disabled = true;
                notice.textContent = 'Зберігаємо…';
                const users = {};
                for (const { id, mode } of overrides) if (mode.value) users[id] = mode.value === 'true';
                try {
                    const updated = await request('/policy', { revision: policy.revision, users,
                        roles: checks.filter(input => input.checked).map(input => input.name) });
                    policy.revision = updated.revision;
                    notice.textContent = 'Зміни збережено';
                } catch (error) {
                    notice.textContent = error.message === '409' ? 'Налаштування вже змінилися. Відкрийте їх повторно.'
                        : 'Не вдалося зберегти. Перевірте з’єднання та повторіть.';
                } finally { save.disabled = false; }
            };
            notice.textContent = '';
            container.replaceChildren(form);
        } catch {
            notice.textContent = 'Не вдалося завантажити налаштування.';
            container.append(button('Повторити', () => editor(container)));
        }
    }

    function storageKey(kind) { return 'crm:mobile:' + current.userId + ':' + kind; }
    function read(kind) {
        try { return localStorage.getItem(storageKey(kind)); } catch { return null; }
    }
    function write(kind, value) {
        try { localStorage.setItem(storageKey(kind), value); return true; } catch { return false; }
    }
    function starts(items) {
        const choices = new Map();
        if (canAccessPage('/chat')) choices.set('chat', ['Чати', '/chat?source=chat-app&view=inbox']);
        if (canAccessPage('/profile')) choices.set('myday', ['Мої задачі', '/profile?tab=myday&source=chat-app']);
        for (const item of items) {
            if (item.key === '/' || item.key === '/dashboard') choices.set(item.key, [item.label, item.href]);
        }
        const last = items.find(item => item.href === read('last'));
        choices.set('last', ['Останній відкритий розділ', last?.href || choices.get(read('last'))?.[1]]);
        return choices;
    }

    function returnToChat() {
        if (!standalone || chat || !canAccessPage('/chat')) return;
        // Keep deep links when the OS launched a notification in a full CRM window.
        if (path === '/chat' || (path === '/profile' && query.get('tab') === 'myday')) {
            const url = new URL(location.href);
            url.searchParams.set('source', 'chat-app');
            url.searchParams.set('view', 'inbox');
            location.replace(url.href);
        } else {
            location.replace('/chat?source=chat-app&view=inbox');
        }
    }

    function route(items) {
        if (!standalone) return;
        if (!current.enabled) {
            returnToChat();
            return;
        }
        if (launch && !launched && !query.has('view') && !query.has('pushTask') && !query.has('open')) {
            launched = true;
            const target = starts(items).get(read('start'))?.[1];
            if (target && target !== location.pathname + location.search && !(path === '/chat' && target.startsWith('/chat?'))) {
                location.replace(target);
                return;
            }
        }
        if (chat && path === '/profile') write('last', 'myday');
        else if (path === '/chat') write('last', 'chat');
        else {
            const found = items.find(item => item.href === path + location.search + location.hash)
                || items.find(item => item.key === path);
            if (found) write('last', found.href);
        }
    }

    function setup(box, items) {
        const form = element('form');
        form.method = 'post';
        const options = [['', 'Стандартний для іконки'], ...Array.from(starts(items), ([id, [name]]) => [id, name])];
        const pref = select('mobile-start', options, read('start') || '');
        const save = element('button', 'Зберегти вибір');
        save.type = 'submit';
        const note = status();
        form.append(label('Стартовий екран на цьому пристрої', pref), pref, save, note);
        form.onsubmit = event => {
            event.preventDefault();
            note.textContent = write('start', pref.value) ? 'Збережено' : 'Сховище браузера недоступне';
        };
        box.append(form);
        if (current.manage) {
            const panel = element('details');
            const area = element('div');
            panel.append(element('summary', 'Керування доступом'), area);
            panel.ontoggle = () => { if (panel.open && !area.childNodes.length) editor(area); };
            box.append(panel);
        }
    }

    function open() {
        if (!current) return;
        document.querySelector('#sidebarNav.open #sidebarMobileClose')?.click();
        dialog?.remove();
        dialog = element('dialog', '', 'mobile-workspace');
        dialog.setAttribute('aria-labelledby', 'mobile-title');
        const title = element('h1', 'Мобільний застосунок');
        title.id = 'mobile-title';
        const bar = element('div', '', 'mobile-row');
        const close = button('Закрити', () => dialog.close());
        close.autofocus = true;
        bar.append(title, close);
        dialog.append(bar);
        if (current.enabled) {
            setup(dialog, Sidebar.mobileItems());
        }
        if (!standalone) {
            dialog.append(link('Встановити чат', '/install'));
            if (current.enabled) {
                if (path !== '/profile') dialog.append(link('Встановити CRM', '/profile?install=crm'));
                else {
                    const help = element('p', 'На iPhone відкрийте цю сторінку в Safari → Поділитися → На початковий екран. На Android відкрийте меню браузера → Встановити застосунок.');
                    help.hidden = query.get('install') !== 'crm';
                    dialog.append(button('Встановити CRM', () => {
                        if (!window.CrmInstallHint?.promptInstall()) help.hidden = false;
                    }), help);
                }
            }
        }
        document.body.append(dialog);
        dialog.showModal();
    }

    const ICONS = {
        search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/>',
        bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/>',
        settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'
    };
    function iconButton(icon, name, fn) {
        const node = button('', fn);
        node.className = 'mobile-bar-icon';
        node.title = name;
        node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICONS[icon] + '</svg>';
        node.append(element('span', name, 'mobile-bar-name'));
        return node;
    }

    // The same search and notifications as in the ☰ menu, one tap away. js/alerts.js keeps #alertBadge up to date.
    function quickActions() {
        const actions = [];
        if (typeof openGlobalHeaderSearch === 'function') {
            actions.push(iconButton('search', 'Пошук', () => openGlobalHeaderSearch()));
        }
        if (typeof toggleAlertsPanel === 'function') {
            const bell = iconButton('bell', 'Сповіщення', event => toggleAlertsPanel(event));
            const badge = element('span', '', 'alert-badge');
            badge.id = 'alertBadge';
            badge.style.display = 'none';
            bell.append(badge);
            actions.push(bell);
        }
        return actions;
    }

    function accountName() {
        const user = AppState.currentUser;
        return user?.name || user?.displayName || user?.username || 'Event Genix';
    }

    let panel;
    function collapse() {
        window.CrmChatApp?.setMenuEnabled?.(false);
        panel?.remove();
        trigger?.setAttribute('aria-pressed', 'false');
        trigger?.setAttribute('aria-expanded', 'false');
    }

    function toggle() {
        if (panel?.isConnected) return collapse();
        if (!current?.enabled) return;
        panel = element('div', '', 'mobile-bar');
        panel.id = 'mobileBar';
        window.CrmChatApp.setMenuEnabled(true);
        const hamburger = document.getElementById('sidebarToggle');
        if (!hamburger) return collapse();
        const settings = iconButton('settings', 'Налаштування застосунку', open);
        settings.setAttribute('aria-haspopup', 'dialog');
        panel.append(hamburger, element('strong', accountName()), ...quickActions(), settings);
        document.querySelector('.header-content').after(panel);
        // The bar is rebuilt after every access check; the counter must not wait for the next poll.
        if (typeof _syncAlertBadge === 'function') _syncAlertBadge();
        if (!initialized) {
            Sidebar.init('#sidebarLinks');
            Sidebar.markShellReady();
            initialized = true;
        } else {
            Sidebar.render('#sidebarLinks');
            Sidebar.initUserCard();
        }
        trigger.setAttribute('aria-pressed', 'true');
        trigger.setAttribute('aria-expanded', 'true');
    }

    function clear() {
        collapse();
        current = null;
        trigger?.remove();
        // A session change closed the install window, not the person: offer it again.
        if (dialog?.open) installOffered = false;
        dialog?.close();
        dialog?.remove();
    }

    // Some pages (warehouse) sign the user in without the shared permission lifecycle, so it stays idle there.
    function signedInWithoutLifecycle() {
        return !standalone && typeof getPermissionLifecycle === 'function'
            && getPermissionLifecycle().status === 'idle' && Boolean(AppState.currentUser?.id);
    }

    function sessionReady() {
        return typeof getPermissionLifecycle === 'function'
            && (getPermissionLifecycle().status === 'ready' || signedInWithoutLifecycle());
    }

    async function refresh() {
        const run = ++generation;
        if (!sessionReady()) {
            clear();
            return;
        }
        try {
            const result = await request();
            if (run !== generation) return;
            if (!result.userId || String(result.userId) !== String(AppState.currentUser?.id)) return clear();
            if (current?.userId !== result.userId || current?.enabled !== result.enabled || current?.manage !== result.manage) clear();
            current = result;
            route(result.enabled ? Sidebar.mobileItems() : []);
            if (trigger?.isConnected || (standalone && !result.enabled)) return;
            if (chat) {
                trigger = button('CRM', toggle);
                trigger.className = 'mobile-launch';
                trigger.setAttribute('aria-controls', 'mobileBar');
                trigger.setAttribute('aria-expanded', 'false');
                trigger.setAttribute('aria-pressed', 'false');
                document.getElementById('chatAppNav')?.append(trigger);
            } else if (!installOffered && query.get('install') === 'crm' && path === '/profile' && result.enabled) {
                installOffered = true;
                open();
            }
        } catch {
            if (run === generation) {
                clear();
                if (launch) returnToChat();
            }
        }
    }
    window.addEventListener('permissions:lifecycle', refresh);
    window.addEventListener('sidebar:user-ready', () => {
        if (signedInWithoutLifecycle() && !current) refresh();
    });
    window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
    else refresh();
})();
