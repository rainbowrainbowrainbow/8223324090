'use strict';

(() => {
  const root = document.getElementById('omniTelephonyRoot');
  const panel = document.getElementById('omniTelephonyWorkspace');
  if (!root || !panel) return;

  const VIEWS = [
    ['all', 'Усі'], ['incoming', 'Вхідні'], ['outgoing', 'Вихідні'], ['missed', 'Пропущені'],
    ['agent', 'За співробітником'], ['number', 'За номером'], ['live', 'Просто зараз'],
  ];
  const FILTERS = [
    ['startDate', 'Від', 'date', 'telStartDate'], ['endDate', 'До', 'date', 'telEndDate'],
    ['agent', 'Співробітник', 'text', 'telAgent'], ['companyNumber', 'Номер компанії', 'text', 'telCompanyNumber'],
    ['customerNumber', 'Номер клієнта', 'text', 'telCustomerNumber'],
  ];
  const STATUS = { ringing: 'Дзвонить', answered: 'Відповіли', missed: 'Пропущений', completed: 'Завершений', unknown: 'Невідомо' };
  const DIRECTION = { incoming: 'Вхідний', outgoing: 'Вихідний', unknown: 'Невідомий' };
  const state = {
    active: false, request: null, requestId: 0, context: null, view: 'all', filters: {},
    page: { cursor: null, previous: [], next: null }, result: null, summary: null,
    summaryError: null, loading: false, error: null, capability: null,
  };

  const currentContext = () => window.CrmBusinessContext?.current?.() || 'event_genix';
  const isLive = view => view === 'live';
  const text = value => value === null || value === undefined || value === '' ? '—' : String(value);
  const label = (value, labels) => labels[String(value || '').toLowerCase()] || 'Невідомо';
  const duration = value => {
    if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '—';
    const seconds = Math.max(0, Math.floor(Number(value)));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  const today = () => {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date()).reduce((out, part) => ({ ...out, [part.type]: part.value }), {});
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const formatTime = value => {
    if (!value || Number.isNaN(new Date(value).getTime())) return '—';
    return new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
  };

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function el(name, props = {}, children = []) {
    const node = document.createElement(name);
    Object.entries(props).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      if (key === 'text') node.textContent = value;
      else if (key === 'className') node.className = value;
      else if (key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, String(value));
      else if (key in node) node[key] = value;
      else node.setAttribute(key, String(value));
    });
    children.filter(Boolean).forEach(child => node.append(child));
    return node;
  }

  function initialFilters() {
    const params = new URLSearchParams(window.location.search);
    const values = {};
    FILTERS.forEach(([name, , , param]) => { values[name] = params.get(param) || ''; });
    values.startDate ||= today(); values.endDate ||= today(); values.status = params.get('telStatus') || '';
    return values;
  }

  function restoreLocation() {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get('telView');
    state.view = VIEWS.some(item => item[0] === requested) ? requested : 'all';
    state.filters = initialFilters();
    state.page = { cursor: params.get('telCursor') || null, previous: [], next: null };
  }

  function writeLocation({ push = false } = {}) {
    const url = new URL(window.location.href);
    url.searchParams.set('telView', state.view);
    FILTERS.forEach(([name, , , param]) => {
      if (state.filters[name]) url.searchParams.set(param, state.filters[name]); else url.searchParams.delete(param);
    });
    if (state.filters.status) url.searchParams.set('telStatus', state.filters.status); else url.searchParams.delete('telStatus');
    if (state.page.cursor) url.searchParams.set('telCursor', state.page.cursor); else url.searchParams.delete('telCursor');
    const next = `${url.pathname}?${url.searchParams}${url.hash}`;
    if (push) window.history.pushState({ telephony: true }, '', next);
    else window.history.replaceState({ telephony: true }, '', next);
  }

  // Leaving the tab must not leave its filters in the address: a reload would reopen telephony.
  function clearLocation() {
    const url = new URL(window.location.href);
    ['telView', 'telStatus', 'telCursor', ...FILTERS.map(item => item[3])].forEach(param => url.searchParams.delete(param));
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }

  function readForm() {
    const form = root.querySelector('[data-telephony-filters]');
    if (!form) return { ...state.filters };
    const data = new FormData(form); const values = {};
    FILTERS.forEach(([name]) => { values[name] = String(data.get(name) || '').trim(); });
    values.status = String(data.get('status') || '').trim();
    return values;
  }

  function abortRequest() {
    if (state.request) state.request.controller.abort();
    state.request = null;
  }

  function capabilityKind(payload) {
    return payload?.capabilities?.historical || payload?.capabilities?.live || payload?.capabilities?.queues || 'unavailable';
  }

  function capabilityMessage(payload) {
    const capability = capabilityKind(payload);
    if (capability === 'not_configured') return 'Телефонія не налаштована для цього бізнесу.';
    if (capability === 'unsupported_capability') return 'Binotel не дає ці дані через API.';
    return payload?.error || 'Телефонія тимчасово недоступна.';
  }

  async function fetchJson(path, request) {
    const response = await apiFetchWithAuthRetry(path, {
      headers: { ...getAuthHeaders(false), 'X-Business-Context': request.context }, signal: request.controller.signal,
    });
    if (!response) throw new Error('SESSION_UNAVAILABLE');
    return { ok: response.ok, payload: await response.json().catch(() => null) };
  }

  function isCurrent(request) {
    return state.active && state.request?.id === request.id && !request.controller.signal.aborted && currentContext() === request.context;
  }

  function requestQuery(cursor) {
    const params = new URLSearchParams();
    Object.entries(state.filters).forEach(([key, value]) => { if (value) params.set(key, value); });
    params.set('view', state.view); params.set('limit', '50'); if (cursor) params.set('cursor', cursor);
    return params;
  }

  async function load({ cursor = null, previous = [], push = false, useStateFilters = false } = {}) {
    if (!state.active) return;
    if (!useStateFilters) state.filters = readForm();
    state.page = { cursor, previous, next: null }; writeLocation({ push });
    abortRequest();
    const request = { id: ++state.requestId, context: currentContext(), controller: new AbortController() };
    state.request = request; state.context = request.context; state.loading = true; state.error = null; state.capability = null;
    state.result = null; state.summary = null; state.summaryError = null; render();
    const callsQuery = requestQuery(cursor); const summaryQuery = new URLSearchParams(callsQuery); summaryQuery.delete('cursor');
    try {
      const [calls, summary] = await Promise.all(isLive(state.view)
        ? [fetchJson('/api/omni/telephony/live', request), null]
        : [
          fetchJson(`/api/omni/telephony/calls?${callsQuery}`, request),
          fetchJson(`/api/omni/telephony/summary?${summaryQuery}`, request),
        ]);
      if (!isCurrent(request)) return;
      if (!calls.ok || !calls.payload?.success) {
        state.capability = { kind: capabilityKind(calls.payload), message: capabilityMessage(calls.payload) };
        return;
      }
      state.result = calls.payload; state.page.next = calls.payload.page?.cursor || null;
      if (summary?.ok && summary.payload?.success) state.summary = summary.payload;
      else if (summary) state.summaryError = capabilityMessage(summary.payload);
    } catch (error) {
      if (!isCurrent(request)) return;
      state.error = error?.message === 'SESSION_UNAVAILABLE' ? 'Сесію оновлено. Повторіть запит телефонії.' : 'Помилка мережі під час завантаження телефонії.';
    } finally {
      if (!isCurrent(request)) return;
      state.loading = false; state.request = null; render();
    }
  }

  function summaryCards(summary) {
    if (!summary?.data) return null;
    const rows = [
      ['Усього', summary.data.total], ['Вхідні', summary.data.incoming], ['Вихідні', summary.data.outgoing], ['Пропущені', summary.data.missed],
      ['Сер. очікування', duration(summary.data.averageWaitingSeconds)], ['Сер. розмова', duration(summary.data.averageTalkSeconds)],
    ];
    return el('div', { className: 'omni-telephony-summary', 'aria-label': 'Підсумок журналу' }, rows.map(([name, value]) =>
      el('div', { className: 'omni-telephony-summary-item' }, [el('strong', { text: text(value) }), el('span', { text: name })])
    ));
  }

  function pagination() {
    if (!state.result || isLive(state.view)) return null;
    const wrap = el('div', { className: 'omni-telephony-pagination', 'aria-label': 'Сторінки журналу' });
    const previous = el('button', { type: 'button', text: 'Попередня', disabled: !state.page.previous.length });
    previous.addEventListener('click', () => load({ cursor: state.page.previous.at(-1), previous: state.page.previous.slice(0, -1), push: true }));
    const next = el('button', { type: 'button', text: 'Наступна', disabled: !state.page.next });
    next.addEventListener('click', () => load({ cursor: state.page.next, previous: [...state.page.previous, state.page.cursor], push: true }));
    wrap.append(previous, el('span', { text: state.page.next ? 'Є наступна сторінка' : 'Остання сторінка' }), next);
    return wrap;
  }

  function customerLink(call) {
    const id = String(call.customer?.id || '').trim();
    const phone = String(call.customerPhone || '').replace(/\D/g, '').slice(-9);
    if (!id && phone.length !== 9) return null;
    const url = new URL('/customers', window.location.origin);
    if (id) url.searchParams.set('open', id); else url.searchParams.set('q', phone);
    url.searchParams.set('businessContext', state.context || currentContext());
    return el('a', { href: `${url.pathname}?${url.searchParams}`, text: id ? 'Відкрити клієнта' : 'Знайти клієнта', className: 'omni-telephony-customer-link' });
  }

  function recordingControl(call) {
    const id = call.recording?.available === true ? String(call.recording.callRecordId || '') : '';
    if (!id) return el('span', { text: 'Немає' });
    const box = el('div');
    const button = el('button', { type: 'button', text: 'Отримати запис', 'data-call-recording': id });
    const note = el('p', { className: 'omni-telephony-summary-note', role: 'status' });
    button.addEventListener('click', async () => {
      button.disabled = true; note.textContent = 'Просимо запис у Binotel…';
      const request = { context: state.context || currentContext(), controller: new AbortController() };
      const answer = await fetchJson(`/api/omni/telephony/calls/${encodeURIComponent(id)}/recording`, request).catch(() => null);
      if (!box.isConnected) return;
      const link = answer?.ok ? String(answer.payload?.data?.url || '') : '';
      if (link.startsWith('https://')) {
        box.replaceChildren(el('a', {
          href: link, target: '_blank', rel: 'noopener noreferrer', text: 'Відкрити запис',
          title: 'Посилання Binotel діє 15 хвилин', className: 'omni-telephony-customer-link',
        }));
        return;
      }
      button.disabled = false; note.textContent = answer?.payload?.error || 'Не вдалося отримати запис. Спробуйте ще раз.';
    });
    box.append(button, note); return box;
  }

  function callTable(calls) {
    if (!calls.length) return el('p', { className: 'omni-telephony-state', text: isLive(state.view) ? 'Зараз ніхто не розмовляє.' : 'За обраними фільтрами дзвінків немає.' });
    const table = el('table', { className: 'omni-telephony-table' });
    const headers = ['Напрямок / стан', 'Клієнт / номер', 'Номер компанії', 'Співробітник / група', 'Очікування', 'Тривалість', 'Час', 'Запис'];
    table.append(el('thead', {}, [el('tr', {}, headers.map(value => el('th', { scope: 'col', text: value })))]));
    const body = el('tbody');
    calls.forEach(call => {
      const customer = el('td', {}, [el('div', { text: text(call.customer?.name || call.customerPhone) })]);
      const link = customerLink(call); if (link) customer.append(link);
      const agent = [call.agent?.name, call.agent?.group].filter(Boolean).join(' · ') || call.agent?.internalNumber;
      body.append(el('tr', {}, [
        el('td', { text: `${label(call.direction, DIRECTION)} · ${label(call.status, STATUS)}` }), customer,
        el('td', { text: text(call.companyPhone) }), el('td', { text: text(agent) }),
        el('td', { text: duration(call.waitingSeconds) }), el('td', { text: duration(call.talkSeconds) }),
        el('td', { text: formatTime(call.startedAt) }), el('td', {}, [recordingControl(call)]),
      ]));
    });
    table.append(body); return table;
  }

  function render() {
    clear(root);
    const form = el('form', { className: 'omni-telephony-filters', 'data-telephony-filters': 'true', 'aria-label': 'Фільтри телефонії' });
    FILTERS.forEach(([name, title, type]) => {
      form.append(el('label', {}, [el('span', { text: title }), el('input', { name, type, value: state.filters[name] || '', 'aria-label': title })]));
    });
    const status = el('select', { name: 'status', 'aria-label': 'Стан дзвінка' });
    status.append(el('option', { value: '', text: 'Усі стани' }));
    Object.entries(STATUS).forEach(([value, title]) => status.append(el('option', { value, text: title, selected: state.filters.status === value })));
    form.append(el('label', {}, [el('span', { text: 'Стан' }), status]));
    form.append(el('button', { type: 'submit', text: 'Застосувати', disabled: state.loading }));
    const reset = el('button', { type: 'button', text: 'Очистити', className: 'omni-secondary-action', disabled: state.loading });
    reset.addEventListener('click', () => { state.filters = { startDate: today(), endDate: today(), agent: '', companyNumber: '', customerNumber: '', status: '' }; render(); load({ push: true, useStateFilters: true }); });
    form.append(reset); form.addEventListener('submit', event => { event.preventDefault(); load({ push: true }); }); root.append(form);

    const tabs = el('div', { className: 'omni-telephony-tabs', role: 'tablist', 'aria-label': 'Види дзвінків' });
    VIEWS.forEach(([value, title]) => {
      const button = el('button', { type: 'button', role: 'tab', text: title, className: value === state.view ? 'active' : '', 'aria-selected': String(value === state.view) });
      button.addEventListener('click', () => { if (state.view !== value) { state.view = value; state.page = { cursor: null, previous: [], next: null }; load({ push: true }); } });
      tabs.append(button);
    });
    tabs.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const available = [...tabs.querySelectorAll('button:not(:disabled)')]; const index = available.indexOf(document.activeElement); if (index < 0) return;
      event.preventDefault();
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + available.length) % available.length;
      available[target].focus(); available[target].click();
    });
    root.append(tabs);

    const content = el('div', { className: 'omni-telephony-content', 'aria-live': 'polite' });
    if (state.loading) content.append(el('p', { className: 'omni-telephony-state', text: state.filters.startDate !== state.filters.endDate && !isLive(state.view)
      ? 'Завантажуємо журнал телефонії… Binotel віддає кожен день окремо, тому довгий період може читатися до пів хвилини.'
      : 'Завантажуємо журнал телефонії…', role: 'status' }));
    else if (state.error) content.append(el('p', { className: 'omni-telephony-state error', text: state.error, role: 'alert' }));
    else if (state.capability) {
      content.append(el('p', { className: 'omni-telephony-state unsupported', text: state.capability.message, role: 'status' }));
      if (state.capability.kind === 'not_configured') {
        const settings = el('button', { type: 'button', className: 'omni-secondary-action', text: 'Налаштувати Binotel' });
        settings.addEventListener('click', () => window.dispatchEvent(new CustomEvent('omni:configure-binotel')));
        content.append(settings);
      }
    }
    else if (state.result) {
      content.append(el('div', { className: 'omni-telephony-meta' }, [
        el('span', { text: 'Дані прямо з Binotel' }),
        isLive(state.view) || state.summaryError ? null : el('span', { text: state.summary?.completeness === 'partial'
          ? 'Підсумок ще неповний: Binotel не встиг віддати всі дні. Натисніть «Застосувати» ще раз.'
          : 'Підсумок за весь обраний період' }),
      ]));
      const cards = summaryCards(state.summary); if (cards) content.append(cards);
      if (state.summaryError) content.append(el('p', { className: 'omni-telephony-summary-note', text: `Зведення недоступне: ${state.summaryError}` }));
      content.append(callTable(state.result.data || [])); const pages = pagination(); if (pages) content.append(pages);
    } else content.append(el('p', { className: 'omni-telephony-state', text: 'Оберіть вид дзвінків і застосуйте фільтри.' }));
    root.append(content);
    root.append(el('p', { className: 'omni-telephony-summary-note', text: 'Черги дзвінків видно лише в кабінеті Binotel: через API він їх не віддає.' }));
  }

  function enter() {
    const returning = state.entered && !new URLSearchParams(window.location.search).has('telView');
    state.active = true; state.entered = true;
    if (returning) writeLocation(); else restoreLocation();
    render(); load({ cursor: state.page.cursor });
  }
  function resetForContext() {
    abortRequest(); state.context = null; state.result = null; state.summary = null; state.summaryError = null;
    state.error = null; state.capability = null; state.loading = false; state.page = { cursor: null, previous: [], next: null };
  }

  window.addEventListener('omni:mode', event => {
    const active = event.detail?.mode === 'telephony'; panel.hidden = !active;
    if (active && !state.active) enter();
    if (!active && state.active) { state.active = false; abortRequest(); state.loading = false; clearLocation(); }
  });
  window.addEventListener('omni:business-context-change', () => { resetForContext(); if (state.active) { restoreLocation(); render(); load(); } });
  window.addEventListener('popstate', () => { if (state.active) { restoreLocation(); render(); load({ cursor: state.page.cursor }); } });
  render();
})();
