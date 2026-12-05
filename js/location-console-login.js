'use strict';

(() => {
    const ticket = document.querySelector('main').dataset.ticket;
    const status = document.querySelector('#login-status');
    const check = document.querySelector('#check-session');
    const confirm = document.querySelector('#confirm-login');
    let operatorId;

    async function send(action) {
        let token;
        try {
            token = localStorage.getItem('pzp_access_token') || localStorage.getItem('pzp_token');
        } catch {
            status.textContent = 'Браузер заблокував сховище сеансу CRM. Перевірте налаштування доступу.';
            return null;
        }
        if (!token) {
            status.textContent = 'Увійдіть у CRM в новій вкладці, потім поверніться сюди й перевірте сеанс.';
            return null;
        }

        const response = await fetch('/api/location-console/session/authorize', {
            method: 'POST',
            cache: 'no-store',
            redirect: 'error',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ticket, action, operatorId })
        });
        if (response.ok) return response.json();

        const messages = {
            401: 'Відкрийте CRM, щоб оновити сеанс або увійти знову.',
            403: 'Цей обліковий запис не має доступу до входу на цьому пристрої.',
            409: 'Обліковий запис змінився. Перевірте сеанс і підтвердьте вхід ще раз.',
            410: 'Час на вхід минув. Почніть вхід знову у програмі Windows.'
        };
        status.textContent = messages[response.status] || 'CRM тимчасово недоступна. Спробуйте ще раз.';
        return null;
    }

    async function run(action) {
        check.disabled = true;
        confirm.disabled = true;
        status.textContent = action === 'inspect' ? 'Перевіряємо сеанс CRM…' : 'Підтверджуємо вхід…';
        try {
            const response = await send(action);
            if (!response) {
                operatorId = undefined;
                confirm.hidden = true;
                return;
            }
            if (action === 'inspect') {
                operatorId = response.operatorId;
                status.textContent = `Обліковий запис: ${response.operatorName}. Локація: ${response.locationName}. Пристрій: ${response.deviceId}.`;
                confirm.hidden = false;
                return;
            }

            const callback = new URL(response.callback);
            if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1'
                || Number(callback.port) <= 1023 || callback.pathname !== '/event-genix/operator/callback'
                || callback.username || callback.password || callback.hash) {
                throw new Error('Invalid local callback');
            }
            status.textContent = 'Повертаємося до програми Windows…';
            window.location.replace(callback.href);
        } catch {
            status.textContent = 'Не вдалося завершити вхід. Перевірте з’єднання та спробуйте ще раз.';
        } finally {
            check.disabled = false;
            confirm.disabled = false;
            if (confirm.hidden && action === 'approve') check.focus();
        }
    }

    check.addEventListener('click', () => run('inspect'));
    confirm.addEventListener('click', () => run('approve'));
    run('inspect');
})();
