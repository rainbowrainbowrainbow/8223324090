/**
 * content-page.js — Content Matrix: calendar, posts CRUD, approval, accounts (v42.0)
 */

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const ContentPage = (() => {
    // State
    let currentWeekStart = null; // Monday Date
    let currentView = 'week';    // week | month
    let currentMonth = null;     // first day of the month shown in the month view
    let calendarRequest = 0;     // drops answers for a period the user already left
    let activePlatform = 'all';
    let posts = [];
    let accounts = [];
    let postInitialState = '';
    let currentPost = null;
    let cardInitialState = '';

    const PLATFORM_ICONS = {
        instagram: '📸', telegram: '📱', tiktok: '🎵',
        facebook: '📘', threads: '🧵', viber: '📲'
    };
    const TOPIC_ICONS = {
        animation: '🎭', quest: '🔍', birthday: '🎂', show: '🎪',
        masterclass: '🎨', promo: '🔥', event: '🎉', review: '⭐', general: '📱'
    };
    const STATUS_LABELS = {
        draft: 'Чернетка', pending_approval: 'На затвердженні', approved: 'Затверджено',
        scheduled: 'Заплановано', published: 'Опубліковано', failed: 'Помилка',
        partial: 'Частково опубліковано', publishing: 'Триває публікація',
        pending: 'Очікуємо підтвердження', unknown: 'Потрібна звірка'
    };
    function statusLabel(post) {
        if (['scheduled', 'approved'].includes(post.status) && post.approvalCurrent === false) return 'Потрібне повторне погодження';
        return STATUS_LABELS[post.status] || post.status;
    }
    const DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
    const DAY_NAMES_FULL = ['Понеділок', 'Вівторок', 'Середа', 'Четвер', 'Пʼятниця', 'Субота', 'Неділя'];

    // ── Helpers ──
    function getToken() {
        return localStorage.getItem('pzp_token') || localStorage.getItem('token');
    }
    // The shared headers carry the selected business as well.
    function requestHeaders() {
        if (typeof getAuthHeaders === 'function') return getAuthHeaders();
        const token = getToken();
        return { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    }
    // The posts belong to one business; in another one the empty calendar must say why it is empty.
    let otherBusinessNoticeShown = false;
    function showOtherBusinessNotice(message) {
        if (otherBusinessNoticeShown) return;
        otherBusinessNoticeShown = true;
        notify(message, 'warning');
    }
    async function api(url, opts = {}) {
        const headers = requestHeaders();
        try {
            const res = await fetch('/api/content' + url, { ...opts, headers });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                if (err.code === 'park_records_only') showOtherBusinessNotice(err.error);
                throw new Error(err.error || `HTTP ${res.status}`);
            }
            return await res.json();
        } catch (err) {
            console.error('[Content] API error:', url, err.message);
            throw err;
        }
    }
    function notify(msg, type = 'success') {
        if (typeof showNotification === 'function') showNotification(msg, type);
        else if (typeof window.showToast === 'function') window.showToast(msg, type);
    }
    function getMonday(d) {
        const date = new Date(d);
        const day = date.getDay();
        const diff = date.getDate() - day + (day === 0 ? -6 : 1);
        return new Date(date.setDate(diff));
    }
    function formatDate(d) {
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    // The park plans by Kyiv time, whatever zone the device is set to: the schedule field
    // holds a Kyiv wall-clock time, the API stores the real instant.
    function toKyivWallClock(value) {
        return new Intl.DateTimeFormat('sv-SE', {
            timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        }).format(new Date(value)).replace(' ', 'T');
    }
    // The second pass settles the offset around the summer/winter switch.
    function kyivWallClockToIso(value) {
        const wallClock = Date.parse(`${value}Z`);
        let instant = wallClock;
        for (let pass = 0; pass < 2; pass += 1) {
            instant = wallClock - (Date.parse(`${toKyivWallClock(instant)}Z`) - Math.floor(instant / 60000) * 60000);
        }
        return new Date(instant).toISOString();
    }
    function getWeekNumber(d) {
        const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
        const dayNum = date.getUTCDay() || 7;
        date.setUTCDate(date.getUTCDate() + 4 - dayNum);
        const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
        return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
    }
    function getWeekDates(monday) {
        const dates = [];
        for (let i = 0; i < 7; i++) {
            const d = new Date(monday);
            d.setDate(d.getDate() + i);
            dates.push(d);
        }
        return dates;
    }
    function getMonthStart(d) {
        return new Date(d.getFullYear(), d.getMonth(), 1);
    }
    // Mondays of every week that has at least one day in the month
    function getMonthWeeks(monthStart) {
        const weeks = [];
        const monday = getMonday(monthStart);
        while (monday < monthStart || monday.getMonth() === monthStart.getMonth()) {
            weeks.push(new Date(monday));
            monday.setDate(monday.getDate() + 7);
        }
        return weeks;
    }

    // ── Init ──
    function init() {
        if (!localStorage.getItem('pzp_token')) {
            window.location.href = '/';
            return;
        }
        try {
            const savedUser = localStorage.getItem('pzp_current_user');
            if (savedUser && typeof AppState !== 'undefined') AppState.currentUser = JSON.parse(savedUser);
        } catch {}
        currentWeekStart = getMonday(new Date());
        initTabs();
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
        loadCalendar();
    }

    function initTabs() {
        document.querySelectorAll('.content-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                document.querySelectorAll('.content-tab').forEach(t => t.classList.remove('active'));
                document.querySelectorAll('.content-tab-content').forEach(c => { c.style.display = 'none'; c.classList.remove('active'); });
                tab.classList.add('active');
                const target = tab.dataset.tab;
                const panel = document.getElementById('tab-' + target);
                if (panel) { panel.style.display = ''; panel.classList.add('active'); }
                if (target === 'calendar') loadCalendar();
                else if (target === 'posts') loadAllPosts();
                else if (target === 'cards') loadCards();
                else if (target === 'analytics') loadAnalytics();
                else if (target === 'accounts') loadAccounts();
            });
        });
    }

    // ── Calendar ──
    async function loadWeekPosts(monday) {
        const data = await api(`/posts?week=${getWeekNumber(monday)}&year=${monday.getFullYear()}`);
        return data.data || [];
    }

    async function loadCalendar() {
        const request = ++calendarRequest;
        const isMonth = currentView === 'month';
        updateWeekLabel();
        if (!isMonth) loadStats(getWeekNumber(currentWeekStart), currentWeekStart.getFullYear(), request);

        const weeks = isMonth ? getMonthWeeks(currentMonth) : [currentWeekStart];
        const loaded = await Promise.all(weeks.map(loadWeekPosts)).catch(() => null);
        if (request !== calendarRequest) return;
        if (!loaded) return renderCalendarFailure();
        posts = loaded.flat();
        if (isMonth) renderMonthStats();
        renderCalendar();
    }

    // An outage must not look like a week without posts.
    function renderCalendarFailure() {
        const grid = document.getElementById('calendarGrid');
        if (!grid) return;
        grid.innerHTML = '<div role="alert" style="grid-column:1/-1"><p>Не вдалося завантажити пости.</p><button type="button" class="btn-page-primary">Повторити</button></div>';
        grid.querySelector('button').addEventListener('click', loadCalendar);
    }

    function updateWeekLabel() {
        if (currentView === 'month') {
            const label = document.getElementById('weekLabel');
            const month = currentMonth.toLocaleDateString('uk-UA', { month: 'long' });
            if (label) label.textContent = `${month.charAt(0).toUpperCase()}${month.slice(1)} ${currentMonth.getFullYear()}`;
            return;
        }
        const week = getWeekNumber(currentWeekStart);
        const dates = getWeekDates(currentWeekStart);
        const from = dates[0].toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
        const to = dates[6].toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
        const el = document.getElementById('weekLabel');
        if (el) el.textContent = `Тиждень ${week} (${from} — ${to})`;
    }

    function isPostOnDate(post, d) {
        return post.week_number === getWeekNumber(d) && post.day_of_week === (d.getDay() || 7);
    }

    async function loadStats(week, year, request) {
        const el = document.getElementById('weekStats');
        if (!el) return;
        try {
            const data = await api(`/stats?week=${week}&year=${year}`);
            if (request === calendarRequest) renderStats(data.data || {});
        } catch {
            if (request === calendarRequest) el.innerHTML = '';
        }
    }

    // Counts only the days of the month itself, without the neighbouring days of its edge weeks
    function renderMonthStats() {
        const days = getMonthWeeks(currentMonth).flatMap(getWeekDates)
            .filter(d => d.getMonth() === currentMonth.getMonth());
        const monthPosts = posts.filter(p => days.some(d => isPostOnDate(p, d)));
        const count = status => monthPosts.filter(p => p.status === status).length;
        renderStats({
            total: monthPosts.length, drafts: count('draft'), pending: count('pending_approval'),
            approved: count('approved'), scheduled: count('scheduled'), published: count('published'),
            partial: count('partial'), unconfirmed: count('publishing') + count('pending') + count('unknown')
        });
    }

    function renderStats(s) {
        const el = document.getElementById('weekStats');
        if (!el) return;
        el.innerHTML = [
            { label: 'Всього', value: s.total || 0, color: 'var(--gray-600)' },
            { label: 'Чернетки', value: s.drafts || 0, color: 'var(--gray-500)' },
            { label: 'На затвердженні', value: s.pending || 0, color: '#f59e0b' },
            { label: 'Затверджено', value: s.approved || 0, color: '#22c55e' },
            { label: 'Заплановано', value: s.scheduled || 0, color: '#6366f1' },
            { label: 'Опубліковано', value: s.published || 0, color: 'var(--primary)' },
            { label: 'Частково', value: s.partial || 0, color: '#b45309' },
            { label: 'Без підтвердження', value: s.unconfirmed || 0, color: 'var(--gray-600)' },
        ].map(i => `<div class="content-stat-card"><div class="content-stat-value" style="color:${i.color}">${i.value}</div><div class="content-stat-label">${i.label}</div></div>`).join('');
    }

    function renderCalendar() {
        const grid = document.getElementById('calendarGrid');
        if (!grid) return;
        const isMonth = currentView === 'month';
        const dates = isMonth ? getMonthWeeks(currentMonth).flatMap(getWeekDates) : getWeekDates(currentWeekStart);
        const todayStr = formatDate(new Date());

        let filtered = posts;
        if (activePlatform !== 'all') {
            filtered = posts.filter(p => p.platforms && p.platforms.includes(activePlatform));
        }

        grid.innerHTML = dates.map(d => {
            const ds = formatDate(d);
            const isToday = ds === todayStr;
            const dayPosts = filtered.filter(p => isPostOnDate(p, d));
            const isOutside = isMonth && d.getMonth() !== currentMonth.getMonth();

            const cards = dayPosts.map(p => {
                const topicIcon = TOPIC_ICONS[p.topic] || '📱';
                const platforms = (p.platforms || []).map(pl =>
                    `<span style="background:${pl === 'instagram' ? '#e6683c' : pl === 'telegram' ? '#0088cc' : pl === 'tiktok' ? '#111' : pl === 'facebook' ? '#1877f2' : pl === 'threads' ? '#333' : '#7360f2'}">${PLATFORM_ICONS[pl] || '📱'}</span>`
                ).join('');
                return `<div class="content-card" onclick="ContentPage.openPost(${p.id})">
                    <div class="content-card-title">${topicIcon} ${escapeHtml(p.title)}</div>
                    <div class="content-card-platforms">${platforms}</div>
                    <span class="content-status content-status--${escapeHtml(p.status)}">${escapeHtml(statusLabel(p))}</span>
                </div>`;
            }).join('');

            return `<div class="content-day ${isToday ? 'today' : ''} ${isOutside ? 'outside' : ''}">
                <div class="content-day-header">
                    <span>${DAY_NAMES[(d.getDay() || 7) - 1]}</span>
                    <span class="day-num">${d.getDate()}</span>
                </div>
                ${cards || '<div class="content-empty" style="padding:8px;font-size:11px">—</div>'}
            </div>`;
        }).join('');
    }

    // Keeps the selected week inside the shown month: today's week when the month has it
    function showMonth(monthStart) {
        const today = new Date();
        currentMonth = monthStart;
        currentWeekStart = getMonday(formatDate(getMonthStart(today)) === formatDate(monthStart) ? today : monthStart);
        loadCalendar();
    }
    function shiftMonth(step) {
        showMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + step, 1));
    }
    function prevWeek() {
        if (currentView === 'month') return shiftMonth(-1);
        currentWeekStart.setDate(currentWeekStart.getDate() - 7);
        currentWeekStart = new Date(currentWeekStart);
        loadCalendar();
    }
    function nextWeek() {
        if (currentView === 'month') return shiftMonth(1);
        currentWeekStart.setDate(currentWeekStart.getDate() + 7);
        currentWeekStart = new Date(currentWeekStart);
        loadCalendar();
    }
    function goToday() {
        if (currentView === 'month') return showMonth(getMonthStart(new Date()));
        currentWeekStart = getMonday(new Date());
        loadCalendar();
    }
    function setView(view) {
        currentView = view;
        document.querySelectorAll('.content-view-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.view === view);
        });
        if (view === 'month') {
            // A week on the edge of two months opens today's month, else the one with most of its days
            const today = new Date();
            const week = getWeekDates(currentWeekStart);
            const hasToday = week.some(d => formatDate(d) === formatDate(today));
            currentMonth = getMonthStart(hasToday ? today : week[3]);
        }
        loadCalendar();
    }
    function filterPlatform(platform) {
        activePlatform = platform;
        document.querySelectorAll('.content-platform-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.platform === platform);
        });
        renderCalendar();
    }

    // ── All Posts Table ──
    async function loadAllPosts() {
        const statusFilter = document.getElementById('postsStatusFilter')?.value || '';
        const platformFilter = document.getElementById('postsPlatformFilter')?.value || '';
        const wrap = document.getElementById('postsTable');
        if (!wrap) return;
        wrap.innerHTML = '<div class="content-empty">⏳ Завантаження...</div>';

        try {
            let url = '/posts?limit=200';
            if (statusFilter) url += '&status=' + statusFilter;
            if (platformFilter) url += '&platform=' + platformFilter;
            const data = await api(url);
            const rows = data.data || [];
            if (!rows.length) { wrap.innerHTML = '<div class="content-empty">Постів не знайдено</div>'; return; }

            wrap.innerHTML = `<table class="content-table"><thead><tr>
                <th>Назва</th><th>Платформи</th><th>Тема</th><th>Статус</th><th>Дата</th><th>Автор</th>
            </tr></thead><tbody>${rows.map(p => {
                const platforms = (p.platforms || []).map(pl => PLATFORM_ICONS[pl] || pl).join(' ');
                const topicIcon = TOPIC_ICONS[p.topic] || '';
                const dateStr = p.scheduled_at ? new Date(p.scheduled_at).toLocaleDateString('uk-UA') : '—';
                return `<tr style="cursor:pointer" onclick="ContentPage.openPost(${p.id})">
                    <td><b>${escapeHtml(p.title)}</b></td>
                    <td>${platforms}</td>
                    <td>${topicIcon} ${escapeHtml(p.topic || '')}</td>
                    <td><span class="content-status content-status--${escapeHtml(p.status)}">${escapeHtml(statusLabel(p))}</span></td>
                    <td>${dateStr}</td>
                    <td>${escapeHtml(p.creator_name || '—')}</td>
                </tr>`;
            }).join('')}</tbody></table>`;
        } catch (err) {
            wrap.innerHTML = `<div class="content-empty">❌ ${escapeHtml(err.message)}</div>`;
        }
    }

    // ── Analytics ──
    async function loadAnalytics() {
        const statsEl = document.getElementById('analyticsStats');
        const detailsEl = document.getElementById('analyticsDetails');
        if (!statsEl) return;

        try {
            const data = await api('/stats');
            const s = data.data || {};
            statsEl.innerHTML = [
                { label: 'Всього постів', value: s.total || 0 },
                { label: 'Опубліковано', value: s.published || 0 },
                { label: 'Заплановано', value: s.scheduled || 0 },
                { label: 'Чернетки', value: s.drafts || 0 },
                { label: 'На затвердженні', value: s.pending || 0 },
                { label: 'Помилки', value: s.failed || 0 },
                { label: 'Частково', value: s.partial || 0 },
                { label: 'Без підтвердження', value: s.unconfirmed || 0 },
            ].map(i => `<div class="content-stat-card"><div class="content-stat-value">${i.value}</div><div class="content-stat-label">${i.label}</div></div>`).join('');

            if (detailsEl) {
                const total = parseInt(s.total) || 0;
                const published = parseInt(s.published) || 0;
                const rate = total > 0 ? Math.round(published / total * 100) : 0;
                detailsEl.innerHTML = `<div style="text-align:center;padding:20px;font-size:14px;color:var(--gray-500)">
                    <div style="font-size:48px;margin-bottom:8px">${rate >= 80 ? '🏆' : rate >= 50 ? '📈' : '📊'}</div>
                    <div>Рівень публікації: <b>${rate}%</b></div>
                    <div style="margin-top:4px;font-size:12px">${published} з ${total} постів опубліковано</div>
                </div>`;
            }
        } catch {
            statsEl.innerHTML = '<div class="content-empty">Помилка завантаження</div>';
        }
    }

    // ── Accounts ──
    async function loadAccounts() {
        const grid = document.getElementById('accountsGrid');
        if (!grid) return;
        grid.innerHTML = '<div class="content-empty">⏳ Завантаження...</div>';

        try {
            const data = await api('/accounts');
            accounts = data.data || [];
            grid.innerHTML = accounts.map(acc => {
                const icon = PLATFORM_ICONS[acc.platform] || '📱';
                const connected = acc.is_connected;
                return `<div class="content-account-card">
                    <div class="content-account-icon content-account-icon--${acc.platform}">${icon}</div>
                    <div class="content-account-info">
                        <div class="content-account-name">${escapeHtml(acc.account_name || acc.platform)}</div>
                        <div class="content-account-status ${connected ? 'connected' : 'disconnected'}">
                            ${connected ? '🟢 Підключено' : '🔴 Не підключено'}
                        </div>
                        ${connected && acc.connected_at ? `<div style="font-size:11px;color:var(--gray-400);margin-top:2px">з ${new Date(acc.connected_at).toLocaleDateString('uk-UA')}</div>` : ''}
                    </div>
                    <button class="content-btn content-btn--small ${connected ? 'content-btn--secondary' : 'content-btn--primary'}"
                            onclick="ContentPage.toggleAccount('${acc.platform}', ${!connected})">
                        ${connected ? 'Відключити' : 'Підключити'}
                    </button>
                </div>`;
            }).join('');
        } catch {
            grid.innerHTML = '<div class="content-empty">❌ Помилка завантаження</div>';
        }
    }

    async function toggleAccount(platform, connect) {
        try {
            await api('/accounts/' + platform, {
                method: 'PUT',
                body: JSON.stringify({ is_connected: connect })
            });
            notify(connect ? 'Акаунт підключено' : 'Акаунт відключено');
            loadAccounts();
        } catch (err) {
            notify('Помилка: ' + err.message, 'error');
        }
    }

    // ── Post Modal ──
    function canUseVersion(id, scheduling = false) {
        const form = getFormData();
        const original = JSON.parse(postInitialState || '{}');
        if (scheduling) {
            for (const key of ['scheduled_at', 'week_number', 'day_of_week', 'year']) {
                delete original[key];
                delete form[key];
            }
        }
        if (!currentPost?.revision || currentPost.id !== id || JSON.stringify(form) !== JSON.stringify(original)) {
            notify('Спершу збережіть зміни й відкрийте актуальну версію допису.', 'warning');
            return false;
        }
        return true;
    }

    function openNewPost() {
        currentPost = null;
        document.getElementById('postId').value = '';
        document.getElementById('modalTitle').textContent = 'Новий пост';
        document.getElementById('postTitle').value = '';
        document.getElementById('postBody').value = '';
        document.getElementById('postTopic').value = 'general';
        document.getElementById('postHashtags').value = '';
        document.getElementById('postSchedule').value = '';
        document.getElementById('postNotes').value = '';
        document.getElementById('postStatusDisplay').style.display = 'none';
        document.querySelectorAll('#modalPlatforms input').forEach(cb => { cb.checked = false; });
        updateCharCount();
        renderModalActions(null);
        const modal = document.getElementById('postModal');
        modal.classList.add('open');
        postInitialState = JSON.stringify(getFormData());
        if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(modal);
    }

    async function openPost(id) {
        try {
            const data = await api('/posts/' + id);
            const p = data.data;
            currentPost = p;
            document.getElementById('postId').value = p.id;
            document.getElementById('modalTitle').textContent = 'Редагувати пост';
            document.getElementById('postTitle').value = p.title || '';
            document.getElementById('postBody').value = p.body || '';
            document.getElementById('postTopic').value = p.topic || 'general';
            document.getElementById('postHashtags').value = (p.hashtags || []).join(', ');
            document.getElementById('postSchedule').value = p.scheduled_at ? toKyivWallClock(p.scheduled_at) : '';
            document.getElementById('postNotes').value = p.notes || '';
            document.querySelectorAll('#modalPlatforms input').forEach(cb => {
                cb.checked = (p.platforms || []).includes(cb.value);
            });
            document.getElementById('postStatusDisplay').style.display = '';
            document.getElementById('postCurrentStatus').innerHTML = `<span class="content-status content-status--${escapeHtml(p.status)}">${escapeHtml(statusLabel(p))}</span>`;
            updateCharCount();
            const statusEl = document.getElementById('postCurrentStatus');
            const channels = Object.entries(p.delivery || {}).map(([name, state]) =>
                escapeHtml(name) + ' — ' + escapeHtml(STATUS_LABELS[state] || 'Без підтвердження'));
            if (channels.length) statusEl.innerHTML += '<br>' + channels.join('<br>');
            if (p.media_urls?.length) statusEl.innerHTML += '<br>Медіа<br>' + p.media_urls.map(escapeHtml).join('<br>');
            if (['approved', 'scheduled'].includes(p.status)) {
                statusEl.innerHTML += p.approvalCurrent
                    ? '<br>Зміни тексту, медіа чи каналів повернуть допис у чернетки.'
                    : '<br>Збережіть чернетку й погодьте цю версію повторно.';
            }
            renderModalActions(p);
            const modal = document.getElementById('postModal');
            modal.classList.add('open');
            postInitialState = JSON.stringify(getFormData());
            if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(modal);
        } catch (err) {
            notify('Помилка завантаження посту', 'error');
        }
    }

    async function closeModal(force = false) {
        const modal = document.getElementById('postModal');
        const closeNow = () => {
            modal?.classList.remove('open');
            postInitialState = '';
        };
        if (window.UnsafeDismissGuard && modal) {
            return window.UnsafeDismissGuard.attemptCloseEditableSurface(modal, closeNow, {
                force,
                isDirty: () => JSON.stringify(getFormData()) !== postInitialState,
                message: 'Є незбережені зміни контенту. Закрити без збереження?',
                okText: 'Закрити без збереження',
                cancelText: 'Повернутись'
            });
        }
        closeNow();
        return true;
    }

    function updateCharCount() {
        const body = document.getElementById('postBody')?.value || '';
        const el = document.getElementById('charCount');
        if (el) el.textContent = body.length + ' символів';
    }

    function getFormData() {
        const platforms = [];
        document.querySelectorAll('#modalPlatforms input:checked').forEach(cb => platforms.push(cb.value));
        const hashtagsRaw = document.getElementById('postHashtags')?.value || '';
        const hashtags = hashtagsRaw.split(',').map(h => h.trim()).filter(Boolean);
        const scheduledAt = document.getElementById('postSchedule')?.value || null;
        const weekDate = scheduledAt ? new Date(scheduledAt) : new Date();

        return {
            title: document.getElementById('postTitle')?.value || '',
            body: document.getElementById('postBody')?.value || '',
            platforms,
            topic: document.getElementById('postTopic')?.value || 'general',
            hashtags,
            scheduled_at: scheduledAt ? kyivWallClockToIso(scheduledAt) : null,
            notes: document.getElementById('postNotes')?.value || null,
            week_number: getWeekNumber(weekDate),
            year: weekDate.getFullYear(),
            day_of_week: weekDate.getDay() === 0 ? 7 : weekDate.getDay(),
        };
    }

    function renderModalActions(post) {
        const el = document.getElementById('modalActions');
        if (!el) return;
        let html = '';

        const locked = post && ['publishing', 'published', 'partial', 'pending', 'unknown'].includes(post.status);
        document.querySelectorAll('#postModal input, #postModal textarea, #postModal select')
            .forEach(field => { field.disabled = Boolean(locked); });
        if (!post) {
            // New post
            html = `<button class="content-btn content-btn--primary" onclick="ContentPage.savePost()">💾 Зберегти</button>
                    <button class="content-btn content-btn--secondary" onclick="ContentPage.closeModal()">Скасувати</button>`;
        } else {
            if (!locked) html = `<button class="content-btn content-btn--primary" onclick="ContentPage.savePost()">💾 Зберегти</button>`;
            if (post.status === 'draft') {
                html += `<button class="content-btn content-btn--secondary" onclick="ContentPage.submitForApproval(${post.id})">✅ На затвердження</button>`;
            }
            if (post.status === 'pending_approval') {
                html += `<button class="content-btn content-btn--primary" onclick="ContentPage.approvePost(${post.id})">✅ Затвердити</button>`;
                html += `<button class="content-btn content-btn--secondary" onclick="ContentPage.rejectPost(${post.id})">↩️ Повернути</button>`;
            }
            if (post.status === 'approved' && post.approvalCurrent) {
                html += `<button class="content-btn content-btn--secondary" onclick="ContentPage.schedulePost(${post.id})">📅 Запланувати</button>`;
            }
            if (['approved', 'scheduled'].includes(post.status) && post.approvalCurrent) {
                html += `<button class="content-btn content-btn--primary" onclick="ContentPage.publishPostNow(${post.id})">🚀 Опублікувати</button>`;
            }
            if (post.approvalCurrent && Object.values(post.delivery || {}).includes('failed')) {
                html += `<button class="content-btn content-btn--primary" onclick="ContentPage.publishPostNow(${post.id})">Повторити лише невдалі</button>`;
            }
            if (['scheduled', 'approved'].includes(post.status)) {
                html += `<button class="content-btn content-btn--secondary" onclick="ContentPage.savePost(true)">До чернеток</button>`;
            }
            if (!locked) html += `<button class="content-btn content-btn--secondary" onclick="ContentPage.regeneratePost(${post.id})">🔄 Перегенерувати</button>`;
            if (post.status !== 'publishing') html += `<button class="content-btn content-btn--danger" onclick="ContentPage.deletePost(${post.id})">🗑️ Видалити</button>`;
        }
        el.innerHTML = html;
    }

    async function savePost(asDraft = false) {
        const id = document.getElementById('postId')?.value;
        const formData = getFormData();
        if (!formData.title) { notify('Назва обовʼязкова', 'error'); return; }

        try {
            if (id) {
                const result = await api('/posts/' + id, { method: 'PUT', body: JSON.stringify({
                    ...formData, revision: currentPost.revision, ...(asDraft ? { status: 'draft' } : {})
                }) });
                notify(result.data.status === 'draft' ? 'Збережено як чернетку. Перед публікацією потрібне погодження.' : 'Пост оновлено');
            } else {
                await api('/posts', { method: 'POST', body: JSON.stringify(formData) });
                notify('Пост створено');
            }
            await closeModal(true);
            loadCalendar();
        } catch (err) {
            notify('Помилка: ' + err.message, 'error');
        }
    }

    async function submitForApproval(id) {
        if (!canUseVersion(id)) return;
        try {
            await api('/posts/' + id, { method: 'PUT', body: JSON.stringify({ revision: currentPost.revision, status: 'pending_approval' }) });
            notify('Пост відправлено на затвердження');
            await closeModal(true);
            loadCalendar();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    async function approvePost(id) {
        if (!canUseVersion(id)) return;
        try {
            await api('/posts/' + id + '/approve', { method: 'PUT', body: JSON.stringify({ revision: currentPost.revision }) });
            notify('Пост затверджено');
            await closeModal(true);
            loadCalendar();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    async function rejectPost(id) {
        if (!canUseVersion(id)) return;
        try {
            await api('/posts/' + id + '/reject', { method: 'PUT', body: JSON.stringify({ revision: currentPost.revision, reason: 'Повернуто на доопрацювання' }) });
            notify('Пост повернуто на доопрацювання');
            await closeModal(true);
            loadCalendar();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    async function schedulePost(id) {
        if (!canUseVersion(id, true)) return;
        const scheduledAt = document.getElementById('postSchedule')?.value;
        if (!scheduledAt) { notify('Вкажіть дату публікації', 'error'); return; }
        try {
            await api('/posts/' + id + '/schedule', { method: 'PUT', body: JSON.stringify({ revision: currentPost.revision, scheduled_at: kyivWallClockToIso(scheduledAt) }) });
            notify('Пост заплановано');
            await closeModal(true);
            loadCalendar();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    async function regeneratePost(id) {
        if (!canUseVersion(id)) return;
        try {
            const res = await fetch('/api/marketing-agent/regenerate/' + id, {
                method: 'POST',
                headers: requestHeaders(),
                body: JSON.stringify({ revision: currentPost.revision })
            });
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'Помилка');
            notify('🔄 Текст перегенеровано');
            openPost(id);
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    async function publishPostNow(id) {
        if (!canUseVersion(id)) return;
        try {
            const res = await fetch('/api/marketing-agent/publish/' + id, {
                method: 'POST',
                headers: requestHeaders(),
                body: JSON.stringify({ revision: currentPost.revision })
            });
            const data = await res.json();
            if (!res.ok || !data.channels) throw new Error(data.error || 'Немає підтвердження публікації');
            notify(STATUS_LABELS[data.status] || 'Перевірте доставку', data.success ? 'success' : 'warning');
            if (data.success) await closeModal(true);
            else await openPost(id);
            loadCalendar();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    async function deletePost(id) {
        if (typeof confirmModal === 'function') {
            const ok = await confirmModal('Видалити цей пост?', { confirmText: 'Видалити', danger: true });
            if (!ok) return;
        }
        try {
            await api('/posts/' + id, { method: 'DELETE' });
            notify('Пост видалено');
            await closeModal(true);
            loadCalendar();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    // ── Generate Week ──
    function openGenerate() {
        const week = getWeekNumber(currentWeekStart);
        const year = currentWeekStart.getFullYear();
        document.getElementById('genWeek').value = week;
        document.getElementById('genYear').value = year;
        document.getElementById('generateModal').classList.add('open');
    }
    function closeGenerate() {
        document.getElementById('generateModal').classList.remove('open');
    }
    async function generateWeek() {
        const week = parseInt(document.getElementById('genWeek')?.value);
        const year = parseInt(document.getElementById('genYear')?.value);
        const platforms = [];
        document.querySelectorAll('#genPlatforms input:checked').forEach(cb => platforms.push(cb.value));
        const topics = [];
        document.querySelectorAll('#genTopics input:checked').forEach(cb => topics.push(cb.value));

        if (!week || !year) { notify('Вкажіть тиждень і рік', 'error'); return; }
        if (!platforms.length) { notify('Оберіть хоча б одну платформу', 'error'); return; }

        try {
            const res = await fetch('/api/marketing-agent/generate-plan', {
                method: 'POST',
                headers: requestHeaders(),
                body: JSON.stringify({ week, year, platforms, topics })
            });
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'Помилка');
            notify(`🧠 Згенеровано ${data.count || 0} постів`);
            closeGenerate();
            // Navigate to generated week
            const jan1 = new Date(year, 0, 1);
            const days = (week - 1) * 7;
            const weekDate = new Date(jan1.getTime() + days * 86400000);
            currentWeekStart = getMonday(weekDate);
            currentMonth = getMonthStart(getWeekDates(currentWeekStart)[3]);
            loadCalendar();
        } catch (err) {
            notify('Помилка генерації: ' + err.message, 'error');
        }
    }

    // ══════════════════════════════════════
    // BUSINESS CARDS
    // ══════════════════════════════════════

    async function bcApi(url, opts = {}) {
        const res = await fetch('/api/business-cards' + url, { ...opts, headers: requestHeaders() });
        if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || `HTTP ${res.status}`); }
        return await res.json();
    }

    const CAT_LABELS = { general: 'Загальне', service: 'Послуга', event: 'Подія', product: 'Товар' };

    async function loadCards() {
        const grid = document.getElementById('cardsGrid');
        if (!grid) return;
        grid.innerHTML = '<div class="content-empty">⏳ Завантаження...</div>';
        const cat = document.getElementById('cardsCategoryFilter')?.value || '';

        try {
            let url = '/?active=true';
            if (cat) url += '&category=' + cat;
            const data = await bcApi(url);
            const cards = data.data || [];
            if (!cards.length) { grid.innerHTML = '<div class="content-empty">Немає карток. Створіть першу!</div>'; loadSocialRulesButtons(); return; }

            grid.innerHTML = cards.map(c => {
                const hashCount = (c.hashtags_instagram || []).length;
                return `<div class="content-bcard" onclick="ContentPage.openCard(${c.id})">
                    <div class="content-bcard-title">${escapeHtml(c.title)}</div>
                    <div class="content-bcard-slug">${escapeHtml(c.slug)}</div>
                    <div class="content-bcard-desc">${escapeHtml(c.short_description || c.full_description || '—')}</div>
                    <div class="content-bcard-meta">
                        <span class="content-bcard-cat">${CAT_LABELS[c.category] || c.category}</span>
                        ${hashCount ? `<span>${hashCount} хештегів IG</span>` : ''}
                        <span>${c.is_active ? '✅ Активна' : '⏸️ Неактивна'}</span>
                    </div>
                </div>`;
            }).join('');
            loadSocialRulesButtons();
        } catch (err) {
            grid.innerHTML = `<div class="content-empty">❌ ${escapeHtml(err.message)}</div>`;
        }
    }

    async function loadSocialRulesButtons() {
        const container = document.getElementById('socialRulesButtons');
        if (!container) return;
        try {
            const data = await bcApi('/social-rules');
            const rules = data.data || [];
            container.innerHTML = rules.map(r => {
                const icon = PLATFORM_ICONS[r.platform] || '📱';
                return `<button class="content-platform-btn" onclick="ContentPage.openRules('${r.platform}')">${icon} ${r.platform}</button>`;
            }).join('');
        } catch { container.innerHTML = ''; }
    }

    function openNewCard() {
        document.getElementById('cardId').value = '';
        document.getElementById('cardModalTitle').textContent = 'Нова бізнес-картка';
        document.getElementById('cardSlug').value = '';
        document.getElementById('cardTitle').value = '';
        document.getElementById('cardCategory').value = 'service';
        document.getElementById('cardShortDesc').value = '';
        document.getElementById('cardFullDesc').value = '';
        document.getElementById('cardAudience').value = '';
        document.getElementById('cardPrice').value = '';
        document.getElementById('cardFeatures').value = '';
        document.getElementById('cardHashtagsIG').value = '';
        document.getElementById('cardHashtagsTT').value = '';
        document.getElementById('cardHashtagsFB').value = '';
        document.getElementById('cardTone').value = '';
        document.getElementById('cardRules').value = '';
        document.getElementById('cardCTA').value = '';
        document.getElementById('cardDoNot').value = '';
        document.getElementById('cardModalActions').innerHTML =
            `<button class="content-btn content-btn--primary" onclick="ContentPage.saveCard()">💾 Зберегти</button>
             <button class="content-btn content-btn--secondary" onclick="ContentPage.closeCardModal()">Скасувати</button>`;
        const modal = document.getElementById('cardModal');
        modal.classList.add('open');
        cardInitialState = JSON.stringify(getCardFormData());
        if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(modal);
    }

    async function openCard(id) {
        try {
            const data = await bcApi('/' + id);
            const c = data.data;
            document.getElementById('cardId').value = c.id;
            document.getElementById('cardModalTitle').textContent = 'Редагування: ' + c.title;
            document.getElementById('cardSlug').value = c.slug || '';
            document.getElementById('cardTitle').value = c.title || '';
            document.getElementById('cardCategory').value = c.category || 'service';
            document.getElementById('cardShortDesc').value = c.short_description || '';
            document.getElementById('cardFullDesc').value = c.full_description || '';
            document.getElementById('cardAudience').value = c.target_audience || '';
            document.getElementById('cardPrice').value = c.price_info || '';
            document.getElementById('cardFeatures').value = (c.key_features || []).join(', ');
            document.getElementById('cardHashtagsIG').value = (c.hashtags_instagram || []).join(', ');
            document.getElementById('cardHashtagsTT').value = (c.hashtags_tiktok || []).join(', ');
            document.getElementById('cardHashtagsFB').value = (c.hashtags_facebook || []).join(', ');
            document.getElementById('cardTone').value = c.tone_of_voice || '';
            document.getElementById('cardRules').value = c.content_rules || '';
            document.getElementById('cardCTA').value = c.call_to_action || '';
            document.getElementById('cardDoNot').value = (c.do_not || []).join(', ');
            document.getElementById('cardModalActions').innerHTML =
                `<button class="content-btn content-btn--primary" onclick="ContentPage.saveCard()">💾 Зберегти</button>
                 <button class="content-btn content-btn--danger" onclick="ContentPage.deleteCard(${c.id})">🗑️ Видалити</button>
                 <button class="content-btn content-btn--secondary" onclick="ContentPage.closeCardModal()">Скасувати</button>`;
            const modal = document.getElementById('cardModal');
            modal.classList.add('open');
            cardInitialState = JSON.stringify(getCardFormData());
            if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(modal);
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    function getCardFormData() {
        return {
            slug: document.getElementById('cardSlug')?.value || '',
            title: document.getElementById('cardTitle')?.value || '',
            category: document.getElementById('cardCategory')?.value || '',
            short: document.getElementById('cardShortDesc')?.value || '',
            full: document.getElementById('cardFullDesc')?.value || '',
            audience: document.getElementById('cardAudience')?.value || '',
            price: document.getElementById('cardPrice')?.value || '',
            features: document.getElementById('cardFeatures')?.value || '',
            ig: document.getElementById('cardHashtagsIG')?.value || '',
            tt: document.getElementById('cardHashtagsTT')?.value || '',
            fb: document.getElementById('cardHashtagsFB')?.value || '',
            tone: document.getElementById('cardTone')?.value || '',
            rules: document.getElementById('cardRules')?.value || '',
            cta: document.getElementById('cardCTA')?.value || '',
            doNot: document.getElementById('cardDoNot')?.value || ''
        };
    }

    async function closeCardModal(force = false) {
        const modal = document.getElementById('cardModal');
        const closeNow = () => {
            modal?.classList.remove('open');
            cardInitialState = '';
        };
        if (window.UnsafeDismissGuard && modal) {
            return window.UnsafeDismissGuard.attemptCloseEditableSurface(modal, closeNow, {
                force,
                isDirty: () => JSON.stringify(getCardFormData()) !== cardInitialState,
                message: 'Є незбережені зміни бізнес-картки. Закрити без збереження?',
                okText: 'Закрити без збереження',
                cancelText: 'Повернутись'
            });
        }
        closeNow();
        return true;
    }

    function splitComma(val) { return val ? val.split(',').map(s => s.trim()).filter(Boolean) : []; }

    async function saveCard() {
        const id = document.getElementById('cardId')?.value;
        const body = {
            slug: document.getElementById('cardSlug')?.value?.trim(),
            title: document.getElementById('cardTitle')?.value?.trim(),
            category: document.getElementById('cardCategory')?.value,
            short_description: document.getElementById('cardShortDesc')?.value || null,
            full_description: document.getElementById('cardFullDesc')?.value || null,
            target_audience: document.getElementById('cardAudience')?.value || null,
            price_info: document.getElementById('cardPrice')?.value || null,
            key_features: splitComma(document.getElementById('cardFeatures')?.value),
            hashtags_instagram: splitComma(document.getElementById('cardHashtagsIG')?.value),
            hashtags_tiktok: splitComma(document.getElementById('cardHashtagsTT')?.value),
            hashtags_facebook: splitComma(document.getElementById('cardHashtagsFB')?.value),
            tone_of_voice: document.getElementById('cardTone')?.value || null,
            content_rules: document.getElementById('cardRules')?.value || null,
            call_to_action: document.getElementById('cardCTA')?.value || null,
            do_not: splitComma(document.getElementById('cardDoNot')?.value),
        };
        if (!body.slug || !body.title) { notify('Slug та назва обовʼязкові', 'error'); return; }
        try {
            if (id) {
                await bcApi('/' + id, { method: 'PUT', body: JSON.stringify(body) });
                notify('Картку оновлено');
            } else {
                await bcApi('/', { method: 'POST', body: JSON.stringify(body) });
                notify('Картку створено');
            }
            await closeCardModal(true);
            loadCards();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    async function deleteCard(id) {
        if (typeof confirmModal === 'function') {
            const ok = await confirmModal('Видалити цю картку?', { confirmText: 'Видалити', danger: true });
            if (!ok) return;
        }
        try {
            await bcApi('/' + id, { method: 'DELETE' });
            notify('Картку видалено');
            await closeCardModal(true);
            loadCards();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    // ── Social Rules ──
    async function openRules(platform) {
        try {
            const data = await bcApi('/social-rules');
            const rule = (data.data || []).find(r => r.platform === platform);
            if (!rule) { notify('Правила не знайдено', 'error'); return; }
            const icon = PLATFORM_ICONS[platform] || '📱';
            document.getElementById('rulesModalTitle').textContent = icon + ' ' + platform;
            document.getElementById('rulesPlatform').value = platform;
            document.getElementById('rulesMaxLength').value = rule.max_text_length || '';
            document.getElementById('rulesMediaRequired').value = rule.media_required ? 'true' : 'false';
            document.getElementById('rulesHashtagLimit').value = rule.hashtag_limit || '';
            document.getElementById('rulesTone').value = rule.tone || '';
            document.getElementById('rulesFormatting').value = rule.formatting_rules || '';
            document.getElementById('rulesImageRatio').value = rule.image_ratio || '';
            document.getElementById('rulesHashtagPlacement').value = rule.hashtag_placement || 'end';
            document.getElementById('rulesDefHashtags').value = (rule.default_hashtags || []).join(', ');
            document.getElementById('rulesModal').classList.add('open');
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    function closeRulesModal() { document.getElementById('rulesModal').classList.remove('open'); }

    async function saveRules() {
        const platform = document.getElementById('rulesPlatform')?.value;
        if (!platform) return;
        const body = {
            max_text_length: parseInt(document.getElementById('rulesMaxLength')?.value) || null,
            media_required: document.getElementById('rulesMediaRequired')?.value === 'true',
            hashtag_limit: parseInt(document.getElementById('rulesHashtagLimit')?.value) || null,
            tone: document.getElementById('rulesTone')?.value || null,
            formatting_rules: document.getElementById('rulesFormatting')?.value || null,
            image_ratio: document.getElementById('rulesImageRatio')?.value || null,
            hashtag_placement: document.getElementById('rulesHashtagPlacement')?.value || null,
            default_hashtags: splitComma(document.getElementById('rulesDefHashtags')?.value),
        };
        try {
            await bcApi('/social-rules/' + platform, { method: 'PUT', body: JSON.stringify(body) });
            notify('Правила оновлено');
            closeRulesModal();
        } catch (err) { notify('Помилка: ' + err.message, 'error'); }
    }

    // ── Init on load ──
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Public API
    return {
        prevWeek, nextWeek, goToday, setView, filterPlatform,
        openNewPost, openPost, closeModal, savePost,
        submitForApproval, approvePost, rejectPost,
        schedulePost, regeneratePost, deletePost, publishPostNow,
        openGenerate, closeGenerate, generateWeek,
        loadAllPosts, loadAccounts, toggleAccount,
        updateCharCount,
        loadCards, openNewCard, openCard, closeCardModal, saveCard, deleteCard,
        openRules, closeRulesModal, saveRules,
    };
})();
