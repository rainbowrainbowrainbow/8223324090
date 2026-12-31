/*
 * «Агенти»: what waits for me, the work in progress, the agents and their settings. One request brings the whole page;
 * it is asked again while the page is open. Windows and requests come from js/agent-delegate.js. Spec: docs/specs/agent-work.md
 */
(function () {
    'use strict';

    const { avatar, dayKey, dayText, errorBox, esc, icon, loading, momentText, openDelegate, openDialog, request, status } = window.AgentWork;
    const REFRESH_MS = 10000;
    const CLOSED = ['accepted', 'stopped'];
    const TONES = { needs_input: 'wait', needs_approval: 'wait', ready_for_review: 'wait', failed: 'risk', running: 'live', waiting_agents: 'live', accepted: 'done' };
    const KINDS = { question: ['question', 'Питання'], approval: ['key', 'Погодження'], review: ['report', 'Перевірте результат'], failed: ['alert', 'Потрібна допомога'] };

    const state = { status: null, data: null, closed: null, view: 'open', error: null, drafts: new Map(), busy: new Set(), errors: new Map(), work: null, confirmHalt: false };
    let started = false, timer = 0, shown = '';

    const content = () => document.getElementById('agentsContent');
    const can = action => typeof canAccess === 'function' && canAccess(action) === true;
    const notify = (text, type = 'success') => typeof showNotification === 'function' && showNotification(text, type);

    const chip = (label, tone = '') => `<span class="ag-chip${tone ? ` is-${tone}` : ''}">${esc(label)}</span>`;
    const stateChip = item => chip(item.stateLabel, TONES[item.state] || '');
    const factsHtml = facts => (facts?.length ? `<dl class="ag-facts">${facts.map(fact => `<div><dt>${esc(fact.label)}</dt><dd>${esc(fact.value)}${fact.source ? `<small>${esc(fact.source)}</small>` : ''}</dd></div>`).join('')}</dl>` : '');
    const listHtml = (title, items) => (items?.length ? `<div class="ag-list"><h4>${title}</h4><ul>${items.map(item => `<li>${esc(item)}</li>`).join('')}</ul></div>` : '');
    const errorLine = key => (state.errors.has(key) ? `<p class="ag-error" role="alert">${esc(state.errors.get(key))}</p>` : '');
    const button = (action, id, label, { primary = false, danger = false, extra = '', busyKey = id } = {}) =>
        `<button type="button" class="ag-btn${primary ? ' is-primary' : ''}${danger ? ' is-danger' : ''}" data-ag-action="${action}" data-id="${esc(id)}"${extra}${state.busy.has(String(busyKey)) ? ' disabled' : ''}>${label}</button>`;

    // ── «Потребує моєї уваги» ──
    function questionHtml(question, workId) {
        const key = `question:${question.id}`;
        const off = state.busy.has(String(workId)) ? ' disabled' : '';
        return `<div class="ag-ask"><p class="ag-ask-text">${esc(question.text)}</p>
            ${question.options?.length ? `<div class="ag-options" role="group" aria-label="Варіанти відповіді">${question.options.map(option => `<button type="button" class="ag-btn" data-ag-action="answer" data-id="${workId}" data-question="${question.id}" data-answer="${esc(option)}"${off}>${esc(option)}</button>`).join('')}</div>` : ''}
            <form class="ag-answer" data-ag-form="answer" data-id="${workId}" data-question="${question.id}">
                <label class="ag-hide" for="${key}">Ваша відповідь</label>
                <textarea id="${key}" data-ag-draft="${key}" rows="1" maxlength="2000" placeholder="${question.options?.length ? 'Або напишіть своє' : 'Ваша відповідь'}">${esc(state.drafts.get(key) || '')}</textarea>
                <button type="submit" class="ag-btn is-primary"${off}>Відповісти</button></form></div>`;
    }

    function approvalHtml(approval, workId) {
        const hash = ` data-hash="${esc(approval.factsHash || '')}" data-work="${workId}"`;
        return `<div class="ag-ask"><p class="ag-ask-text">${esc(approval.title)}</p>${factsHtml(approval.facts)}
            <p class="ag-note">Погодження діє лише для цих даних${approval.expiresAt ? ` і до ${esc(momentText(approval.expiresAt))}` : ''}. Якщо щось зміниться, агент запитає знову.</p>
            <div class="ag-actions">${button('approve', approval.id, 'Погодити', { primary: true, extra: hash, busyKey: workId })}${button('reject', approval.id, 'Відхилити', { extra: hash, busyKey: workId })}</div></div>`;
    }

    /** A decision that belongs to another section: everything is shown here, the button leads to its page. */
    const sectionHtml = item => `<article class="ag-card ag-attention is-approval"><header><span class="ag-kind">${icon('key', 16)}Погодження</span><time>${esc(momentText(item.waitingSince))}</time></header>
        <h3>${esc(item.title)}</h3>${item.by || item.agentName ? `<p class="ag-by"><span>Просить ${esc(item.agentName ? [`агент «${item.agentName}»`, item.by ? `від імені: ${item.by}` : ''].filter(Boolean).join(' · ') : item.by)}</span></p>` : ''}<div class="ag-ask">${factsHtml(item.facts)}<div class="ag-actions"><a class="ag-btn is-primary" href="${esc(item.url)}">${esc(item.button)}</a></div></div></article>`;

    /** A schedule the CRM has stopped: nothing begins until its person looks at it. */
    const stoppedHtml = item => `<article class="ag-card ag-attention is-failed"><header><span class="ag-kind">${icon('clock', 16)}Розклад спинився</span><time>${esc(momentText(item.waitingSince))}</time></header>
        <h3>${esc(item.title)}</h3><p class="ag-by">${avatar(item.agent.avatar, true)}<span>${esc([item.agent.name, item.by ? `від імені: ${item.by}` : ''].filter(Boolean).join(' · '))}</span></p>
        <p class="ag-ask-text">${esc(item.summary)}</p><div class="ag-actions">${button('rule', item.scheduleId, 'Переглянути розклад', { primary: true })}</div></article>`;

    function attentionHtml(item) {
        if (item.type === 'section') return sectionHtml(item);
        if (item.type === 'schedule') return stoppedHtml(item);
        const [mark, label] = KINDS[item.type];
        const title = item.task ? `<a class="ag-open" href="${esc(item.url)}" data-ag-action="open" data-id="${item.id}">${esc(item.task.title)}</a>` : '<span>Робота, до якої у вас немає доступу</span>';
        const body = item.type === 'question' ? questionHtml(item.question, item.id)
            : item.type === 'approval' ? approvalHtml(item.approval, item.id)
                : `<p class="ag-ask-text">${esc(item.summary || '')}</p><div class="ag-actions">${item.type === 'review'
                    ? button('open', item.id, 'Переглянути результат', { primary: true })
                    : `${button('open', item.id, 'Подивитися, що сталося', { primary: true })}${button('retry', item.id, 'Спробувати ще раз')}`}</div>`;
        return `<article class="ag-card ag-attention is-${item.type}${item.risk ? ' is-risk' : ''}" data-work="${item.id}">
            <header><span class="ag-kind">${icon(item.risk ? 'alert' : mark, 16)}${esc(item.risk ? `Ризик · ${label.toLocaleLowerCase('uk')}` : label)}</span><time>${esc(momentText(item.waitingSince))}</time></header>
            <h3>${title}</h3>
            <p class="ag-by">${avatar(item.agent.avatar, true)}<span>${esc(item.agent.name)}${item.task?.due ? ` · строк ${esc(dayText(item.task.due))}` : ''}${item.responsible && !item.mine ? ` · відповідає ${esc(item.responsible.name)}` : ''}</span></p>
            ${body}${errorLine(item.id)}</article>`;
    }

    // ── Work ──
    const stepsHtml = steps => (steps?.length ? `<ul class="ag-steps">${steps.map(step => `<li>${avatar(step.avatar, true)}<span>${esc(step.agentName)}</span>${stateChip(step)}</li>`).join('')}</ul>` : '');

    const workHtml = item => `<li class="ag-work" data-work="${item.id}">${avatar(item.agent.avatar)}<div>
        <a class="ag-open" href="${esc(item.url)}" data-ag-action="open" data-id="${item.id}">${esc(item.task.title)}</a>
        <p class="ag-note">${esc([item.agent.name, `строк ${dayText(item.task.due)}`, item.responsible && !item.mine ? `відповідає ${item.responsible.name}` : ''].filter(Boolean).join(' · '))}</p>${stepsHtml(item.steps)}</div>
        ${item.risk ? chip('Ризик', 'risk') : ''}${stateChip(item)}</li>`;

    function worksHtml() {
        const list = state.view === 'closed' ? state.closed : { items: state.data.work, next: state.data.next };
        const empty = state.view === 'closed' ? 'Завершених робіт ще немає.' : 'Зараз агенти вільні.';
        return `<section class="ag-section" aria-labelledby="agWorkTitle"><header class="ag-section-head"><h2 id="agWorkTitle">Роботи</h2>
            <div class="ag-segments" role="group" aria-label="Які роботи показати">${[['open', 'Зараз'], ['closed', 'Завершені']].map(([key, label]) => `<button type="button" data-ag-action="view" data-id="${key}" aria-pressed="${state.view === key}">${label}</button>`).join('')}</div></header>
            ${!list ? loading() : list.items.length ? `<ul class="ag-card ag-works">${list.items.map(workHtml).join('')}</ul>${list.next ? button('more', 'more', 'Показати ще') : ''}` : `<p class="ag-card ag-empty">${empty}</p>`}</section>`;
    }

    // ── Agents ──
    function agentHtml(agent) {
        const counters = agent.counters;
        const now = counters ? [counters.running ? `працює ${counters.running}` : '', counters.queued ? `у черзі ${counters.queued}` : '', counters.waiting ? `чекає ${counters.waiting}` : '', counters.review ? `на перевірці ${counters.review}` : ''].filter(Boolean).join(' · ') : '';
        const tone = agent.status === 'active' && !agent.unavailable ? 'done' : agent.status === 'revoked' ? '' : 'wait';
        return `<article class="ag-card ag-agent${agent.status === 'revoked' ? ' is-off' : ''}"><header>${avatar(agent.avatar)}<div><h3>${esc(agent.name)}</h3><p class="ag-note">${esc(whoseText(agent))}</p></div>
            ${chip(agent.unavailable || 'Готовий', tone)}</header>
            ${agent.purpose ? `<p>${esc(agent.purpose)}</p>` : ''}
            <p class="ag-note">${esc([...(counters ? [now || 'зараз вільний'] : []), connectionText(agent)].join(' · '))}</p>
            ${agent.canDelegate || agent.unavailable ? '' : '<p class="ag-note">Доручити йому роботу може той, хто має право на цей розділ.</p>'}
            <div class="ag-actions">${agent.canDelegate ? button('give', agent.id, 'Доручити') : ''}${button('card', agent.id, agent.canManage ? 'Картка й промпт' : 'Картка')}</div>
            ${errorLine(`agent:${agent.id}`)}</article>`;
    }
    const whoseText = agent => [agent.roleLabel === agent.name ? '' : agent.roleLabel, agent.owner ? (agent.mine ? 'відповідаєте ви' : `відповідає ${agent.owner.name}`) : 'без відповідального'].filter(Boolean).join(' · ');
    const connectionText = ({ executor }) => (executor.connected ? executor.ai ? executor.label : 'ШІ ще не під’єднано' : `${executor.label}: потрібне налаштування`);

    /** An agent that a manager can add with one press: everything about it is already chosen. */
    const readyHtml = agent => `<article class="ag-card ag-agent is-ready"><header>${avatar(agent.avatar)}<div><h3>${esc(agent.name)}</h3><p class="ag-note">готовий, ще не доданий</p></div></header>
        <p>${esc(agent.purpose)}</p><div class="ag-actions">${button('ready', agent.roleKey, 'Додати в команду', { busyKey: 'ready' })}</div></article>`;

    function teamHtml() {
        const { agents, ready } = state.data;
        const all = ready.length > 1 ? `<div class="ag-panel"><p><strong>${agents.length ? 'Ще є готові агенти' : 'Команда готова, лишилося додати'}: ${esc(ready.map(agent => agent.name).join(', '))}.</strong></p><p>Доручати зможуть усі, хто має право на цю роботу. Відповідальним за агентів станете ви, і вони зможуть лише те, що дозволено вам.</p>
            <div class="ag-actions">${button('ready', 'all', `Додати всіх (${ready.length})`, { primary: true, busyKey: 'ready' })}</div></div>` : '';
        return `<section class="ag-section" aria-labelledby="agTeamTitle"><header class="ag-section-head"><h2 id="agTeamTitle">Команда агентів</h2>${button('new', 'new', `${icon('plus', 16)}Додати`)}</header>${all}${errorLine('ready')}
            ${agents.length || ready.length ? `<div class="ag-team">${agents.map(agentHtml).join('')}${ready.map(readyHtml).join('')}</div>` : '<p class="ag-card ag-empty">Ще немає жодного агента. Додайте першого: він робитиме лише те, що дозволено вам.</p>'}</section>`;
    }

    /** Said until a real AI is connected, to everybody who sees agents: nobody should think that somebody has thought about it. */
    const noAiHtml = () => (state.data.ai ? '' : `<div class="ag-panel" data-ag-no-ai><p><strong>ШІ ще не під’єднано.</strong> Агенти працюють за готовими сценаріями, це безкоштовно. Результат завжди перевіряйте.</p></div>`);

    // ── «За розкладом» ──
    const DAY_NAMES = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'];
    const RULE_STATES = { active: ['Працює', 'done'], paused: ['На паузі', 'wait'], finished: ['Завершено', ''] };
    const daysText = days => (days.length === 7 ? 'щодня' : days.join() === '1,2,3,4,5' ? 'у будні' : days.join() === '6,7' ? 'у вихідні' : days.map(day => DAY_NAMES[day - 1]).join(', '));
    const ruleNote = rule => [rule.agent.name, `${daysText(rule.weekdays)} о ${rule.time}`, rule.mine ? '' : `від імені: ${rule.owner?.name || 'людини, якої вже немає'}`].filter(Boolean).join(' · ');
    const givers = () => (can('tasks.create') ? state.data.agents.filter(agent => agent.canDelegate) : []);
    const pauseButton = rule => (rule.status === 'active' ? button('rule-status', rule.id, 'Пауза', { extra: ' data-status="paused"', busyKey: `rule:${rule.id}` })
        : rule.mine && rule.status === 'paused' && !rule.reason ? button('rule-status', rule.id, 'Продовжити', { extra: ' data-status="active"', busyKey: `rule:${rule.id}` }) : '');

    function ruleHtml(rule) {
        const [label, tone] = rule.reason ? ['Спинено', 'risk'] : RULE_STATES[rule.status];
        const next = rule.nextAt ? `Наступного разу: ${dayText(dayKey(rule.nextAt))} о ${rule.time}.` : '';
        const agent = rule.agent.status === 'active' ? '' : rule.agent.status === 'revoked' ? 'Агента від’єднано.' : 'Агент зараз на паузі, у цей час робота не почнеться.';
        return `<article class="ag-card ag-agent" data-rule="${rule.id}"><header>${avatar(rule.agent.avatar)}<div><h3>${esc(rule.title)}</h3><p class="ag-note">${esc(ruleNote(rule))}</p></div>${chip(label, tone)}</header>
            ${rule.reason ? `<p>${esc(rule.reason)}</p>` : ''}
            <p class="ag-note">${esc([next, rule.status === 'active' ? agent : ''].filter(Boolean).join(' '))}${rule.last ? ` ${esc(`Останній раз: ${dayText(rule.last.day)}, ${rule.last.label}.`)}` : ''}</p>
            <div class="ag-actions">${pauseButton(rule)}${button('rule', rule.id, rule.mine ? 'Змінити' : 'Подивитися')}${rule.last?.workId ? `<a class="ag-btn is-quiet" href="/agents?work=${rule.last.workId}" data-ag-action="open" data-id="${rule.last.workId}">Остання робота</a>` : ''}</div>
            ${errorLine(`rule:${rule.id}`)}</article>`;
    }

    /** Without an agent and without a schedule there is nothing to say here. */
    function rulesHtml() {
        const { schedules } = state.data;
        if (!schedules.length && !givers().length) return '';
        return `<section class="ag-section" aria-labelledby="agRulesTitle"><header class="ag-section-head"><h2 id="agRulesTitle">За розкладом</h2>${givers().length ? button('new-rule', 'new-rule', `${icon('clock', 16)}Новий розклад`) : ''}</header>
            ${schedules.length ? `<div class="ag-team">${schedules.map(ruleHtml).join('')}</div>` : '<p class="ag-card ag-empty">Агент може сам починати ту саму роботу у вибрані дні. Наприклад, щопонеділка звіряти запас.</p>'}</section>`;
    }

    const haltedHtml = () => (state.data.halted ? `<div class="ag-panel is-risk" role="status"><p><strong>Усіх агентів спинено.</strong> Роботи й результати збережено, нові дії не виконуються.</p>${state.status.canSwitch ? `<div class="ag-actions">${button('unhalt', 'halt', 'Запустити знову')}</div>` : ''}</div>` : '');

    /** For those who may stop agents: the CRM has not allowed something dangerous today. */
    const signalsHtml = () => { const count = state.data ? state.data.signals : state.status.signals; return count ? `<div class="ag-panel is-risk" role="status"><p><strong>Небезпечні спроби агентів сьогодні: ${count}.</strong> CRM їх не дозволила.</p><div class="ag-actions">${button('safety', 'safety', 'Відкрити огляд')}</div></div>` : ''; };

    function pageHtml() {
        const { attention } = state.data;
        return `${haltedHtml()}${signalsHtml()}${noAiHtml()}<div class="ag-columns"><div>
            <section class="ag-section" aria-labelledby="agAttentionTitle"><header class="ag-section-head"><h2 id="agAttentionTitle">Потребує моєї уваги${attention.length ? `<span class="ag-count">${attention.length}</span>` : ''}</h2></header>
                ${attention.length ? attention.map(attentionHtml).join('') : `<p class="ag-card ag-empty is-good">${icon('check', 18)}Нічого не чекає на вас.</p>`}</section>
            ${worksHtml()}</div><div>${teamHtml()}${rulesHtml()}</div></div>`;
    }

    // ── Painting keeps what a person types and where they are ──
    function paint(force = false) {
        const target = content();
        const html = state.error && !state.data ? errorBox(state.error, `<div class="ag-actions">${button('reload', 'reload', 'Спробувати ще раз')}</div>`)
            : !state.status ? loading() : !state.status.enabled ? signalsHtml() + offHtml() : !state.data ? loading() : pageHtml();
        if (!force && html === shown) return;
        // A press that has begun must end on the same button: the page is repainted after the finger is up.
        if (!force && target.querySelector(':active')) { schedule(400); return; }
        const active = target.contains(document.activeElement) ? document.activeElement : null;
        const mark = active && (active.dataset.agDraft ? `[data-ag-draft="${active.dataset.agDraft}"]`
            : active.dataset.agAction ? `[data-ag-action="${active.dataset.agAction}"][data-id="${CSS.escape(active.dataset.id || '')}"]${active.dataset.answer ? `[data-answer="${CSS.escape(active.dataset.answer)}"]` : ''}` : null);
        const caret = active?.dataset.agDraft ? [active.selectionStart, active.selectionEnd] : null;
        target.innerHTML = html;
        shown = html;
        target.setAttribute('aria-busy', 'false');
        const again = mark && target.querySelector(mark);
        if (again) { again.focus({ preventScroll: true }); if (caret) again.setSelectionRange(caret[0], caret[1]); }
        document.getElementById('agentsGive').hidden = !(state.status?.enabled && state.data?.agents.some(agent => agent.canDelegate) && can('tasks.create'));
        document.getElementById('agentsSettings').hidden = !state.status?.canSwitch;
    }

    const offHtml = () => (state.status.canSwitch && state.status.mode === 'pilot'
        ? `<div class="ag-card ag-start"><h2>Агенти працюють для вибраних людей</h2><p>Вас немає у списку, тому їхніх робіт тут не видно. Список, журнал і огляд безпеки є в налаштуваннях.</p><div class="ag-actions">${button('settings', 'settings', 'Відкрити налаштування', { primary: true })}</div></div>`
        : state.status.canSwitch ? `<div class="ag-card ag-start"><h2>Агентів ще не ввімкнено</h2><p>Агент бере задачу з CRM, питає, коли чогось бракує, і приносить результат на перевірку. Він робить лише те, що дозволено вам, і нічого не купує та не оплачує без вашого погодження.</p>
            <p>Почніть із себе: ввімкніть розділ для кількох людей, перевірте на простій задачі, потім відкрийте всім.</p><div class="ag-actions">${button('settings', 'settings', 'Увімкнути', { primary: true })}</div></div>`
        : '<p class="ag-card ag-empty">Розділ «Агенти» ще не ввімкнено. Запитайте керівника.</p>');

    // ── Loading ──
    function schedule(delay = REFRESH_MS) {
        clearTimeout(timer);
        timer = setTimeout(() => { if (document.hidden) schedule(); else void load(); }, delay);
    }
    let asked = 0;
    async function load({ fresh = false } = {}) {
        const mine = ++asked;
        try {
            if (!state.status || fresh || !state.status.enabled) state.status = await status({ fresh: true });
            if (state.status.enabled) {
                const [data, closed] = [await request('/overview'), state.view === 'closed' && !state.closed ? await request('/delegations?state=closed') : state.closed];
                if (mine !== asked) return;
                state.data = data;
                state.closed = closed;
            }
            state.error = null;
        } catch (error) {
            if (mine !== asked) return;
            // The last known page stays on the screen: a lost network is not a reason to empty it.
            state.error = error;
            if (error.code === 'agent_work_disabled') { state.data = null; state.status = await status({ fresh: true }); state.error = null; }
        }
        document.getElementById('agentsOffline').hidden = !(state.error && state.data);
        paint();
        schedule(state.data?.work.some(item => ['queued', 'running', 'waiting_agents'].includes(item.state)) ? 3000 : REFRESH_MS);
    }

    /** One press: its card waits, a refusal is said under it, then the whole page is asked again. */
    async function act(key, work, done) {
        const mark = String(key);
        if (state.busy.has(mark)) return null;
        state.busy.add(mark);
        state.errors.delete(key);
        paint();
        let answer = null;
        try {
            answer = await work();
            if (done) notify(done);
        } catch (error) {
            state.errors.set(key, error.message);
        }
        state.busy.delete(mark);
        await load();
        return answer;
    }

    // ── One piece of work ──
    const CAN_HELP = { needs_input: 'Агент чекає на відповідь.', needs_approval: 'Агент чекає на погодження.', waiting_agents: 'Інший агент робить свою частину.', queued: 'Агент почне, щойно звільниться.', running: 'Агент працює.' };

    function reportHtml(report, first) {
        return `<section class="ag-report"><h3>${first ? 'Результат' : `Попередній результат · ${esc(momentText(report.createdAt))}`}</h3>
            <p class="ag-summary">${esc(report.summary)}</p>${factsHtml(report.facts)}
            ${listHtml('Що зроблено', report.actions)}${listHtml('Чого не зроблено', report.notDone)}${listHtml('Чого агент не знає', report.unknown)}
            ${report.decision ? `<p class="ag-note">${report.decision === 'accepted' ? 'Прийнято' : 'Повернуто'}${report.decidedBy ? `: ${esc(report.decidedBy)}` : ''}${report.comment ? `. «${esc(report.comment)}»` : ''}</p>` : ''}</section>`;
    }

    function openedHtml(work, ui) {
        const off = ui.busy ? ' disabled' : '';
        const source = work.source?.kind === 'schedule' ? '<p class="ag-note">Почалося за розкладом.</p>' : work.source?.kind === 'chat_message' ? (work.source.gone ? '<p class="ag-note">Повідомлення, з якого почалася робота, вже недоступне.</p>'
            : `<blockquote class="ag-quote"><p>${esc(work.source.text)}</p><footer>${esc([work.source.author, work.source.channel, momentText(work.source.at)].filter(Boolean).join(' · '))} · <a href="${esc(work.source.url)}">відкрити в чаті</a></footer></blockquote>`) : '';
        const waiting = work.approvals.filter(approval => approval.state === 'open');
        const told = work.approvals.filter(approval => approval.state !== 'open');
        return `<div class="ag-work-top">${avatar(work.agent.avatar)}<div><p><strong>${esc(work.agent.name)}</strong> ${stateChip(work)}${work.risk ? chip('Ризик', 'risk') : ''}</p>
                <p class="ag-note">${esc([!work.responsible ? 'без відповідального' : work.mine ? 'відповідаєте ви' : `відповідає ${work.responsible.name}`, work.initiator && work.initiator.id !== work.responsible?.id ? `доручення від: ${work.initiator.name}` : '', `строк ${dayText(work.task.due)}`].filter(Boolean).join(' · '))}</p></div></div>
            ${work.reason ? `<div class="ag-panel${work.state === 'failed' ? ' is-risk' : ''}"><p>${esc(work.reason)}</p></div>` : CAN_HELP[work.state] && !work.question && !waiting.length ? `<p class="ag-note" role="status">${CAN_HELP[work.state]}</p>` : ''}
            ${work.question ? `<div class="ag-panel is-wait">${work.question.canAnswer ? questionHtml(work.question, work.id) : `<p>Агент питає: ${esc(work.question.text)}</p>`}</div>` : ''}
            ${waiting.map(approval => `<div class="ag-panel is-wait">${approval.canDecide ? approvalHtml(approval, work.id) : approval.hidden ? '<p>Чекає погодження людини, яка має на це право.</p>' : `<p>${esc(approval.title)}</p>${factsHtml(approval.facts)}<p class="ag-note">Погодити може лише людина, яка має на це право.</p>`}</div>`).join('')}
            ${work.hidden ? '<div class="ag-panel"><p>Стан видно, а сам результат закритий: у вас немає доступу до розділу, з якого взято дані.</p></div>' : ''}
            ${work.reports.length ? reportHtml(work.reports[0], true) : ''}
            ${work.made?.length ? `<section class="ag-report"><h3>Записи в CRM</h3><ul class="ag-made">${work.made.map(item => `<li><a href="${esc(item.url)}">${esc(item.text)}${icon('next', 18)}</a></li>`).join('')}</ul></section>` : ''}
            ${work.can.decide ? `<form class="ag-decide" data-ag-form="decide"><label class="ag-field"><span>Що виправити (потрібно, якщо повертаєте)</span><textarea name="comment" data-ag-draft="back:${work.id}" rows="2" maxlength="2000">${esc(state.drafts.get(`back:${work.id}`) || '')}</textarea></label>
                <div class="ag-actions"><button type="submit" class="ag-btn is-primary" data-decision="accept"${off}>Прийняти</button><button type="submit" class="ag-btn" data-decision="return"${off}>Повернути</button></div>
                <p class="ag-note">Коли приймете, задачу буде закрито. Якщо повернете, агент зробить ще раз у тій самій задачі.</p></form>` : ''}
            ${ui.error ? `<p class="ag-error" role="alert">${esc(ui.error)}</p>` : ''}
            ${work.steps.length ? `<section class="ag-report"><h3>Частини роботи</h3><ul class="ag-steps">${work.steps.map(step => `<li>${avatar(step.avatar, true)}<a class="ag-open" href="${esc(step.url)}" data-ag-action="open" data-id="${step.id}">${esc(step.agentName)}</a>${stateChip(step)}</li>`).join('')}</ul></section>` : ''}
            ${work.parent ? `<p class="ag-note">Частина роботи <a href="${esc(work.parent.url)}" data-ag-action="open" data-id="${work.parent.id}">«${esc(work.parent.title)}»</a>, яку веде ${esc(work.parent.agentName)}.</p>` : ''}
            <section class="ag-report"><h3>Завдання</h3>${source}${work.goal === work.task.title ? '' : `<p>${esc(work.goal)}</p>`}${work.criterion ? `<p class="ag-note">Готово, коли: ${esc(work.criterion)}</p>` : ''}
                <a class="ag-btn is-small" href="${esc(work.task.url)}">Відкрити задачу</a></section>
            ${work.answers.length ? `<details class="ag-more"><summary>Запитання й відповіді (${work.answers.length})</summary>${work.answers.map(item => `<p><strong>${esc(item.question)}</strong><br>${esc(item.answer)}<small>${esc([item.by, momentText(item.at)].filter(Boolean).join(' · '))}</small></p>`).join('')}</details>` : ''}
            ${told.length ? `<details class="ag-more"><summary>Погодження (${told.length})</summary>${told.map(approval => `<p><strong>${esc(approval.title)}</strong> · ${esc(approval.stateLabel)}</p>${factsHtml(approval.facts)}`).join('')}</details>` : ''}
            ${work.reports.length > 1 ? `<details class="ag-more"><summary>Попередні результати (${work.reports.length - 1})</summary>${work.reports.slice(1).map(report => reportHtml(report, false)).join('')}</details>` : ''}
            <details class="ag-more"><summary>Що відбувалося</summary><ol class="ag-events">${work.events.map(event => `<li><time>${esc(momentText(event.at))}</time>${esc(event.label)}${event.by ? ` · ${esc(event.by)}` : ''}</li>`).join('')}</ol></details>
            <div class="ag-actions ag-last">${work.can.retry ? `<button type="button" class="ag-btn is-primary" data-ag-action="retry" data-id="${work.id}"${off}>Спробувати ще раз</button>` : ''}
                ${work.can.reassign ? `<button type="button" class="ag-btn" data-ag-action="reassign" data-id="${work.id}"${off}>Передати іншому агентові</button>` : ''}
                ${work.can.stop ? (ui.confirmStop ? `<span class="ag-confirm">Спинити роботу? Зроблене збережеться. <button type="button" class="ag-btn is-danger" data-ag-action="stop" data-id="${work.id}"${off}>Так, спинити</button><button type="button" class="ag-btn" data-ag-action="stop-no" data-id="${work.id}">Ні</button></span>`
                    : `<button type="button" class="ag-btn is-quiet" data-ag-action="stop-ask" data-id="${work.id}">${icon('stop', 16)}Спинити</button>`) : ''}</div>`;
    }

    function setAddress(id) {
        const url = new URL(window.location.href);
        if (id) url.searchParams.set('work', id); else url.searchParams.delete('work');
        for (const name of ['new', 'safety', 'schedule']) url.searchParams.delete(name);
        window.history.replaceState(null, '', url);
    }

    async function openWork(id) {
        if (state.work) {
            // From a part to its work and back in the same window.
            state.work.go(id);
            return;
        }
        const ui = { id: Number(id), busy: false, error: '', confirmStop: false, data: null, html: '' };
        let poll = 0;
        const frame = openDialog({ title: 'Робота агента', onClose: () => { clearTimeout(poll); state.work = null; setAddress(null); void load(); } });
        const { body, setTitle } = frame;
        const draw = () => {
            const html = openedHtml(ui.data, ui);
            if (html === ui.html) return;
            const active = body.contains(document.activeElement) ? document.activeElement : null;
            const draft = active?.dataset.agDraft, caret = draft ? [active.selectionStart, active.selectionEnd] : null;
            const opened = [...body.querySelectorAll('details[open] > summary')].map(summary => summary.textContent.replace(/\(.*/, ''));
            const top = frame.dialog.scrollTop;
            ui.html = html;
            body.innerHTML = html;
            setTitle(ui.data.task.title);
            body.querySelectorAll('details > summary').forEach(summary => { if (opened.includes(summary.textContent.replace(/\(.*/, ''))) summary.parentElement.open = true; });
            frame.dialog.scrollTop = top;
            const again = draft && body.querySelector(`[data-ag-draft="${draft}"]`);
            if (again) { again.focus({ preventScroll: true }); again.setSelectionRange(caret[0], caret[1]); }
        };
        async function read({ quiet = false } = {}) {
            clearTimeout(poll);
            const wanted = ui.id;
            try {
                const { work } = await request(`/delegations/${wanted}`);
                if (wanted !== ui.id || !frame.dialog.open) return;
                ui.data = work;
                if (!quiet || !body.querySelector(':active')) draw();
            } catch (error) {
                if (wanted !== ui.id || !frame.dialog.open) return;
                if (!ui.data) { setTitle('Робота агента'); body.innerHTML = errorBox(error, error.status === 404 ? '' : '<button type="button" class="ag-btn" data-ag-action="again">Спробувати ще раз</button>'); }
            }
            poll = setTimeout(() => (document.hidden ? schedulePoll() : void read({ quiet: true })), ui.data && CLOSED.includes(ui.data.state) ? 30000 : 3000);
        }
        const schedulePoll = () => { poll = setTimeout(() => void read({ quiet: true }), 3000); };
        async function change(work, done) {
            if (ui.busy) return;
            ui.busy = true; ui.error = ''; ui.html = '';
            draw();
            try {
                const answer = await work();
                if (answer?.work) ui.data = answer.work;
                if (done) notify(done);
                ui.busy = false; ui.confirmStop = false; ui.html = '';
                await read();
            } catch (error) {
                ui.busy = false; ui.error = error.message; ui.html = '';
                draw();
                body.querySelector('.ag-error')?.scrollIntoView({ block: 'nearest' });
            }
        }
        const go = next => { ui.id = Number(next); ui.data = null; ui.html = ''; ui.error = ''; ui.confirmStop = false; body.innerHTML = loading(); setAddress(ui.id); void read(); };
        state.work = { go };
        body.addEventListener('input', event => { if (event.target.dataset.agDraft) state.drafts.set(event.target.dataset.agDraft, event.target.value); });
        body.addEventListener('submit', event => {
            event.preventDefault();
            const form = event.target;
            if (form.dataset.agForm === 'answer') { void answer(form.dataset.question, form.querySelector('textarea').value, change); return; }
            const decision = event.submitter?.dataset.decision || 'accept';
            const comment = form.elements.comment.value.trim();
            if (decision === 'return' && !comment) { ui.error = 'Напишіть, що виправити.'; ui.html = ''; draw(); body.querySelector('[name="comment"]').focus(); return; }
            void change(async () => {
                const result = await request(`/delegations/${ui.id}/decision`, { method: 'POST', body: { decision, comment: comment || undefined, version: ui.data.version } });
                state.drafts.delete(`back:${ui.id}`);
                return result;
            }, decision === 'accept' ? 'Роботу прийнято, задачу закрито' : 'Повернуто агентові');
        });
        body.addEventListener('click', event => {
            const press = event.target.closest('[data-ag-action]');
            if (!press) return;
            event.preventDefault();
            const { agAction: action, id: target } = press.dataset;
            const post = (path, payload) => () => request(path, { method: 'POST', body: payload || {} });
            if (action === 'open') go(target);
            else if (action === 'again') go(ui.id);
            else if (action === 'answer') void answer(press.dataset.question, press.dataset.answer, change);
            else if (action === 'approve' || action === 'reject') void change(post(`/approvals/${target}/decision`, { decision: action === 'approve' ? 'approve' : 'reject', factsHash: press.dataset.hash }), action === 'approve' ? 'Погоджено' : 'Відхилено');
            else if (action === 'retry') void change(post(`/delegations/${ui.id}/retry`), 'Агент спробує ще раз');
            else if (action === 'stop-ask' || action === 'stop-no') { ui.confirmStop = action === 'stop-ask'; ui.html = ''; draw(); body.querySelector(ui.confirmStop ? '[data-ag-action="stop-no"]' : '[data-ag-action="stop-ask"]')?.focus(); }
            else if (action === 'stop') void change(post(`/delegations/${ui.id}/stop`), 'Роботу спинено');
            else if (action === 'reassign') void openDelegate({ source: { kind: 'task', id: String(ui.data.task.id) }, onDone: work => go(work.id) });
        });
        go(id);
    }

    async function answer(questionId, text, change) {
        const value = String(text || '').trim();
        if (!value) { notify('Напишіть відповідь', 'error'); return; }
        await change(async () => {
            const result = await request(`/questions/${questionId}/answer`, { method: 'POST', body: { answer: value } });
            state.drafts.delete(`question:${questionId}`);
            return result;
        }, 'Відповідь передано');
    }

    // ── An agent: name, rights, limits ──
    const DEADLINES = [['ask', 'Завжди питати строк'], ['template', 'Типовий строк, його можна змінити'], ['auto', 'Ставити строк самому']];
    const RISKS = { ordinary: '', sensitive: 'лише з погодженням відповідального', critical: 'лише з погодженням керівника' };
    const optionList = (items, chosen) => items.map(([key, label]) => `<option value="${esc(key)}"${key === chosen ? ' selected' : ''}>${esc(label)}</option>`).join('');

    function agentFormHtml(agent, options, people, ui) {
        const role = options.roles.find(one => one.key === (ui.roleKey || agent?.roleKey || 'procurement'));
        const granted = ui.grants || agent?.grants || role.actions;
        const value = (name, fallback) => esc(ui.fields?.[name] ?? agent?.[name] ?? fallback);
        const executor = ui.fields?.executor ?? agent?.executor.key ?? 'script';
        return `<form class="ag-form" novalidate>
            <label class="ag-field"><span>Ім’я</span><input name="name" maxlength="80" required value="${value('name', '')}" placeholder="Наприклад: Помічник із закупівель" autocomplete="off"></label>
            <fieldset class="ag-field"><legend>Значок</legend><div class="ag-avatars">${options.avatars.map(key => `<label><input type="radio" name="avatar" value="${key}"${key === (ui.fields?.avatar ?? agent?.avatar ?? role.avatar) ? ' checked' : ''}><span class="ag-hide">${key}</span>${avatar(key)}</label>`).join('')}</div></fieldset>
            <label class="ag-field"><span>Що робить</span><select name="roleKey">${optionList(options.roles.map(one => [one.key, one.label]), role.key)}</select><small>${esc(role.purpose)}</small></label>
            ${people ? `<label class="ag-field"><span>Відповідальна людина</span><select name="ownerUserId">${optionList(people.map(one => [String(one.id), one.name]), String(ui.fields?.ownerUserId ?? agent.owner?.id ?? ''))}</select><small>Агент може лише те, що дозволено цій людині.</small></label>` : ''}
            <fieldset class="ag-field"><legend>Що дозволено</legend><p class="ag-note">Права агента не ширші за права його власника. Під час роботи CRM ще раз звіряє їх із правами того, хто доручив.</p>
                <div class="ag-rights">${options.actions.map(action => `<label${action.allowed ? '' : ' class="is-off"'}><input type="checkbox" name="grants" value="${esc(action.key)}"${granted.includes(action.key) && action.allowed ? ' checked' : ''}${action.allowed ? '' : ' disabled'}><span>${esc(action.title)}<small>${esc(action.allowed ? [action.writes ? 'змінює дані' : 'лише читає', RISKS[action.risk]].filter(Boolean).join(', ') : 'у вас немає такого права')}</small></span></label>`).join('')}</div></fieldset>
            <label class="ag-field"><span>Хто може доручати</span><select name="acceptsFrom">${optionList([['owner', 'Лише відповідальна людина'], ['business', 'Усі, хто має доступ до агентів']], ui.fields?.acceptsFrom ?? agent?.acceptsFrom ?? 'owner')}</select></label>
            <label class="ag-check"><input type="checkbox" name="acceptsAgents"${(ui.fields?.acceptsAgents ?? agent?.acceptsAgents) ? ' checked' : ''}><span>Приймати роботу від агентів інших людей</span></label>
            <label class="ag-field"><span>Строки задач</span><select name="deadlineMode">${optionList(DEADLINES, ui.fields?.deadlineMode ?? agent?.deadlineMode ?? 'ask')}</select></label>
            <details class="ag-more"${ui.more ? ' open' : ''}><summary>Підключення й ліміти</summary>
                <label class="ag-field"><span>Підключення</span><select name="executor">${optionList(options.executors.map(one => [one.key, one.connected ? one.label : `${one.label} (потрібне налаштування)`]), executor)}</select><small>${esc(options.executors.find(one => one.key === executor)?.note || '')}</small></label>
                <div class="ag-numbers">
                    <label class="ag-field"><span>Одночасних робіт</span><input type="number" name="maxParallel" min="1" max="5" value="${value('maxParallel', 1)}" inputmode="numeric"></label>
                    <label class="ag-field"><span>Запусків на день</span><input type="number" name="dailyRunLimit" min="1" max="1000" value="${value('dailyRunLimit', 50)}" inputmode="numeric"></label>
                    <label class="ag-field"><span>Типовий строк, днів</span><input type="number" name="defaultDueDays" min="0" max="60" value="${value('defaultDueDays', 1)}" inputmode="numeric"></label>
                    <label class="ag-field"><span>Бюджет на місяць, ₴</span><input type="number" name="monthlyBudget" min="0" max="1000000" value="${esc(ui.fields?.monthlyBudget ?? (agent ? agent.monthlyBudgetMinor / 100 : 0))}" inputmode="numeric"></label></div>
                <p class="ag-note">Нуль у бюджеті означає, що платні запуски заборонено. Готовий сценарій безкоштовний.</p></details>
            ${ui.error ? `<p class="ag-error" role="alert">${esc(ui.error)}</p>` : ''}
            <div class="ag-actions"><button type="submit" class="ag-btn is-primary"${ui.busy ? ' disabled' : ''}>${ui.busy ? 'Зберігаємо…' : agent ? 'Зберегти' : 'Додати агента'}</button><button type="button" class="ag-btn" data-ag-close>Скасувати</button>
                ${agent ? (ui.confirm ? `<span class="ag-confirm">Від’єднати назавжди? Історія робіт лишиться. <button type="button" class="ag-btn is-danger" data-ag-revoke="yes"${ui.busy ? ' disabled' : ''}>Так, від’єднати</button><button type="button" class="ag-btn" data-ag-revoke="no">Ні</button></span>` : '<button type="button" class="ag-btn is-quiet" data-ag-revoke="ask">Від’єднати</button>') : ''}</div></form>`;
    }

    // ── The card of an agent, like the card of an employee ──
    const money = minor => `${(Number(minor || 0) / 100).toLocaleString('uk-UA')} ₴`;

    function cardHtml({ agent, plan, never, can: allowed, prompt }, ui) {
        const { counters } = agent;
        const status = agent.status === 'paused' ? 'active' : 'paused';
        return `<div class="ag-work-top">${avatar(agent.avatar)}<div><p><strong>${esc(agent.name)}</strong> ${chip(agent.unavailable || 'Готовий', agent.unavailable ? 'wait' : 'done')}${chip('ШІ-агент')}</p><p class="ag-note">${esc(whoseText(agent))}</p></div></div>
            ${agent.statusReason ? `<div class="ag-panel is-wait"><p>${esc(agent.statusReason)}</p></div>` : ''}
            <p>${esc(plan)}</p>
            <div class="ag-panel"><p><strong>${esc(connectionText(agent))}.</strong> ${agent.executor.ai ? esc(agent.executor.note) : 'Поки що агент діє за готовим сценарієм, безкоштовно.'}</p></div>
            ${counters ? factsHtml([{ label: 'Зараз', value: counters.running + counters.queued + counters.waiting + counters.review ? `робіт відкрито: ${counters.running + counters.queued + counters.waiting + counters.review}` : 'вільний' },
                { label: 'Сьогодні', value: `запусків ${counters.runsToday} з ${agent.dailyRunLimit}` }, { label: 'Прийнято робіт', value: counters.accepted }, { label: 'Витрачено за місяць', value: money(counters.spentMinor) }]) : ''}
            ${prompt ? `<section class="ag-report" aria-labelledby="agPromptTitle"><h3 id="agPromptTitle">Промпт для ШІ</h3>
                <p class="ag-note">Готова інструкція для цього агента. Скопіюйте й вставте в ШІ, якому хочете дати цю роботу. Сам він CRM поки не бачить: числа й чернетку доведеться передавати руками. Паролів і даних компанії тут немає.</p>
                <div class="ag-actions"><button type="button" class="ag-btn is-primary" data-ag-copy>Скопіювати промпт</button></div>
                <pre class="ag-prompt" tabindex="0" aria-label="Текст промпту">${esc(prompt)}</pre></section>` : ''}
            ${listHtml('Що йому дозволено', allowed?.map(action => action.title))}${listHtml('Чого він не робить ніколи', never)}
            ${ui.error ? `<p class="ag-error" role="alert">${esc(ui.error)}</p>` : ''}
            <div class="ag-actions ag-last">${agent.canDelegate ? '<button type="button" class="ag-btn" data-ag-card="give">Доручити</button>' : ''}${agent.canManage && agent.status !== 'revoked'
                ? `<button type="button" class="ag-btn" data-ag-card="agent">Налаштувати</button><button type="button" class="ag-btn" data-ag-card="${status}"${ui.busy ? ' disabled' : ''}>${status === 'active' ? 'Продовжити' : 'Пауза'}</button>` : ''}</div>`;
    }

    async function copyText(text, place) {
        try {
            await navigator.clipboard.writeText(text);
            notify('Промпт скопійовано');
        } catch (_) {
            // No permission or an old browser: the text is already chosen, so one more press copies it.
            window.getSelection().selectAllChildren(place);
            notify('Не вдалося скопіювати. Текст виділено, скопіюйте його самі.', 'error');
        }
    }

    async function openCard(id) {
        const ui = { busy: false, error: '' };
        const { body, close } = openDialog({ title: 'Картка агента', className: 'is-narrow', canClose: () => !ui.busy });
        let card = null;
        const read = async () => { card = await request(`/agents/${Number(id)}`); body.innerHTML = cardHtml(card, ui); };
        body.innerHTML = loading();
        body.addEventListener('click', event => {
            if (event.target.closest('[data-ag-copy]')) { void copyText(card.prompt, body.querySelector('.ag-prompt')); return; }
            const action = event.target.closest('[data-ag-card]')?.dataset.agCard;
            if (!action || ui.busy) return;
            if (action === 'give') { close(); void openDelegate({ source: { kind: 'agents_page' }, agentId: Number(id), onDone: () => void load() }); return; }
            if (action === 'agent') { close(); void openAgent(id); return; }
            void (async () => {
                ui.busy = true; ui.error = '';
                body.innerHTML = cardHtml(card, ui);
                try {
                    await request(`/agents/${Number(id)}/status`, { method: 'POST', body: { status: action } });
                    notify(action === 'paused' ? 'Агента поставлено на паузу' : 'Агент знову працює');
                } catch (error) { ui.error = error.message; }
                ui.busy = false;
                await read().catch(error => { ui.error = ui.error || error.message; body.innerHTML = cardHtml(card, ui); });
                body.querySelector('[data-ag-card="paused"], [data-ag-card="active"]')?.focus({ preventScroll: true });
                void load();
            })();
        });
        try { await read(); } catch (error) { body.innerHTML = errorBox(error); }
    }

    async function openAgent(id = null) {
        const agent = id ? state.data?.agents.find(one => one.id === Number(id)) : null;
        const ui = { busy: false, error: '', confirm: false };
        const { body, close } = openDialog({ title: agent ? `Агент «${agent.name}»` : 'Новий агент', className: 'is-narrow', canClose: () => !ui.busy });
        body.innerHTML = loading();
        let options, people = null;
        try {
            [options, people] = [await request('/agents/options'), agent && can('agents.manage_team') ? (await request('/people')).people : null];
        } catch (error) { body.innerHTML = errorBox(error); return; }
        const draw = () => { body.innerHTML = agentFormHtml(agent, options, people, ui); };
        const read = () => {
            const { elements } = body.querySelector('form');
            ui.fields = Object.fromEntries(['name', 'avatar', 'roleKey', 'ownerUserId', 'acceptsFrom', 'deadlineMode', 'executor', 'maxParallel', 'dailyRunLimit', 'defaultDueDays', 'monthlyBudget'].filter(name => elements[name]).map(name => [name, elements[name].value]));
            ui.fields.acceptsAgents = elements.acceptsAgents.checked;
            ui.grants = [...body.querySelectorAll('[name="grants"]:checked')].map(box => box.value);
            ui.roleKey = ui.fields.roleKey;
            ui.more = body.querySelector('.ag-more').open;
        };
        async function save(work, done) {
            ui.busy = true; ui.error = '';
            draw();
            try {
                await work();
                ui.busy = false;
                close();
                notify(done);
                await load();
            } catch (error) {
                ui.busy = false; ui.error = error.message;
                draw();
                body.querySelector('.ag-error').scrollIntoView({ block: 'nearest' });
            }
        }
        body.addEventListener('change', event => {
            if (!['roleKey', 'executor'].includes(event.target.name)) return;
            const { name } = event.target;
            read();
            // Another role has other usual actions; an owner still sees and changes every one of them.
            if (name === 'roleKey') { ui.grants = options.roles.find(one => one.key === ui.roleKey).actions; if (!agent) delete ui.fields.avatar; }
            draw();
            body.querySelector(`[name="${name}"]`).focus({ preventScroll: true });
        });
        body.addEventListener('click', event => {
            const revoke = event.target.closest('[data-ag-revoke]')?.dataset.agRevoke;
            if (!revoke) return;
            read();
            ui.confirm = revoke === 'ask';
            if (revoke === 'yes') void save(() => request(`/agents/${agent.id}/status`, { method: 'POST', body: { status: 'revoked' } }), 'Агента від’єднано');
            else { draw(); body.querySelector(ui.confirm ? '[data-ag-revoke="no"]' : '[data-ag-revoke="ask"]').focus(); }
        });
        body.addEventListener('submit', event => {
            event.preventDefault();
            if (ui.busy) return;
            read();
            if (!ui.fields.name.trim()) { ui.error = 'Дайте агентові ім’я.'; draw(); body.querySelector('[name="name"]').focus(); return; }
            const { monthlyBudget, ownerUserId, ...fields } = ui.fields;
            const payload = {
                ...fields, name: fields.name.trim(), maxParallel: Number(fields.maxParallel), dailyRunLimit: Number(fields.dailyRunLimit), defaultDueDays: Number(fields.defaultDueDays),
                monthlyBudgetMinor: Math.round(Number(monthlyBudget) * 100), grants: ui.grants, ...(agent ? { version: agent.version } : {}), ...(ownerUserId ? { ownerUserId: Number(ownerUserId) } : {})
            };
            // Rights the viewer has no right to give stay as they were, they are not taken away in silence.
            if (agent && agent.grants.every(key => ui.grants.includes(key)) && ui.grants.length === agent.grants.length) delete payload.grants;
            void save(() => request(agent ? `/agents/${agent.id}` : '/agents', { method: agent ? 'PATCH' : 'POST', body: payload }), agent ? 'Збережено' : 'Агента додано');
        });
        draw();
        if (!agent) body.querySelector('[name="name"]').focus();
    }

    // ── A schedule: the same work on chosen days ──
    const DUE_DAYS = [['0', 'Того самого дня'], ['1', 'Наступного дня'], ['2', 'За 2 дні'], ['3', 'За 3 дні'], ['7', 'За тиждень']];

    /** Only its own person changes a schedule; the CRM says the same on the server. A manager may stop it. */
    function ruleViewHtml(rule, ui) {
        return `<div class="ag-work-top">${avatar(rule.agent.avatar)}<div><p><strong>${esc(rule.title)}</strong></p><p class="ag-note">${esc(ruleNote(rule))}</p></div></div>
            ${rule.goal ? `<p>${esc(rule.goal)}</p>` : ''}${rule.reason ? `<div class="ag-panel is-risk"><p>${esc(rule.reason)}</p></div>` : ''}
            <p class="ag-note">Змінити або продовжити розклад може лише людина, від імені якої він працює. Ви можете поставити його на паузу або прибрати.</p>
            ${ui.error ? `<p class="ag-error" role="alert">${esc(ui.error)}</p>` : ''}
            <div class="ag-actions"><button type="button" class="ag-btn" data-ag-close>Закрити</button>${removeHtml(ui)}</div>`;
    }
    const removeHtml = ui => (ui.confirm ? `<span class="ag-confirm">Прибрати розклад? Роботи, які вже почалися, залишаться. <button type="button" class="ag-btn is-danger" data-ag-remove="yes"${ui.busy ? ' disabled' : ''}>Так, прибрати</button><button type="button" class="ag-btn" data-ag-remove="no">Ні</button></span>`
        : '<button type="button" class="ag-btn is-quiet" data-ag-remove="ask">Прибрати</button>');

    function ruleFormHtml(rule, agents, ui) {
        const { fields } = ui;
        const due = DUE_DAYS.some(([key]) => key === fields.dueDays) ? DUE_DAYS : [...DUE_DAYS, [fields.dueDays, `За ${fields.dueDays} дн.`]];
        const save = !rule ? 'Створити розклад' : rule.reason || rule.status === 'finished' ? 'Зберегти й продовжити' : 'Зберегти';
        return `<form class="ag-form" novalidate>
            ${rule?.reason ? `<div class="ag-panel is-risk"><p>${esc(rule.reason)}</p></div>` : ''}
            <label class="ag-field"><span>Кому доручати</span><select name="agentId">${optionList(agents.map(agent => [String(agent.id), agent.name]), fields.agentId)}</select></label>
            <label class="ag-field"><span>Що треба зробити</span><textarea name="title" rows="2" maxlength="200" required autocomplete="off" placeholder="Наприклад: перевірити капці, має бути 300 пар">${esc(fields.title)}</textarea></label>
            <fieldset class="ag-field"><legend>У які дні</legend><div class="ag-days">${DAY_NAMES.map((name, index) => `<label><input type="checkbox" name="weekdays" value="${index + 1}"${fields.weekdays.includes(index + 1) ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></fieldset>
            <label class="ag-field"><span>О котрій</span><input type="time" name="time" required value="${esc(fields.time)}"></label>
            <details class="ag-more"${ui.more ? ' open' : ''}><summary>Уточнити завдання</summary>
                <label class="ag-field"><span>Що агентові врахувати</span><textarea name="goal" rows="2" maxlength="600">${esc(fields.goal)}</textarea></label>
                <label class="ag-field"><span>Строк задачі</span><select name="dueDays">${optionList(due, fields.dueDays)}</select></label>
                <label class="ag-field"><span>Останній день, якщо потрібен</span><input type="date" name="untilDay" min="${esc(dayKey())}" value="${esc(fields.untilDay)}"></label></details>
            <p class="ag-note">Агент починатиме від вашого імені й зможе лише те, що дозволено вам і його власнику. За результат відповідаєте ви. Поки попередня робота не закрита, нова не почнеться.</p>
            ${ui.error ? `<p class="ag-error" role="alert">${esc(ui.error)}</p>` : ''}
            <div class="ag-actions"><button type="submit" class="ag-btn is-primary"${ui.busy ? ' disabled' : ''}>${ui.busy ? 'Зберігаємо…' : save}</button><button type="button" class="ag-btn" data-ag-close>Скасувати</button>${rule ? removeHtml(ui) : ''}</div></form>`;
    }

    function openRule(id = null) {
        const rule = id ? state.data.schedules.find(one => one.id === Number(id)) : null;
        if (id && !rule) { notify('Цього розкладу вже немає', 'error'); return; }
        const agents = givers();
        // An agent that is paused or gone stays in the list, so nobody changes it by saving something else.
        if (rule && !agents.some(agent => agent.id === rule.agent.id)) agents.unshift({ id: rule.agent.id, name: `${rule.agent.name} (зараз недоступний)` });
        const ui = {
            busy: false, error: '', confirm: false, more: Boolean(rule && (rule.goal || rule.untilDay)),
            fields: { agentId: String(rule?.agent.id ?? agents[0]?.id ?? ''), title: rule?.title || '', goal: rule?.goal || '', weekdays: rule?.weekdays || [1, 2, 3, 4, 5], time: rule?.time || '09:00', dueDays: String(rule?.dueDays ?? 0), untilDay: rule?.untilDay || '' }
        };
        const { body, close } = openDialog({ title: rule ? 'Розклад' : 'Новий розклад', className: 'is-narrow', canClose: () => !ui.busy, onClose: () => setAddress(null) });
        const draw = () => { body.innerHTML = rule && !rule.mine ? ruleViewHtml(rule, ui) : ruleFormHtml(rule, agents, ui); };
        const read = () => {
            const form = body.querySelector('form');
            if (!form) return;
            for (const name of ['agentId', 'title', 'goal', 'time', 'dueDays', 'untilDay']) ui.fields[name] = form.elements[name].value;
            ui.fields.weekdays = [...form.querySelectorAll('[name="weekdays"]:checked')].map(box => Number(box.value));
            ui.more = form.querySelector('.ag-more').open;
        };
        const refuse = (message, name) => { ui.error = message; draw(); body.querySelector(`[name="${name}"]`).focus(); };
        async function save(work, done) {
            ui.busy = true; ui.error = '';
            draw();
            try {
                await work();
                ui.busy = false;
                close();
                notify(done);
                await load();
            } catch (error) {
                ui.busy = false; ui.error = error.message;
                draw();
                body.querySelector('.ag-error').scrollIntoView({ block: 'nearest' });
            }
        }
        // The refusal goes away with the correction.
        body.addEventListener('input', () => { ui.error = ''; body.querySelector('.ag-error')?.remove(); });
        body.addEventListener('click', event => {
            const remove = event.target.closest('[data-ag-remove]')?.dataset.agRemove;
            if (!remove) return;
            read();
            ui.confirm = remove === 'ask';
            if (remove === 'yes') void save(() => request(`/schedules/${rule.id}/status`, { method: 'POST', body: { status: 'removed' } }), 'Розклад прибрано');
            else { draw(); body.querySelector(ui.confirm ? '[data-ag-remove="no"]' : '[data-ag-remove="ask"]').focus(); }
        });
        body.addEventListener('submit', event => {
            event.preventDefault();
            if (ui.busy) return;
            read();
            const { fields } = ui;
            if (!fields.title.trim()) { refuse('Напишіть, що треба зробити.', 'title'); return; }
            if (!fields.weekdays.length) { refuse('Виберіть хоча б один день тижня.', 'weekdays'); return; }
            if (!fields.time) { refuse('Вкажіть, о котрій починати.', 'time'); return; }
            const payload = { ...fields, agentId: Number(fields.agentId), title: fields.title.trim().replace(/\s+/g, ' '), dueDays: Number(fields.dueDays), untilDay: fields.untilDay || null, ...(rule ? { version: rule.version } : {}) };
            void save(() => request(rule ? `/schedules/${rule.id}` : '/schedules', { method: rule ? 'PATCH' : 'POST', body: payload }), rule ? 'Розклад збережено' : 'Розклад створено');
        });
        draw();
        if (!rule) body.querySelector('[name="title"]').focus();
    }

    // ── Settings of the whole section and the journal ──
    const MODES = [['off', 'Вимкнено', 'Розділу не видно нікому, агенти не працюють.'], ['pilot', 'Для вибраних людей', 'Бачать і доручають лише люди зі списку.'], ['on', 'Для всіх', 'Усі працівники з правом «Агенти».']];
    const NUMBERS = [['given', 'Доручено робіт'], ['accepted', 'Прийнято'], ['stopped', 'Спинено'], ['actions', 'Виконано дій'], ['refused', 'Відмов CRM'], ['failures', 'Збоїв агентів']];
    const signalHtml = signal => `<li>${chip(signal.urgent ? 'Небезпека' : 'Увага', signal.urgent ? 'risk' : 'wait')}<span>${esc(signal.text)}<small>${esc([signal.agentName, dayText(signal.day), signal.times > 1 ? `разів: ${signal.times}` : ''].filter(Boolean).join(' · '))}</small></span></li>`;
    /** The review of the last seven days. It has numbers and names of agents, never words of people. */
    const reviewHtml = ({ from, numbers, signals, advice }) => `<p class="ag-note">Від ${esc(dayText(from))} до сьогодні. Небезпекою вважаємо спробу взяти дані іншої компанії або винести слова із закритого чату.</p>
        <h4 class="ag-sub">Сигнали</h4>${signals.length ? `<ol class="ag-journal">${signals.map(signalHtml).join('')}</ol>` : '<p>Сигналів немає.</p>'}
        ${factsHtml(NUMBERS.map(([key, label]) => ({ label, value: numbers[key] })))}
        ${listHtml('Що варто переглянути', advice)}`;
    const DECISIONS = { allow: ['Дозволено', 'done'], deny: ['Відмовлено', 'risk'], info: ['Зміна', ''] };

    function settingsHtml(ui) {
        const { settings } = ui;
        const chosen = new Set(ui.pilot);
        return `<form class="ag-form"><fieldset class="ag-choices"><legend>Хто користується агентами</legend>${MODES.map(([key, label, note]) => `<label class="ag-choice"><input type="radio" name="mode" value="${key}"${ui.mode === key ? ' checked' : ''}><span class="ag-choice-text"><strong>${label}</strong><small>${note}</small></span></label>`).join('')}</fieldset>
            <fieldset class="ag-field" data-ag-pilot${ui.mode === 'pilot' ? '' : ' hidden'}><legend>Люди (${chosen.size})</legend><div class="ag-rights">${ui.people.map(person => `<label><input type="checkbox" name="pilot" value="${person.id}"${chosen.has(person.id) ? ' checked' : ''}><span>${esc(person.name)}</span></label>`).join('')}</div></fieldset>
            ${ui.error ? `<p class="ag-error" role="alert">${esc(ui.error)}</p>` : ''}
            <div class="ag-actions"><button type="submit" class="ag-btn is-primary"${ui.busy ? ' disabled' : ''}>Зберегти</button><button type="button" class="ag-btn" data-ag-close>Закрити</button></div>
            ${settings.mode === 'off' ? '' : `<div class="ag-panel${settings.halted ? ' is-risk' : ''}"><p><strong>${settings.halted ? 'Усіх агентів спинено' : 'Спинити всіх агентів'}</strong></p><p>${settings.halted ? 'Нові дії не виконуються, роботи збережено.' : 'Жодної нової дії, поки не запустите знову. Роботи й результати збережуться.'}</p>
                <div class="ag-actions"><button type="button" class="ag-btn${settings.halted ? '' : ' is-danger'}" data-ag-halt="${settings.halted ? 'no' : 'yes'}"${ui.busy ? ' disabled' : ''}>${settings.halted ? 'Запустити знову' : 'Спинити всіх'}</button></div></div>`}
            <details class="ag-more" data-ag-safety${ui.reviewOpen ? ' open' : ''}><summary>Огляд безпеки за 7 днів</summary>${ui.reviewError ? errorBox(ui.reviewError, '<div class="ag-actions"><button type="button" class="ag-btn" data-ag-safety-again>Спробувати ще раз</button></div>') : ui.review ? reviewHtml(ui.review) : loading()}</details>
            <details class="ag-more" data-ag-journal${ui.journalOpen ? ' open' : ''}><summary>Журнал дій агентів</summary>
                <label class="ag-check"><input type="checkbox" name="deny"${ui.onlyDeny ? ' checked' : ''}><span>Лише відмови</span></label>
                ${ui.journal ? journalHtml(ui) : loading()}</details></form>`;
    }
    /** Who did it, and for whom when that is somebody else: a manager may take away the schedule of another person, and a schedule begins by itself. */
    const whoDid = row => [row.actor_name, row.initiator_name && row.initiator_user_id !== row.actor_user_id ? `${row.kind === 'schedule' || row.code === 'scheduled' ? 'від імені' : 'доручення від'}: ${row.initiator_name}` : ''];
    const journalHtml = ui => (ui.journal.length ? `<ol class="ag-journal">${ui.journal.map(row => { const [label, tone] = DECISIONS[row.decision] || [row.decision, '']; return `<li>${chip(label, tone)}<span>${esc(row.label)}${row.reason ? `<small>${esc(row.reason)}</small>` : ''}<small>${esc([row.agent_name, ...whoDid(row), row.task_id ? `задача №${row.task_id}` : '', momentText(row.at)].filter(Boolean).join(' · '))}</small></span></li>`; }).join('')}</ol>${ui.more ? '<button type="button" class="ag-btn is-small" data-ag-journal-more>Показати ще</button>' : ''}`
        : '<p class="ag-note">Записів ще немає.</p>');

    async function openSettings({ safety = false } = {}) {
        const ui = { busy: false, error: '', settings: null, people: [], mode: 'off', pilot: [], journal: null, onlyDeny: false, journalOpen: false, more: false, review: null, reviewError: null, reviewOpen: safety };
        const { body } = openDialog({ title: 'Налаштування агентів', className: 'is-narrow', canClose: () => !ui.busy });
        body.innerHTML = loading();
        const draw = () => {
            // The answer comes while the person stands on the heading they have opened.
            const at = [...body.querySelectorAll('summary')].indexOf(document.activeElement);
            body.innerHTML = settingsHtml(ui);
            body.querySelectorAll('summary')[at]?.focus({ preventScroll: true });
        };
        const take = ({ settings }) => { ui.settings = settings; ui.mode = settings.mode; ui.pilot = settings.pilot.map(person => person.id); };
        try {
            const [settings, people] = [await request('/settings'), await request('/people')];
            take(settings);
            ui.people = people.people;
            if (!ui.pilot.length) ui.pilot = [AppState.currentUser.id];
        } catch (error) { body.innerHTML = errorBox(error); return; }
        async function save(payload, done) {
            ui.busy = true; ui.error = '';
            draw();
            try {
                take(await request('/settings', { method: 'PUT', body: payload }));
                notify(done);
                void load({ fresh: true });
                window.dispatchEvent(new CustomEvent('agent-work:status'));
            } catch (error) { ui.error = error.message; }
            ui.busy = false;
            draw();
        }
        async function readJournal(more = false) {
            const last = more && ui.journal?.length ? ui.journal[ui.journal.length - 1].id : '';
            try {
                const { items } = await request(`/audit?${new URLSearchParams({ ...(last ? { before: last } : {}), ...(ui.onlyDeny ? { only: 'deny' } : {}) })}`);
                ui.journal = more ? [...ui.journal, ...items] : items;
                ui.more = items.length === 100;
            } catch (error) { ui.error = error.message; ui.journal = ui.journal || []; }
            draw();
        }
        async function readReview() {
            ui.reviewError = null;
            try { ui.review = await request('/safety'); } catch (error) { ui.reviewError = error; }
            draw();
        }
        body.addEventListener('change', event => {
            if (event.target.name === 'mode') { ui.mode = event.target.value; body.querySelector('[data-ag-pilot]').hidden = ui.mode !== 'pilot'; }
            if (event.target.name === 'pilot') { ui.pilot = [...body.querySelectorAll('[name="pilot"]:checked')].map(box => Number(box.value)); body.querySelector('[data-ag-pilot] legend').textContent = `Люди (${ui.pilot.length})`; }
            if (event.target.name === 'deny') { ui.onlyDeny = event.target.checked; ui.journal = null; void readJournal(); }
        });
        body.addEventListener('toggle', event => {
            if (event.target.matches('[data-ag-safety]') && ui.reviewOpen !== event.target.open) {
                ui.reviewOpen = event.target.open;
                if (ui.reviewOpen) void readReview();
            }
            if (!event.target.matches('[data-ag-journal]')) return;
            ui.journalOpen = event.target.open;
            if (ui.journalOpen && !ui.journal) void readJournal();
        }, true);
        body.addEventListener('click', event => {
            const halt = event.target.closest('[data-ag-halt]')?.dataset.agHalt;
            if (halt) void save({ halted: halt === 'yes' }, halt === 'yes' ? 'Усіх агентів спинено' : 'Агенти знову працюють');
            if (event.target.closest('[data-ag-journal-more]')) void readJournal(true);
            if (event.target.closest('[data-ag-safety-again]')) void readReview();
        });
        body.addEventListener('submit', event => { event.preventDefault(); if (!ui.busy) void save({ mode: ui.mode, pilotUserIds: ui.pilot }, 'Збережено'); });
        draw();
        if (!safety) return;
        await readReview();
        body.querySelector('[data-ag-safety]').scrollIntoView({ block: 'start' });
    }

    // ── The page itself ──
    function onClick(event) {
        const press = event.target.closest('[data-ag-action]');
        if (!press || press.disabled) return;
        const { agAction: action, id } = press.dataset;
        const link = press.tagName === 'A';
        // A link opened in a new tab by the person stays a link.
        if (link && (event.metaKey || event.ctrlKey || event.shiftKey)) return;
        if (link) event.preventDefault();
        const post = (path, payload = {}) => () => request(path, { method: 'POST', body: payload });
        const halt = halted => act('halt', () => request('/settings', { method: 'PUT', body: { halted } }), 'Агенти знову працюють');
        const run = {
            open: () => openWork(id), give: () => openDelegate({ source: { kind: 'agents_page' }, agentId: Number(id), onDone: () => void load() }),
            answer: () => answer(press.dataset.question, press.dataset.answer, (work, done) => act(Number(id), work, done)),
            approve: () => act(Number(press.dataset.work), post(`/approvals/${id}/decision`, { decision: 'approve', factsHash: press.dataset.hash }), 'Погоджено'),
            reject: () => act(Number(press.dataset.work), post(`/approvals/${id}/decision`, { decision: 'reject', factsHash: press.dataset.hash }), 'Відхилено'),
            retry: () => act(Number(id), post(`/delegations/${id}/retry`), 'Агент спробує ще раз'),
            card: () => openCard(id), ready: () => addReady(id),
            rule: () => openRule(id), 'new-rule': () => openRule(),
            'rule-status': () => act(`rule:${id}`, post(`/schedules/${id}/status`, { status: press.dataset.status }), press.dataset.status === 'paused' ? 'Розклад поставлено на паузу' : 'Розклад знову працює'),
            new: () => openAgent(), settings: () => openSettings(), safety: () => openSettings({ safety: true }), unhalt: () => halt(false), reload: () => { state.error = null; paint(true); void load({ fresh: true }); },
            view: () => { state.view = id; if (id === 'closed') state.closed = null; paint(true); void load(); },
            more: async () => {
                const list = state.view === 'closed' ? state.closed.items : state.data.work;
                const next = await request(`/delegations?${new URLSearchParams({ state: state.view, before: list[list.length - 1].id })}`).catch(error => { notify(error.message, 'error'); return null; });
                if (!next) return;
                if (state.view === 'closed') state.closed = { items: [...list, ...next.items], next: next.next }; else { state.data.work = [...list, ...next.items]; state.data.next = next.next; }
                paint(true);
            }
        }[action];
        if (run) void run();
    }

    /** One ready agent or all of them. The menus of the site learn at once that there is somebody to give work to. */
    async function addReady(id) {
        await act('ready', () => request('/agents/ready', { method: 'POST', body: id === 'all' ? {} : { roleKey: id } }), id === 'all' ? 'Команду агентів додано' : 'Агента додано');
        // The answer may be lost although the agents were added: then the page shows them, and a refusal beside them would be untrue.
        const left = state.data?.ready || [];
        if (state.errors.has('ready') && !(id === 'all' ? left.length : left.some(agent => agent.roleKey === id))) { state.errors.delete('ready'); paint(); }
        state.status = await status({ fresh: true });
        window.dispatchEvent(new CustomEvent('agent-work:status'));
    }

    async function initShell() {
        const target = content();
        try {
            const user = await apiVerifyToken();
            if (!user) {
                if (!handleTransientAuthSessionBootstrap({ retry: init, target })) showLoginScreen();
                return false;
            }
            if (!await hydrateActionPermissions(user)) {
                if (isApiAuthSessionFailureTerminal(getApiAuthSessionFailure())) return false;
                showAuthenticatedPageShell({ markRuntimeReady: false });
                renderPermissionBootstrapError({ target, retry: init });
                return false;
            }
            AppState.currentUser = user;
            document.getElementById('currentUser').textContent = user.name || user.username || '';
            showAuthenticatedPageShell();
            return true;
        } catch (error) {
            if (error?.code === 'auth_session_terminal' || isApiAuthSessionFailureTerminal(getApiAuthSessionFailure())) return false;
            if (!handleTransientAuthSessionBootstrap({ error, retry: init, target })) {
                showAuthenticatedPageShell({ markRuntimeReady: false });
                renderAuthSessionBootstrapError({ target, failure: { status: 0, retryable: true, stage: 'page-bootstrap' }, retry: init });
            }
            return false;
        }
    }

    async function init() {
        if (!await initShell() || started) return;
        started = true;
        const target = content();
        target.addEventListener('click', onClick);
        target.addEventListener('input', event => { if (event.target.dataset.agDraft) state.drafts.set(event.target.dataset.agDraft, event.target.value); });
        target.addEventListener('submit', event => {
            event.preventDefault();
            const form = event.target;
            if (form.dataset.agForm === 'answer') void answer(form.dataset.question, form.querySelector('textarea').value, (work, done) => act(Number(form.dataset.id), work, done));
        });
        document.getElementById('agentsGive').addEventListener('click', () => void openDelegate({ source: { kind: 'agents_page' }, onDone: () => void load() }));
        // The switch and the journal are for people with 'agents.settings.manage'; rights of a team agent for 'agents.manage_team'.
        document.getElementById('agentsSettings').addEventListener('click', () => void openSettings());
        document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
        window.addEventListener('online', () => void load());
        await load({ fresh: true });
        const params = new URLSearchParams(window.location.search);
        if (state.status?.canSwitch && params.get('safety') === '1') { setAddress(null); void openSettings({ safety: true }); }
        else if (state.status?.enabled && /^\d{1,9}$/.test(params.get('work') || '')) void openWork(params.get('work'));
        else if (state.status?.enabled && params.get('new') === '1') { setAddress(null); void openAgent(); }
        else if (state.data && /^\d{1,9}$/.test(params.get('schedule') || '')) openRule(params.get('schedule'));
    }

    document.addEventListener('DOMContentLoaded', init);
})();
