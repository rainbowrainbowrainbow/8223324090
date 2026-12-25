
(() => {
    'use strict';

    const panel = document.getElementById('tab-chuwow');
    const previewTab = document.getElementById('content-chuwow-tab');
    if (!panel || !previewTab || !document.body.hasAttribute('data-chuwow-preview')) return;

    const platforms = [
        { name: 'YouTube Shorts', mark: '▶', color: '#ff7788' },
        { name: 'TikTok', mark: '♪', color: '#64e1cf' },
        { name: 'Instagram', mark: '◎', color: '#e8a7f0' },
        { name: 'Facebook', mark: 'f', color: '#91baff' },
    ];
    const releases = [
        { id: 'kutia', title: 'Кутя на стелі', description: 'Чому першу ложку куті підкидали до стелі та як тлумачили зерна, що прилипли.', date: '2026-12-05T17:00:00Z', statuses: ['published', 'waiting', 'scheduled', 'manual'], snapshots: [[null, null], [null, null], [null, null], [null, null]] },
        { id: 'spider', title: 'Різдвяний павук', description: 'Як солом’яний павук став різдвяною прикрасою і що означав у хаті.', date: '2026-11-28T10:30:00Z', statuses: ['published', 'published', 'published', 'published'], snapshots: [[2400, 8900], [530, 3200], [720, 3100], [390, 1100]] },
        { id: 'didukh', title: 'Дідух на покуті', description: 'Коли до хати заносили дідуха і чому ставили його на покуті.', date: '2026-11-30T16:00:00Z', statuses: ['published', 'published', 'published', 'published'], snapshots: [[1600, null], [950, null], [810, null], [480, null]] },
        { id: 'straw', title: 'Солома під скатертиною', description: 'Навіщо на Святвечір клали солому під скатертину.', date: '2026-11-22T16:30:00Z', statuses: ['published', 'published', 'published', 'published'], snapshots: [[1100, 6200], [680, 3800], [550, 1600], [null, 740]] },
        { id: 'carols', title: 'Перша коляда', description: 'Коли починали колядувати і хто першим заходив із колядою.', date: '2026-11-24T17:00:00Z', statuses: ['published', 'published', 'published', 'published'], snapshots: [[1800, 4900], [1110, 2650], [890, 2200], [430, 950]] },
        { id: 'work', title: 'Перша оплачувана робота', description: 'Коротка історія про першу платню та дитячі обов’язки.', date: '2026-12-06T10:30:00Z', statuses: ['scheduled', 'scheduled', 'scheduled', 'scheduled'], snapshots: [[null, null], [null, null], [null, null], [null, null]] },
    ];
    const now = Date.parse('2026-12-05T17:15:00Z');
    const views = [['overview', 'Огляд'], ['timeline', 'Таймлайн'], ['releases', 'Випуски'], ['attention', 'Потребує уваги']];
    const statusLabels = { published: 'Вийшло', waiting: 'Чекає підтвердження', scheduled: 'Заплановано', manual: 'Викласти вручну' };
    const dateFormat = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' });
    const timeFormat = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const numberFormat = new Intl.NumberFormat('uk-UA');
    const state = { view: 'overview', window: 1, platform: 'all', start: '2026-11-22', end: '2026-12-06', search: '', releasePlatform: 'all', releaseDay: '', release: null };
    const sorted = [...releases].sort((a, b) => a.date.localeCompare(b.date));
    const formatDateTime = date => dateFormat.format(new Date(date)) + ', ' + timeFormat.format(new Date(date));
    const dayKey = date => dateFormat.format(new Date(date)).split('.').reverse().join('-');
    const formatViews = value => value === null ? '—' : numberFormat.format(value);
    const icon = platform => '<span class="chuwow-platform-icon" aria-hidden="true" style="--platform:' + platform.color + '">' + platform.mark + '</span>';
    const pill = status => '<span class="chuwow-status chuwow-status--' + status + '">' + statusLabels[status] + '</span>';
    const releaseButton = release => '<button class="chuwow-link" data-release="' + release.id + '">' + release.title + '</button>';
    const getTab = id => panel.querySelector('#chuwow-tab-' + id);
    const getView = id => panel.querySelector('#chuwow-view-' + id);

    function setupTabs(tablist, select) {
        const tabs = [...tablist.querySelectorAll('[role="tab"]')];
        tablist.addEventListener('click', event => {
            const button = event.target.closest('[role="tab"]');
            if (button && tabs.includes(button)) select(button);
        });
        tablist.addEventListener('keydown', event => {
            const current = tabs.indexOf(event.target);
            const offsets = { ArrowLeft: -1, ArrowRight: 1 };
            if (current < 0 || (!(event.key in offsets) && !['Home', 'End'].includes(event.key))) return;
            event.preventDefault();
            const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + offsets[event.key] + tabs.length) % tabs.length;
            select(tabs[index]);
            tabs[index].focus();
        });
    }

    function setSelected(tab, selected) {
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
    }

    function filterReleases() {
        return sorted.filter(release => {
            const day = dayKey(release.date);
            return (!state.start || day >= state.start) && (!state.end || day <= state.end);
        });
    }

    function renderChart(items) {
        const chartItems = items.filter(release => release.snapshots.some(pair => pair[state.window] !== null));
        const indices = platforms.map((_, index) => index).filter(index => state.platform === 'all' || index === Number(state.platform));
        const maximum = Math.max(1000, ...chartItems.flatMap(release => indices.map(index => release.snapshots[index][state.window] ?? 0)));
        const scale = Math.ceil(maximum / 4000) * 4000;
        if (!chartItems.length) return '<p class="chuwow-empty">За цей період немає збережених зрізів.</p>';
        const firstDate = Date.parse(chartItems[0].date);
        const span = Date.parse(chartItems.at(-1).date) - firstDate;
        const x = index => span ? 43 + (Date.parse(chartItems[index].date) - firstDate) * 295 / span : 185;
        const y = value => 132 - value / scale * 113;
        const grid = Array.from({length: 5}, (_, index) => {
            const value = scale * index / 4;
            return '<path d="M38 ' + y(value) + ' H350" class="chuwow-gridline"/><text x="0" y="' + (y(value) + 4) + '">' + (value ? value / 1000 + ' тис.' : '0') + '</text>';
        }).join('');
        const lines = indices.map(index => {
            const points = chartItems.flatMap((release, position) => {
                const value = release.snapshots[index][state.window];
                return value === null ? [] : [[x(position), y(value)]];
            });
            return '<g style="--platform:' + platforms[index].color + '"><polyline points="' + points.map(point => point.join(',')).join(' ') + '"/>' +
                points.map(([cx, cy]) => '<circle cx="' + cx + '" cy="' + cy + '" r="4"/>').join('') + '</g>';
        }).join('');
        const labels = chartItems.map((release, index) => '<text text-anchor="middle" x="' + x(index) + '" y="155">' + dateFormat.format(new Date(release.date)).slice(0, 5) + '</text>').join('');
        return '<svg class="chuwow-chart" role="img" aria-label="Графік переглядів за датою випуску. Значення для кожної платформи доступні в картках випусків." viewBox="0 0 360 164">' + grid + labels + lines + '</svg>' +
            '<div class="chuwow-legend">' + indices.map(index => '<span>' + icon(platforms[index]) + platforms[index].name + '</span>').join('') + '</div>';
    }

    function renderOverview() {
        const items = filterReleases();
        const ranking = platforms.map((platform, index) => {
            const ranked = items.filter(release => release.snapshots[index][state.window] !== null)
                .sort((a, b) => b.snapshots[index][state.window] - a.snapshots[index][state.window]);
            const total = ranked.length ? ranked.reduce((sum, release) => sum + release.snapshots[index][state.window], 0) : null;
            return { platform, ranked, total, index };
        });
        const visible = ranking.filter(row => state.platform === 'all' || row.index === Number(state.platform));
        panel.querySelector('#chuwow-overview-data').innerHTML =
            '<div class="chuwow-kpis">' + visible.map(({ platform, ranked, total }) =>
                '<article class="chuwow-card chuwow-kpi"><h4>' + icon(platform) + platform.name + '</h4><strong>' + formatViews(total) +
                '</strong><span>Перегляди · ' + ranked.length + ' збережених зрізів</span></article>').join('') + '</div>' +
            '<div class="chuwow-overview-grid"><article class="chuwow-card"><h3>Перегляди за датою випуску</h3><p>Збережені зрізи через ' +
            (state.window ? '7 днів' : '24 години') + ' після виходу</p>' + renderChart(items) +
            '</article><article class="chuwow-card"><h3>Топ роликів</h3><p>Лідер за переглядами на кожній платформі</p><ul class="chuwow-top">' +
            visible.map(({ platform, ranked, index }) => '<li>' + icon(platform) + '<span><small>' + platform.name + '</small>' +
                (ranked[0] ? releaseButton(ranked[0]) : 'Немає даних') + '</span><strong>' + formatViews(ranked[0]?.snapshots[index][state.window] ?? null) + '</strong></li>').join('') +
            '</ul></article></div>';
    }

    function renderTimeline() {
        const items = [...sorted.filter(release => release.statuses.some(status => status !== 'published')),
            ...[...sorted].reverse().filter(release => release.statuses.every(status => status === 'published'))];
        getView('timeline').querySelector('.chuwow-list').innerHTML = items.map(release => {
            const pending = release.statuses.some(status => status !== 'published');
            const next = [24, 168].map(hours => Date.parse(release.date) + hours * 3600000).find(time => time > now);
            const footer = next && release.statuses.includes('published') ? '<p class="chuwow-next">Найближчий автозріз · ' + formatDateTime(next) + '</p>' : '';
            return '<article class="chuwow-card chuwow-timeline-card"><header><h3>' + releaseButton(release) + '</h3><span>' +
                (pending ? 'За планом · ' : 'Вийшло · ') + formatDateTime(release.date) + '</span></header><div class="chuwow-platform-grid">' +
                platforms.map((platform, index) => '<div><strong>' + icon(platform) + platform.name + '</strong>' + pill(release.statuses[index]) + '</div>').join('') +
                '</div>' + footer + '</article>';
        }).join('');
    }

    function snapshotLabel(release, index, window) {
        if (release.statuses[index] !== 'published') {
            return release.statuses[index] === 'scheduled' ? 'Заплановано · ' + formatDateTime(release.date) : statusLabels[release.statuses[index]];
        }
        const value = release.snapshots[index][window];
        const due = Date.parse(release.date) + [24, 168][window] * 3600000;
        if (value !== null) return formatViews(value);
        return due > now ? 'Очікується · ' + formatDateTime(due) : '—';
    }

    function renderReleases() {
        const target = panel.querySelector('#chuwow-release-results');
        const release = releases.find(item => item.id === state.release);
        if (release) {
            target.innerHTML = '<article class="chuwow-card chuwow-release"><button class="chuwow-link" data-release-back>← До всіх випусків</button><h3 tabindex="-1">' +
                release.title + '</h3><details><summary>Опис випуску</summary><p>' + release.description + '</p></details><div class="chuwow-platform-grid">' +
                platforms.map((platform, index) => '<section><h4>' + icon(platform) + platform.name + '</h4>' + pill(release.statuses[index]) +
                    '<dl><dt>24 години</dt><dd>' + snapshotLabel(release, index, 0) + '</dd><dt>7 днів</dt><dd>' + snapshotLabel(release, index, 1) + '</dd></dl></section>').join('') +
                '</div></article>';
            return;
        }
        const items = [...sorted].reverse().filter(item => item.title.toLocaleLowerCase('uk-UA').includes(state.search) && (!state.releaseDay || dayKey(item.date) === state.releaseDay));
        const selectedPlatform = state.releasePlatform === 'all' ? null : Number(state.releasePlatform);
        target.innerHTML = items.length ? items.map(item =>
            '<article class="chuwow-card chuwow-list-row"><h3>' + releaseButton(item) + '</h3><span>' + formatDateTime(item.date) + (selectedPlatform === null ? '' : ' · ' + statusLabels[item.statuses[selectedPlatform]]) + '</span></article>').join('') :
            '<p class="chuwow-empty">За цими фільтрами випусків немає.</p>';
    }

    function selectView(id) {
        state.view = id;
        views.forEach(([view]) => {
            const active = view === id;
            setSelected(getTab(view), active);
            getView(view).hidden = !active;
        });
    }

    panel.innerHTML = '<header class="chuwow-hero"><div><h2>Chuwow</h2><p>Аналітика й календар публікацій</p></div><div class="chuwow-meta"><span>Тестові дані</span><small>Час за Києвом</small></div></header>' +
        '<div class="chuwow-tabs" role="tablist" aria-label="Екрани Chuwow">' + views.map(([id, label], index) =>
            '<button type="button" role="tab" id="chuwow-tab-' + id + '" aria-controls="chuwow-view-' + id + '" aria-selected="' + (index === 0) +
            '" tabindex="' + (index === 0 ? '0' : '-1') + '" data-view="' + id + '">' + label + '</button>').join('') + '</div>' +
        views.map(([id], index) => '<section id="chuwow-view-' + id + '" role="tabpanel" aria-labelledby="chuwow-tab-' + id + '" tabindex="0"' + (index ? ' hidden' : '') + '></section>').join('');

    getView('overview').innerHTML = '<div class="chuwow-filters"><div class="chuwow-segment" role="group" aria-label="Період зрізу">' +
        '<button type="button" data-window="0" aria-pressed="false">24 години</button><button type="button" data-window="1" aria-pressed="true">7 днів</button></div>' +
        '<div class="chuwow-filter"><label for="chuwow-platform">Платформа</label><select id="chuwow-platform"><option value="all">Усі платформи</option>' +
        platforms.map((platform, index) => '<option value="' + index + '">' + platform.name + '</option>').join('') +
        '</select></div><label>Від<input id="chuwow-start" type="date" value="' + state.start + '"></label>' +
        '<label>До<input id="chuwow-end" type="date" value="' + state.end + '"></label></div>' +
        '<p class="chuwow-period"><span id="chuwow-period-label"></span> · Оновлено ' + formatDateTime(now) + '</p><div id="chuwow-overview-data"></div>';

    getView('timeline').innerHTML = '<div class="chuwow-section-head"><h3>План і факт публікацій</h3><p>Статус на кожній платформі й найближчий автозріз.</p></div><div class="chuwow-list"></div>';
    getView('releases').innerHTML = '<div class="chuwow-filters"><label>Пошук випуску<input type="search" id="chuwow-search" placeholder="Назва ролика"></label><div class="chuwow-filter"><label for="chuwow-release-platform">Статус платформи</label><select id="chuwow-release-platform"><option value="all">Усі платформи</option>' +
        platforms.map((platform, index) => '<option value="' + index + '">' + platform.name + '</option>').join('') +
        '</select></div><label>Дата випуску<input type="date" id="chuwow-release-day"></label></div><div class="chuwow-list" id="chuwow-release-results"></div>';
    getView('attention').innerHTML = '<div class="chuwow-section-head"><h3>Потребує уваги</h3><p>Приклади сигналів у тестовому режимі.</p></div>' +
        '<div class="chuwow-list"><article class="chuwow-card"><h3>Пропущено зріз 24 год · Facebook</h3><p>«Солома під скатертиною» · запланований зріз не збережено.</p></article>' +
        '<article class="chuwow-card"><h3>Публікацію ще не підтверджено · TikTok</h3><p>«Кутя на стелі» · остання перевірка ' + formatDateTime(now) + '.</p></article>' +
        '<article class="chuwow-card"><h3>Потрібне перепідключення · Instagram</h3><p>Приклад повідомлення про прострочений доступ.</p></article></div>';

    function updateOverview() {
        const formatted = value => value ? value.split('-').reverse().join('.') : 'будь-яка дата';
        panel.querySelector('#chuwow-period-label').textContent = formatted(state.start) + ' – ' + formatted(state.end);
        renderOverview();
    }

    setupTabs(panel.querySelector('[role="tablist"]'), tab => selectView(tab.dataset.view));
    panel.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.hasAttribute('data-window')) {
            state.window = Number(button.dataset.window);
            panel.querySelectorAll('[data-window]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
            updateOverview();
        }
        if (button.dataset.release) {
            state.release = button.dataset.release;
            selectView('releases');
            renderReleases();
            panel.querySelector('.chuwow-release h3').focus();
        }
        if (button.hasAttribute('data-release-back')) {
            state.release = null;
            renderReleases();
            panel.querySelector('#chuwow-search').focus();
        }
    });
    panel.addEventListener('change', event => {
        if (['chuwow-release-platform', 'chuwow-release-day'].includes(event.target.id)) {
            if (event.target.id === 'chuwow-release-platform') state.releasePlatform = event.target.value;
            else state.releaseDay = event.target.value;
            state.release = null;
            renderReleases();
            return;
        }
        if (event.target.id === 'chuwow-platform') state.platform = event.target.value;
        else if (event.target.id === 'chuwow-start') {
            state.start = event.target.value;
            panel.querySelector('#chuwow-end').min = state.start;
        } else if (event.target.id === 'chuwow-end') {
            state.end = event.target.value;
            panel.querySelector('#chuwow-start').max = state.end;
        } else return;
        panel.querySelector('#chuwow-start').max = state.end;
        panel.querySelector('#chuwow-end').min = state.start;
        updateOverview();
    });
    panel.querySelector('#chuwow-search').addEventListener('input', event => {
        state.search = event.target.value.trim().toLocaleLowerCase('uk-UA');
        state.release = null;
        renderReleases();
    });
    window.ChuwowPreview = { setupTabs, setSelected };
    updateOverview();
    renderTimeline();
    renderReleases();
})();
