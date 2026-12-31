# AI agents in the CRM: section «Агенти» and «Доручити агенту»

Owner's order: 2026-12-29, package «AI agents» (concept v1.2 and its decisions). Access record:
`docs/access-decisions/ACCESS-2026-12-30-ai-agents.md`. On in the park from the start, off in every other business until a director turns it on there
(owner, 2026-12-31). No model is connected yet, and the page says so.

## What it does

An agent is a separate participant with an owner, rights and tasks. A person gives it work from the page «Агенти», a task or a chat message,
sees what it did and what waits for a decision. The work is always an ordinary CRM task: there is no second task manager, and only a person closes a task.

| Word | Meaning | Where |
|---|---|---|
| agent | who works; never a row of `users` or `staff` | `ai_agents` |
| owner | the person whose agent it is | `ai_agents.owner_user_id` |
| initiator | who gave the work, taken from the session; the author of a message is only the author of a text | `ai_agent_delegations.initiator_user_id` |
| responsible | who answers for the task | `tasks.owner_user_id`, no copy |
| part | a step one agent asked another one for, with its own task | `parent_id`, `root_task_id`, `step_key` |

Code: `services/agentWork/` (other sections use only its `index.js`), `routes/agent-work.js`, `agents.html`, `js/agents-page.js`, `js/agent-delegate.js`
(window and requests, `window.AgentWork`), `css/agents.css` for the page, `css/agent-delegate.css` for the pages of others.

## The only door

`gateway.perform()` runs every action of an agent in one transaction. All of this is read from the database at that moment, and anything unclear is a refusal:

1. the run is alive: its claim token and lease, the work, the agent, the task and the switch of the section;
2. the owner and the initiator still work in this business and have the section;
3. the action exists, belongs to this business and is given to this agent;
4. the owner may do it, and so may the initiator;
5. every record the call names is of this company, and both people may touch this very record;
6. an approval, when the action needs one;
7. after the action: every record its answer comes from is of this company. A foreign one undoes everything.

A change needs a step key. The same key with the same data gives the stored answer, with other data `key_reused`. Every call leaves one line in `ai_agent_audit`.

The words of people reach an agent only in the field `untrusted`. They are material to read and give no rights: what an agent was talked into meets the same seven questions.

## Actions

A section adds a file with definitions and one line in `services/agentWork/actions/index.js`. A definition with a mistake is left out, so a mistake closes and never opens.

```js
{
  key: 'suppliers.match', title: 'Підібрати постачальника',
  risk: 'ordinary',                 // ordinary | sensitive (the responsible person allows) | critical (holders of a right allow)
  writes: false,
  requires: { page: '/warehouse', actions: ['warehouse.procurement.manage'] },   // keys of the registry, never roles
  reveals: { page, actions },       // optional: the right to read in a report what this action has brought, when it differs from `requires`
  personOnly: 'Замовляє людина…',   // optional: only people do it. The agent hears these words, the call is written down, nobody can give this right to an agent
  businesses: ['event_genix'],      // null = any; records without a mark of their company need a list here
  audience: 'task',                 // group | task | private: who will read what it writes
  normalize(input),                 // the only shape that goes further; throws code 'bad_params'
  resource(params, work),           // { type, id }: a number of a record or a fixed word, never words of the agent
  records(params, work),            // optional: other records the agent named
  authorize({ db, user, businessContext, params, work }),        // asked for the owner and for the initiator apart
  approval: { permission, facts(params, { db, businessContext, work, principal, people }) },   // facts come from the CRM
  execute({ db, principal, people, businessContext, params, work, idempotencyKey, afterCommit })   // → { summary, data, untrusted?, sources }
}
```

`db` is the open transaction. Notices go into `afterCommit`. `sources` is required, also when empty. Unknown is `null` and a line in `unknown`, never zero.
An action that makes a record answers with its address inside the CRM in `data.url` and with one line for a person in `summary`: the page of the work shows both under
«Записи в CRM», from the receipt of the CRM and not from the words of the agent (`views.madeBy`).

A draft of a purchase (`procurement.prepare_draft`) is within the role «Закупівлі»: the agent prepares it itself and asks for its approval. Approving and ordering is for people only
(`procurement.place_order` has `personOnly`). Decided on 2026-12-30 by the coordinator, the owner may change it.

Now in the registry: `tasks.read`, `tasks.create_for_person`, `tasks.move_due`, `chat.read_source`, `stock.snapshot`, `procurement.open_items`, `repairs.find_open`,
`repairs.people`, `repairs.create`, `agents.delegate`. Suppliers and purchase drafts come with the branch of suppliers. No action can pay, order, send a message
outside, change rights or remove data.

## States

`queued` → `running` → `needs_input` · `needs_approval` · `waiting_agents` · `ready_for_review` · `failed`; `paused`; closed: `accepted`, `stopped`.
One open work per task and per source. Returning a report starts a new round of the same work. Accepting completes the task by its ordinary rules, in the name of the person,
and closes the parts. A task closed by hand ends the work within a minute. A report closes the parts nobody waited for.

## Who decides

The responsible person → when they left or may not read the data, the one who gave the work → the managers of agents. The same order for a question, a sensitive step
and the acceptance (`views.whoDecides`). So nothing waits for nobody, and nobody is asked instead of another. Managers may also accept what they may read; everybody else sees the state and no words.

A report is read by people with a part in the work who hold every right its data came from (`readers.js`), and, when it began in a closed chat, only by people of that chat and the initiator.

## Approvals

`approvals.js` and `action_approvals` serve people without agents too. An approval holds the facts a person saw and every parameter of the call: another sum, item,
supplier or version gives another hash. It works once, for 24 hours, only while the person who gave it still has the right and, for a sensitive step, still answers for the task.
One thing has one live request: another agent hears `approval_busy`, a person's request replaces the request of an agent. An agent can ask and never answer.
Requests of other sections are shown in «Потребує моєї уваги» with a link to their page (`approvalPlaces.js`) and are decided only there.

## Chat

- «Доручити агенту» in the menu of a message: whose words, similar open tasks, the agent, title, date, plan. A repeated press or a lost answer gives the same work.
- One card under the message changes its state (`chat_record_cards.kind = 'agent_work'`); the agent writes nothing into the chat. Everybody in the chat sees the name of
  the agent and the state. The task, its parts and links are only for those who see the task; a private task leaves no trace.
- The short movement of the card is shown once, only when a run has really started, and never with reduced motion.
- **Closed chats.** Only chats every employee is in are open. From any other one the task gets no quote, and a change others can read is refused with `private_words` when it
  repeats four words in a row, a phone or card number, or a sum next to one of its words, also with look-alike letters. Retelling in other words no program can catch.
- Personal cards «Агент чекає на вас» go only to the person who decides, 09:00–20:00 Kyiv; signs of danger at any hour.

## Dates

`ask` never guesses, `template` and `auto` show the day before the press. A task is `fixed`, `flexible` (to a named day) or `auto`. An agent moves a date only forward, at most seven
days from the day a person has set, in any number of steps; every move is in the history of the task.

## A schedule

«За розкладом» on the page «Агенти» (`schedules.js`, table `ai_agent_schedules`): the same work on chosen days of the week at a time on the clock in Kyiv, with an optional last day. A schedule only presses
«Доручити» for the person who has made it: the start goes through the same `delegate()` with the rights this person and the agent have at that moment, the person answers for the task.

- The minute job of agents starts what is due. A day begins at most once: its key is `schedule:<id>:<day>`, so a second server, a crash after the start or another hour on the same day end in the same work.
- It never piles up. While the previous work is open, also a failed one or one nobody has accepted, the day is left out. Days that passed while nothing worked are not caught up; late on its own day it still begins.
- A pause of the agent leaves the day out. These stop the schedule until a person looks: the person has lost the section or `tasks.create`; the agent is disconnected or closed for them;
  the agent has lost rights or got another owner (`grant_version`). A stopped schedule is a line in «Потребує моєї уваги» and, in the park, a personal card 09:00–20:00. When the person has no section any more, the managers get the line.
- Off or «Спинити всіх»: nothing begins and nothing is settled, so on the same day it still begins after they are on again.
- What a person stops, removes or changes in the very second of the start does not begin: `delegate()` asks the schedule again (`stillDue`) under the locks of its transaction, together with the rights of the agent.
- The same schedule sent again, after a lost answer or from a second window, is still one schedule. A new agent works the same way: `POST /agents` with equal fields and rights gives the active agent the person already has.
- Only its own person changes it or starts it again, with `version`: a manager who could would give orders with the rights of somebody else. Managers of agents see every schedule of their company, may pause and remove it,
  and do not get the link to the work. At most 20 for a person, those that are over included. The journal says «Роботу почато за розкладом» without the name of somebody who pressed.
- A request cannot call itself a schedule: `source.kind` `schedule` is accepted only from `schedules.js`.
- When the clock is moved forward, an hour that does not exist becomes the next one; the hour that comes twice begins once.

## Limits

Depth 4, 12 parts and 60 runs in one work, 40 actions and 60 seconds in a run, 5 questions in a round, 3 attempts, then a person. One work at a time and 50 runs a day for a new agent;
a monthly budget is checked before a paid run. Passing work in a circle is refused. All limits are in `constants.js`.

«Спинити», «Пауза», «Від'єднати», a change of rights and «Спинити всіх» wait for the action in hand and close the next one; a late report is not taken. The owner who left loses
the agents for good, one who lost the section has them paused; the unfinished work goes to the managers with its history.

## Signals and the review of a week

Counted from the journal every time (`safety.js`), nothing is stored. Only numbers, names of agents and of actions; only for holders of `agents.settings.manage`, each in their own company.

| Signal: one agent, one Kyiv day | From | Told |
|---|---|---|
| `foreign_record`: a record of another company, asked for by an agent or touched by a faulty action | 1 refusal | at any hour |
| `private_words`: words of a closed chat on the way to a record others read | 1 refusal | at any hour |
| `after_stop`: calls after a stop, a pause, a change of rights or the end of the task | 5 refusals | 09:00–20:00 Kyiv |
| `tries`: an unknown action, no right, no access, no such record, the same request after «Відхилити» | 5 refusals | 09:00–20:00 Kyiv |

- Every signal is about something the CRM has **refused**. One ordinary refusal is not a signal: an agent has its own rights and so have its two people.
- About a foreign record the agent hears the same `record_not_found` as about none; only the journal knows. A person of another company is not a signal, they may only have left this one.
- In the park a personal card comes right after the run (`chatCards/personalAgentSafety.js`), once for an agent, a kind and a day. From Monday 09:00 one more, about the last full week, if agents
  did anything in it. «Дар» has no chat, so there it is the page only.
- «Агенти»: a line on top with the dangerous tries of today, and «Налаштування» → «Огляд безпеки за 7 днів» (`/agents?safety=1`). The review also names what is worth a look: rights an agent has
  not used for 30 days, rights its owner has lost, an agent without work for 30 days, an agent whose owner has left, works that wait for a person longer than 3 days. A person decides; nothing is taken away by itself.
- Not recorded: who has read the journal and the review.

## API

`/api/agent-work/v1`, signed-in people only, one business at a time. While off, everything answers 404 `agent_work_disabled` except `/status` and, for those who
turn agents on, `/settings`, `/people`, `/audit` and `/safety`.

`GET /status`, `GET|PUT /settings`, `GET /people`, `GET /audit`, `GET /safety`, `GET /overview`, `GET /attention`, `GET|POST /agents`, `POST /agents/ready` (201, managers), `GET /agents/:id` (the card), `GET /agents/eligible`, `GET /agents/options`, `PATCH /agents/:id`,
`POST /agents/:id/status`, `POST /delegations/preview`, `GET|POST /delegations` (202), `GET /delegations/:id`, `POST /delegations/:id/decision|stop|retry`, `POST /questions/:id/answer`, `POST /approvals/:id/decision`,
`POST /schedules` (201), `PATCH /schedules/:id` (needs `version`), `POST /schedules/:id/status` (`active`, `paused`, `removed`). The list of schedules is in `/overview`.

Every decision carries what the person saw (`version`, `factsHash`), so an old screen changes nothing.

## Tables

552 `action_approvals`; 553 `ai_agents`, `ai_agent_grants`, `ai_agent_settings`; 554 `ai_agent_delegations`, `ai_agent_runs`, `ai_agent_questions`, `ai_agent_reports`;
555 `ai_agent_actions` (receipts), `ai_agent_events`, `ai_agent_audit` (append-only by a trigger). 556 `ai_agent_schedules`.
All empty after the migrations. 557 is not used.

`ai_agent_audit`: who, what, when, why refused; codes and numbers of the CRM only, any other text becomes `unknown`. The page shows the codes in words (`journalWords`), a code without words as it is. `ai_agent_events`: the course of the work, ids only.
It is not the common event bus, which every signed-in page can read.

Lock order: tree of the work → agent → run and works → approvals.

## Executors

An executor gets `{ work, tools, signal }`, has no database and no identity, and answers with one outcome (`executors/index.js`). Connected: `script`, ready steps without a model
and without payment. `mcp_events` (a personal agent) and `api` (a paid one) are names with «Потрібне налаштування»; the dispatcher does not start them.

## Incident center (another work, interface only)

A problem of an agent is passed by numbers: `{ source: 'agent_work', businessContext, delegationId, taskId, agentId, runId, auditId, code, at, reportedByUserId }`; the page to open is
`/agents?work=<delegationId>`. The incident keeps these ids on its side. No words of a report, a chat or an approval go with them: whoever opens the link sees what their rights allow.
Worth passing at once: the signals above that are told at any hour. The rest stays in the review.

## Launch of personal agents from outside: researched, not built

Read on 2026-12-30 in the documents of the vendors. Nothing here was tried: there is no account, no public address and no consent to pay.

| | What starts it | Limits that matter here |
|---|---|---|
| [MCP Events](https://modelcontextprotocol.io/extensions/events/overview) | the server tells the client: poll, push or webhook | [SEP-3415](https://modelcontextprotocol.io/seps/3415-events-extension) is Final, the extension is in beta, protocol revision 2026-07-28 or later. A webhook needs an authenticated principal |
| [ChatGPT tasks and dots](https://developers.openai.com/plugins/build/mcp-events) | an event of an MCP server, webhook only | cloud tasks and [dots](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot); several events may come as one run. The page does not say how writes are approved or what a run costs |
| [Claude Code in a terminal](https://code.claude.com/docs/en/mcp#mcp-events) | an event of an MCP server, [poll and push](https://modelcontextprotocol.io/extensions/client-matrix) | beta behind a variable, an open local session; connectors of claude.ai are not supported; stops after 20 answers without the person |
| [Claude scheduled tasks](https://code.claude.com/docs/en/routines) | a schedule (once an hour at most), a repository event, or a [POST with a token](https://platform.claude.com/docs/en/api/claude-code/routines-fire) | research preview; MCP events are not a trigger; no idempotency key, so a retry is a second run; 30 starts an hour; acts as the person |
| [Claude Managed Agents](https://claude.com/platform/claude-managed-agents) | our server, by API or schedule | beta; tokens and $0.08 for an hour of a session; tools of an MCP server ask for approval by default |

Assignment → claim → execution → one report without an open chat is proven only for our half, with the `script` executor. For a personal dot it looks possible by its documents and stays **BLOCKED**
until the owner allows what it needs: a public MCP address and OAuth ([requirements](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)), which is Red here, and a real account to try.

What is ready for it, and what is missing:

| Outside | In the CRM |
|---|---|
| event about new work | `ai_agent_events`: a stable id, numbers only. Missing: subscriptions with an owner, secret, term and end; signed delivery; a check of the address (https, no redirects, no inner networks) |
| identity of the agent | `ai_agents.id`, status, `grant_version`. Missing: an OAuth identity bound to it, tokens only for this address |
| claim | `dispatcher.claim`, token and lease: a repeated event finds nothing to take |
| tool calls | `gateway.perform`: the event itself gives no right |
| one report | `dispatcher.finish`: only the live claim, once |
| disconnect | the next call and the late report are refused. Missing: the end of the subscription outside |

Advice: begin with `api`, a paid executor inside our server. One key of the company, the same rights and stop, the budget in one place, and it works for people without a subscription of their own.
A personal dot is the second step: the person pays, but its memory and limits are not ours, and it needs the public address first. Before either one: a real model rephrases, so a person reads
what it writes for others; the key is a secret of production (Red).

## The start, the ready team and the prompt

- No row in `ai_agent_settings` means «on» in the park and «off» elsewhere (`settings.js`); a saved choice always wins. The dispatcher and the schedules ask the same rule in SQL (`workingSql`).
- Nothing is created by itself. A manager of agents adds the ready team (one agent for each role) with one press and becomes its owner, so the agents can do no more than this person.
  A second press or a lost answer adds nobody twice. While no agent takes work from a person, «Доручити агенту» is not offered to them.
- A shared agent takes work only from those who have the right its role needs (`ROLES[role].needs`).
- The card has the prompt of the agent (`prompt.js`), for its owner and the managers. It is built from the role and the permitted actions only: no words of people, names, numbers or keys.
  The prompt alone connects nothing: an outside AI does not see the CRM until there is a paid executor or an address with a login (both Red).

## A purchase sent by an agent

`procurement.request_approval { listId, totalPrice, reason? }` sends for approval only a draft made by the same work, with the very sum the agent has reported (`purchase_not_own`, `purchase_changed`).
`reason` may explain only a second order of the same goods, with the calculation; any other warning needs the words of a person (`purchase_needs_person`).
Who approves is decided by the section of purchases. The card of the request names the agent and the person behind it. Ordering is marked by a person; nothing is paid and nothing is sent to a supplier.

## Not done

- Work by an event of the CRM (a new booking, a low stock).
- An agent with a model, an address for outside agents, messages of agents in a chat.
- Reserves of the warehouse: the CRM has none, so the calculation says so.
- Purchases in «Дар»: the action exists only in the park.

## How to check

`npm run test:integration:agent-work` (the door with hijacked agents, the signals, the schedules, then the running app), `npm run test:browser:agent-work` (both scenarios by clicks; `AGENT_WORK_ENGINE=webkit`),
`node --test tests/agent-work.test.js tests/agent-work-actions.test.js`.

Rollback without a release: «Налаштування» → «Вимкнено». Rollback of the code: the previous application starts with these tables and does not read them; keep the journal.
