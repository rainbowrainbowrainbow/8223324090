/* «Перевірити сповіщення»: shows what push needs on this device, repairs the
 * subscription and sends a test push here only. Device facts come from js/push-client.js. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmPushCheck = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    // A buyer's separate copy has its own address; whatever is open now is the right one.
    const MAIN_HOST = global.CrmCompany?.separateCopy === true ? global.location.host : 'eventgenix.app';
    const SOUND_TEXT = 'Звук і гучність сповіщення задає сам телефон, CRM змінити їх не може. '
        + 'Власні звуки CRM грають, лише поки вона відкрита на екрані.';
    const LIMITS_TEXT = 'Сторінка бачить лише дозвіл сайту, підписку й те, що сервіс сповіщень прийняв тест. '
        + 'Чи телефон показав вікно, чи був звук, чи заважає батарея або блокування екрана, вона дізнатися не може, тому питаємо вас.';
    const ANDROID_TEST_DELAY_S = 5;

    /** 'samsung', 'xiaomi', 'pixel' or '' when the browser does not name the phone. */
    function phoneBrand(facts) {
        const text = `${facts.model || ''} ${facts.userAgent || ''}`;
        if (/SamsungBrowser|\bSM-[A-Z]\d|\bSamsung\b|\bGalaxy\b/i.test(text)) return 'samsung';
        if (/MiuiBrowser|Xiaomi|Redmi|POCO|\bMi \d|\bM2\d{3}[A-Z]|\b2[1-9]\d{3,6}[A-Z][A-Z0-9]+\b/i.test(text)) return 'xiaomi';
        if (/\bPixel\b/i.test(text)) return 'pixel';
        return '';
    }

    function browserName(facts) {
        const agent = String(facts.userAgent || '');
        if (/SamsungBrowser/i.test(agent)) return 'Samsung Internet';
        if (/Firefox/i.test(agent)) return 'Firefox';
        if (/EdgA?\//i.test(agent)) return 'Edge';
        if (/OPR\//i.test(agent)) return 'Opera';
        return 'Chrome';
    }

    /** Where the phone keeps the notification switches of this CRM: the installed app or the browser. */
    function notificationPath(facts) {
        return facts.standalone
            ? 'Налаштування → Застосунки → Event Genix (або «Genix Чат») → Сповіщення → категорія сповіщень сайту. Якщо такого застосунку в списку немає, відкрийте там Chrome.'
            : `Налаштування → Застосунки → ${browserName(facts)} → Сповіщення → категорія сайту ${facts.host || MAIN_HOST}.`;
    }

    const BRAND_NAMES = { samsung: 'Samsung', xiaomi: 'Xiaomi, Redmi, POCO', pixel: 'Pixel' };

    // One cause: what is off, the steps common to every phone, and the names each brand uses.
    const CAUSES = {
        popup: {
            title: 'Телефон не показує спливаючі вікна для CRM',
            steps: (facts) => [
                `Відкрийте: ${notificationPath(facts)}`,
                'Увімкніть «Спливаючі сповіщення» або «Показувати на екрані».',
                'Там само перевірте, що звук увімкнено.'
            ],
            brands: {
                samsung: 'перемикач «Показувати як спливаюче». Якщо категорій не видно: Налаштування → Сповіщення → Додаткові налаштування → увімкніть «Керування категоріями сповіщень».',
                xiaomi: 'перемикач «Плаваючі сповіщення» («Спливаючі сповіщення»).',
                pixel: 'категорія має бути «За умовчанням», а перемикач «Показувати на екрані» увімкнено.'
            }
        },
        category: {
            title: 'Категорію сповіщень CRM переведено в тихий режим',
            steps: (facts) => [
                `Відкрийте: ${notificationPath(facts)}`,
                'Замість «Тихо» або «Без звуку й спливання» виберіть режим зі звуком.',
                'Увімкніть «Спливаючі сповіщення» або «Показувати на екрані» і виберіть звук.'
            ],
            brands: {
                samsung: 'замість «Без звуку» виберіть «Сповіщення зі звуком», потім «Показувати як спливаюче».',
                xiaomi: 'увімкніть «Дозволити звук» і «Плаваючі сповіщення».',
                pixel: 'замість «Без звуку» виберіть «За умовчанням», потім «Показувати на екрані».'
            }
        },
        lock: {
            title: 'Сповіщення приховано на заблокованому екрані',
            steps: (facts) => [
                'Відкрийте: Налаштування → Сповіщення → Сповіщення на заблокованому екрані, і дозвольте їх показувати.',
                `Потім перевірте пункт «Екран блокування» для CRM: ${notificationPath(facts)}`
            ],
            brands: {
                samsung: 'Налаштування → Сповіщення → «Сповіщення на екрані блокування».',
                xiaomi: 'у сповіщеннях застосунку увімкніть «На екрані блокування».',
                pixel: 'Налаштування → Сповіщення → «Сповіщення на заблокованому екрані» → «Показувати всі».'
            }
        },
        battery: {
            title: 'Економія заряду зупиняє CRM у фоні',
            steps: (facts) => [
                `Відкрийте: Налаштування → Застосунки → ${facts.standalone ? 'Event Genix (або «Genix Чат») і так само Chrome' : browserName(facts)} → Акумулятор (Батарея).`,
                'Виберіть «Без обмежень».',
                'Вимкніть загальний режим економії заряду, якщо він увімкнений.'
            ],
            brands: {
                samsung: 'ще перевірте: Налаштування → Акумулятор → Обмеження роботи у фоні. Застосунку не має бути серед «сплячих».',
                xiaomi: '«Контроль активності» («Заощадження заряду») → «Без обмежень», і увімкніть «Автозапуск».',
                pixel: '«Використання заряду застосунком» → «Без обмежень».'
            }
        },
        site: {
            title: 'Сповіщення вимкнено для сайту або всього застосунку',
            steps: (facts) => [
                `Відкрийте ${facts.host || MAIN_HOST} у ${browserName(facts)}, натисніть значок ліворуч від адреси → Дозволи → Сповіщення → «Дозволити».`,
                `Якщо дозвіл уже є, перевірте головний перемикач «Дозволити сповіщення»: Налаштування → Застосунки → ${facts.standalone ? 'Event Genix і Chrome' : browserName(facts)} → Сповіщення.`,
                'Поверніться сюди й натисніть «Перевірити ще раз».'
            ],
            brands: {}
        },
        dnd: {
            title: 'На телефоні ввімкнено «Не турбувати» або беззвучний режим',
            steps: () => [
                'Потягніть згори вниз швидкі налаштування й вимкніть «Не турбувати».',
                'Кнопкою гучності поверніть звичайний режим звуку.'
            ],
            brands: {}
        }
    };

    // The one question after a test that did not pop up. «Не турбувати» is last and only when every app is quiet.
    const OUTCOMES = [
        { id: 'sound-no-popup', label: 'Звук був, а вікна згори не було', causes: ['popup'] },
        { id: 'silent-in-shade', label: 'Без звуку, знайшлося лише в шторці', causes: ['category'] },
        { id: 'hidden-on-lock', label: 'На заблокованому екрані пусто, після розблокування є', causes: ['lock'] },
        { id: 'late', label: 'Прийшло із запізненням або коли CRM уже відкрили', causes: ['battery'] },
        { id: 'nothing', label: 'Не прийшло зовсім, хоча інші застосунки сповіщають', causes: ['site', 'battery'] },
        { id: 'all-apps-quiet', label: 'Зараз мовчать усі застосунки, не лише CRM', causes: ['dnd'] }
    ];

    function causeGuide(id, facts) {
        const cause = CAUSES[id];
        const own = phoneBrand(facts);
        return {
            id,
            title: cause.title,
            steps: cause.steps(facts),
            brands: Object.keys(cause.brands).filter((brand) => !own || brand === own)
                .map((brand) => ({ name: BRAND_NAMES[brand], text: cause.brands[brand] }))
        };
    }

    /** The person's answer to instructions, the likeliest cause first. */
    function guideFor(outcomeId, facts) {
        const outcome = OUTCOMES.find((item) => item.id === outcomeId);
        return outcome ? outcome.causes.map((id) => causeGuide(id, facts || {})) : [];
    }

    /** iPhone and computers have no categories or pop-up switches to tell apart: one short list. */
    function simpleSteps(facts) {
        return facts.ios ? [
            'Відкрийте Налаштування → Сповіщення, знайдіть іконку чату й дозвольте сповіщення, банери та звуки.',
            'Надішліть тест ще раз і одразу заблокуйте екран.',
            'Якщо мовчать усі застосунки, а не лише CRM, перевірте «Фокус» і «Не турбувати».'
        ] : [
            'У налаштуваннях системи відкрийте «Сповіщення» і дозвольте їх для вашого браузера.',
            'Згорніть вікно CRM і надішліть тест ще раз: поки CRM на екрані, сповіщення приходить тихо.',
            'Якщо мовчать усі програми, а не лише CRM, перевірте «Не турбувати» або «Фокусування».'
        ];
    }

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
        settings: 'Сповіщення для цього сайту заборонено. Дозвольте їх і перевірте ще раз:',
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

    const pure = {
        describeDevice, describeAdminStatus, testFailureText, phoneBrand, guideFor, causeGuide, simpleSteps,
        OUTCOMES, NEXT_TEXT, SOUND_TEXT, LIMITS_TEXT
    };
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

    function stepList(steps) {
        const list = el('ol', 'push-check__steps');
        steps.forEach((step) => list.append(el('li', '', step)));
        return list;
    }

    function guideBlock(guide) {
        const block = el('div', 'push-check__guide');
        block.dataset.cause = guide.id;
        block.append(el('h3', 'push-check__subtitle', guide.title), stepList(guide.steps));
        guide.brands.forEach((brand) => {
            const line = el('p', 'push-check__brand');
            line.append(el('b', '', `${brand.name}: `), brand.text);
            block.append(line);
        });
        return block;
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
        const details = el('div', 'push-check__details');
        let facts = {};
        dialog.append(title, device, message, details, actions, el('p', 'push-check__sound', SOUND_TEXT), admin, footer);
        dialog.addEventListener('close', () => dialog.remove());
        document.body.append(dialog);

        function show(text, ...buttons) {
            message.textContent = text;
            details.replaceChildren();
            actions.replaceChildren(...buttons);
        }

        const retry = () => button('Перевірити ще раз', () => { void check(); });
        const testButton = () => button('Надіслати тест', () => { void test(); }, true);

        async function check() {
            show('Перевіряємо…');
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
            if (next === 'settings' && facts.android) details.append(guideBlock(causeGuide('site', facts)));
        }

        async function connect(options) {
            actions.replaceChildren();
            message.textContent = 'Підключаємо…';
            const ok = await global.CrmPush.enable(options);
            await check();
            if (!ok) message.textContent = `Не вдалося підключити. ${message.textContent}`;
        }

        async function test() {
            // A push that arrives while the CRM is on screen is shown quietly, so an Android test waits until it is minimised.
            for (let left = facts.android ? ANDROID_TEST_DELAY_S : 0; left > 0; left -= 1) {
                show(`Згорніть CRM або заблокуйте екран. Тест піде за ${left} с.`);
                await new Promise((resolve) => setTimeout(resolve, 1000));
                if (!dialog.isConnected) return;
            }
            show('Надсилаємо…');
            const onScreen = document.visibilityState === 'visible';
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
            if (facts.android && onScreen) {
                show('CRM була на екрані, тому сповіщення приходить тихо, без вікна. Згорніть CRM одразу після натискання й спробуйте ще раз.', testButton());
                return;
            }
            show(facts.android ? 'Тест надіслано. Сповіщення з’явилося вікном згори й зі звуком?' : 'Сервіс сповіщень прийняв тест. Чи з’явилося сповіщення?',
                button('Так', () => show('Сповіщення працюють на цьому пристрої.', testButton()), true),
                button('Ні', notShown));
        }

        function notShown() {
            if (!facts.android) {
                show('Тест прийнято, але пристрій його не показав. Спробуйте так:', testButton());
                details.append(stepList(simpleSteps(facts)));
                return;
            }
            show('Що саме сталося?');
            const answers = el('div', 'push-check__answers');
            OUTCOMES.forEach((outcome) => answers.append(button(outcome.label, () => explain(outcome.id))));
            details.append(answers, el('p', 'push-check__note', LIMITS_TEXT));
        }

        function explain(outcomeId) {
            show('Зробіть так і надішліть тест ще раз. Назви пунктів на вашому телефоні можуть трохи відрізнятися.',
                button('Інша відповідь', notShown), testButton());
            guideFor(outcomeId, facts).forEach((guide) => details.append(guideBlock(guide)));
            details.tabIndex = -1;
            details.focus({ preventScroll: true });
        }

        async function loadAdmin() {
            if (!canSeeAdminStatus()) return;
            admin.hidden = false;
            admin.append(el('h3', 'push-check__subtitle', 'Для адміністратора'));
            try {
                const { rows, users } = describeAdminStatus(await global.CrmPush.getAdminStatus());
                admin.append(rowList(rows));
                if (!users.length) return;
                const perUser = el('details', 'push-check__users');
                perUser.append(el('summary', '', 'Пристрої за користувачами'));
                const list = el('ul');
                users.forEach((user) => list.append(el('li', '', `${user.name}: ${user.devices}`)));
                perUser.append(list);
                admin.append(perUser);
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
