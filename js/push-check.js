/* «Перевірити сповіщення»: shows what push needs on this device, repairs the
 * subscription and sends a test push here only. Device facts come from js/push-client.js. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmPushCheck = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const MAIN_HOST = 'eventgenix.app';
    const SOUND_TEXT = 'Звук сповіщення вибирає телефон, у Genix його змінити не можна. '
        + 'Беззвучний режим і «Фокус» його вимикають. Власні звуки чату грають, лише поки чат відкрито.';
    const NOT_SHOWN_STEPS = [
        'Вимкніть «Фокус» або «Не турбувати».',
        'У налаштуваннях телефона відкрийте «Сповіщення», знайдіть іконку чату й дозвольте сповіщення та звуки.',
        'Надішліть тест ще раз і одразу заблокуйте екран.'
    ];
    const TEST_FAILURES = {
        server_not_ready: 'Сервер зараз не надсилає сповіщення. Повідомте адміністратора.',
        not_saved: 'Цей пристрій не збережено на сервері. Підключіть його знову.',
        subscription_gone: 'Підписка цього пристрою вже не діє. Підключіть його знову.',
        key_rejected: 'Сервіс сповіщень не прийняв ключ сервера. Підключіть пристрій знову, а якщо не допоможе, повідомте адміністратора.',
        provider_busy: 'Сервіс сповіщень просить зачекати. Спробуйте за кілька хвилин.',
        provider_unavailable: 'Сервіс сповіщень не відповів. Спробуйте за кілька хвилин.',
        rejected: 'Сервіс сповіщень відхилив тест. Повідомте адміністратора.'
    };

    function testFailureText(result) {
        if (result && result.step === 'rate_limited') {
            const seconds = Math.max(1, Number(result.retryAfterSeconds) || 1);
            return seconds < 60
                ? `Забагато тестів. Спробуйте за ${seconds} с.`
                : `Забагато тестів. Спробуйте за ${Math.ceil(seconds / 60)} хв.`;
        }
        return TEST_FAILURES[result && result.step] || TEST_FAILURES.rejected;
    }

    /** Device facts to rows and the one next step: 'icon', 'settings', 'enable', 'reconnect', 'server', 'unsupported' or 'test'. */
    function describeDevice(facts) {
        const connected = facts.subscribed && facts.saved && facts.keyMatches;
        const rows = [
            {
                label: 'Відкрито',
                value: facts.standalone ? 'з іконки на екрані' : 'у браузері',
                state: facts.ios && !facts.standalone ? 'bad' : 'ok'
            },
            {
                label: 'Адреса',
                value: facts.host,
                state: facts.host === MAIN_HOST ? 'ok' : 'warn',
                note: facts.host === MAIN_HOST ? '' : `Основна адреса: ${MAIN_HOST}. Іконку й дозвіл треба зробити саме там.`
            },
            {
                label: 'Дозвіл',
                value: { granted: 'надано', denied: 'заборонено', default: 'ще не надано' }[facts.permission] || 'недоступний',
                state: facts.permission === 'granted' ? 'ok' : 'bad'
            },
            {
                label: 'Цей пристрій на сервері',
                value: facts.subscribed && facts.saved ? 'збережено' : 'не збережено',
                state: facts.subscribed && facts.saved ? 'ok' : 'bad'
            },
            {
                label: 'Ключ сервера',
                value: !facts.serverReady ? 'сервер не готовий'
                    : !facts.subscribed ? 'ще не перевірено'
                        : facts.keyMatches ? 'збігається' : 'змінився',
                state: facts.serverReady && facts.keyMatches ? 'ok' : facts.serverReady && !facts.subscribed ? 'warn' : 'bad'
            }
        ];
        let next = 'test';
        if (facts.ios && !facts.standalone) next = 'icon';
        else if (!facts.supported) next = 'unsupported';
        else if (facts.permission === 'denied') next = 'settings';
        else if (!facts.serverReady) next = 'server';
        else if (facts.permission !== 'granted') next = 'enable';
        else if (!connected) next = 'reconnect';
        return { rows, next };
    }

    const NEXT_TEXT = {
        icon: 'На iPhone сповіщення працюють лише з іконки. Додайте чат на екран «Додому» і відкрийте його звідти.',
        unsupported: 'Цей браузер не підтримує сповіщення. Оновіть телефон або відкрийте чат в іншому браузері.',
        settings: 'Сповіщення заборонено. Дозвольте їх у налаштуваннях телефона або браузера й перевірте ще раз.',
        server: TEST_FAILURES.server_not_ready,
        enable: 'Залишилося дозволити сповіщення на цьому пристрої.',
        reconnect: 'Дозвіл є, але пристрій не підключено. Підключіть його знову.',
        test: 'Усе готово. Надішліть тест на цей пристрій.'
    };

    function describeAdminStatus(status) {
        const problem = {
            key_pair_mismatch: 'ключі не складають пару',
            bad_keys: 'ключі записано неправильно',
            library_missing: 'не встановлено бібліотеку сповіщень'
        }[status.problem];
        const devices = status.users.reduce((sum, user) => sum + user.devices, 0);
        return {
            rows: [
                {
                    label: 'Ключі сповіщень',
                    value: status.temporaryKeys ? 'тимчасові, підписки зникають після перезапуску' : problem || 'постійні',
                    state: status.temporaryKeys || problem ? 'bad' : 'ok'
                },
                {
                    label: 'Надсилання',
                    value: status.ready ? 'готове' : 'не працює',
                    state: status.ready ? 'ok' : 'bad'
                },
                { label: 'Підключено пристроїв', value: String(devices), state: devices ? 'ok' : 'warn' }
            ],
            users: status.users
        };
    }

    const pure = { describeDevice, describeAdminStatus, testFailureText, NEXT_TEXT, SOUND_TEXT };
    if (typeof document === 'undefined') return pure;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function button(text, onClick, primary) {
        const node = el('button', `pwa-hint__btn${primary ? ' pwa-hint__btn--primary' : ''}`, text);
        node.type = 'button';
        node.addEventListener('click', onClick);
        return node;
    }

    const STATE_TEXT = { ok: 'Добре', warn: 'Увага', bad: 'Проблема' };

    function rowList(rows) {
        const list = el('ul', 'push-check__rows');
        rows.forEach((row) => {
            const item = el('li', `push-check__row push-check__row--${row.state}`);
            const mark = el('span', 'push-check__mark', row.state === 'ok' ? '✓' : '!');
            mark.setAttribute('role', 'img');
            mark.setAttribute('aria-label', STATE_TEXT[row.state]);
            const value = el('span', 'push-check__value', row.value);
            item.append(mark, el('span', 'push-check__label', row.label), value);
            if (row.note) item.append(el('span', 'push-check__note', row.note));
            list.append(item);
        });
        return list;
    }

    function canSeeAdminStatus() {
        const user = global.AppState && global.AppState.currentUser;
        return typeof global.resolveCapability === 'function'
            && global.resolveCapability(user, 'manage_settings', { type: 'action' }).allowed === true;
    }

    function open() {
        if (document.getElementById('pushCheckDialog')) return;
        const dialog = el('dialog', 'push-check');
        dialog.id = 'pushCheckDialog';
        dialog.setAttribute('aria-labelledby', 'pushCheckTitle');
        const title = el('h2', 'push-check__title', 'Перевірити сповіщення');
        title.id = 'pushCheckTitle';
        const device = el('div', 'push-check__device');
        const message = el('p', 'push-check__message');
        message.setAttribute('role', 'status');
        const actions = el('div', 'push-check__actions');
        const admin = el('section', 'push-check__admin');
        admin.hidden = true;
        const footer = el('div', 'push-check__actions');
        footer.append(button('Закрити', () => dialog.close()));
        dialog.append(title, device, message, actions, el('p', 'push-check__sound', SOUND_TEXT), admin, footer);
        dialog.addEventListener('close', () => dialog.remove());
        document.body.append(dialog);

        function show(text, ...buttons) {
            message.textContent = text;
            actions.replaceChildren(...buttons);
        }

        const retry = () => button('Перевірити ще раз', () => { void check(); });
        const testButton = () => button('Надіслати тест', () => { void test(); }, true);

        async function check() {
            show('Перевіряємо…');
            let facts;
            try {
                facts = await global.CrmPush.checkDevice();
            } catch (err) {
                device.replaceChildren();
                show('Не вдалося перевірити. Перевірте інтернет і спробуйте ще раз.', retry());
                return;
            }
            const { rows, next } = describeDevice(facts);
            device.replaceChildren(rowList(rows));
            if (next === 'test') show(NEXT_TEXT.test, testButton());
            else if (next === 'enable') show(NEXT_TEXT.enable, button('Увімкнути', () => { void connect(); }, true));
            else if (next === 'reconnect') show(NEXT_TEXT.reconnect, button('Підключити знову', () => { void connect(); }, true));
            else show(NEXT_TEXT[next], retry());
        }

        async function connect(options) {
            actions.replaceChildren();
            message.textContent = 'Підключаємо…';
            const ok = await global.CrmPush.enable(options);
            await check();
            if (!ok) message.textContent = `Не вдалося підключити. ${message.textContent}`;
        }

        async function test() {
            show('Надсилаємо…');
            let result;
            try {
                result = await global.CrmPush.sendTest();
            } catch (err) {
                show('Сервер не відповів. Перевірте інтернет і спробуйте ще раз.', testButton());
                return;
            }
            if (!result.accepted) {
                const canReconnect = ['not_saved', 'subscription_gone', 'key_rejected'].includes(result.step);
                show(testFailureText(result), canReconnect
                    ? button('Підключити знову', () => { void connect({ renew: true }); }, true) : testButton());
                return;
            }
            show('Сервіс сповіщень прийняв тест. Чи з’явилося сповіщення на телефоні?',
                button('Так', () => show('Сповіщення працюють на цьому пристрої.', testButton()), true),
                button('Ні', notShown));
        }

        function notShown() {
            show('Тест прийнято, але телефон його не показав. Спробуйте так:', testButton());
            const steps = el('ol', 'push-check__steps');
            NOT_SHOWN_STEPS.forEach((step) => steps.append(el('li', '', step)));
            actions.prepend(steps);
        }

        async function loadAdmin() {
            if (!canSeeAdminStatus()) return;
            admin.hidden = false;
            admin.append(el('h3', 'push-check__subtitle', 'Для адміністратора'));
            try {
                const { rows, users } = describeAdminStatus(await global.CrmPush.getAdminStatus());
                admin.append(rowList(rows));
                if (!users.length) return;
                const details = el('details', 'push-check__users');
                details.append(el('summary', '', 'Пристрої за користувачами'));
                const list = el('ul');
                users.forEach((user) => list.append(el('li', '', `${user.name}: ${user.devices}`)));
                details.append(list);
                admin.append(details);
            } catch (err) {
                admin.append(el('p', 'push-check__note', 'Не вдалося завантажити стан сервера.'));
            }
        }

        dialog.showModal();
        void check();
        void loadAdmin();
    }

    return Object.freeze({ ...pure, open });
}));
