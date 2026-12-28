/* /round#CODE: opened by the phone camera. Opening changes nothing; one signed-in POST closes the location. */
(function () {
    'use strict';

    const CODE_KEY = 'crm:round-code';
    const RETURN_KEY = 'pzp_auth_return_route_v1';
    const { call, closedLine, esc, labels, taskHref, withPlace } = window.LocationRound;
    const root = document.getElementById('roundScan');

    function show(tone, title, body, focus = true) {
        root.innerHTML = `<div class="lr-big" data-tone="${tone}"><h1 tabindex="-1">${esc(title)}</h1>${body}</div>`;
        if (focus) root.querySelector('h1').focus();
    }

    function readCode() {
        const code = location.hash.slice(1);
        if (/^[0-9a-f]{64}$/.test(code)) {
            sessionStorage.setItem(CODE_KEY, code);
            // The address bar and browser history do not keep a working code.
            history.replaceState(null, '', '/round');
        }
        return sessionStorage.getItem(CODE_KEY);
    }

    function signIn() {
        localStorage.setItem(RETURN_KEY, JSON.stringify({ route: '/round', at: Date.now(), reason: 'round-scan' }));
        location.assign('/');
    }

    function askManual(error) {
        return new Promise(resolve => {
            show('wait', 'Місце не визначилося', `<p>${esc(error.message)}</p>
                <button type="button" class="lr-primary" data-again>Спробувати ще раз</button>
                <button type="button" data-manual>Закрити вручну</button>
                <p class="lr-hint">Якщо закрити вручну, у перевірці місця залишиться причина «місце не визначилося».</p>`);
            root.querySelector('[data-again]').onclick = () => resolve(false);
            root.querySelector('[data-manual]').onclick = () => resolve(true);
        });
    }

    function showResult(result) {
        const link = esc(taskHref(result.taskId));
        const items = result.items.map(item =>
            `<li><strong>${esc(item.title)}</strong> · ${esc(labels[item.status])}<br><small>${esc(closedLine(item))}</small></li>`).join('');
        show(result.repeat ? 'wait' : 'ok', result.repeat ? 'Цю локацію вже закрито' : `${result.location}: закрито`, `
            <ul>${items}</ul>
            <a class="lr-button lr-primary" href="${link}">Усе гаразд, далі</a>
            <a class="lr-button lr-danger" href="${link}">Є проблема</a>
            <p class="lr-hint">«Є проблема» відкриє обхід: вибери цю локацію й опиши поломку.</p>`);
    }

    async function run() {
        const code = readCode();
        if (!code) return show('bad', 'QR-код не прочитався', '<p>Наведи камеру на код ще раз.</p>');
        if (!window.getAuthHeaders(false).Authorization) return signIn();
        show('wait', 'Закриваємо локацію…', '', false);
        try {
            const result = await withPlace(place => call('/scan', { method: 'POST', body: { code, ...place } }), {
                say: text => show('wait', 'Перевіряємо місце', `<p>${esc(text)}</p>`, false), askManual
            });
            sessionStorage.removeItem(CODE_KEY);
            showResult(result);
        } catch (error) {
            if (error.status === 401) return signIn();
            const denied = error.code === 'ROUND_GEO_DENIED';
            show('bad', denied ? 'Дозволь доступ до місця' : 'Не вдалося закрити', `<p>${esc(error.message)}</p>
                ${denied ? `<ol><li>Android: торкнися значка ліворуч від адреси → «Дозволи» → «Місцезнаходження» → «Дозволити».</li>
                    <li>iPhone: «Параметри» → «Приватність» → «Служби локації» → браузер → «Під час використання».</li></ol>` : ''}
                <button type="button" class="lr-primary" data-again>Спробувати ще раз</button>
                <a class="lr-button" href="/profile?tab=myday">Відкрити «Мій день»</a>`);
            root.querySelector('[data-again]').onclick = run;
        }
    }

    window.addEventListener('hashchange', run);
    void run();
}());
