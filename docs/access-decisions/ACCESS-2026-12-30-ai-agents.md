# ACCESS-2026-12-30-ai-agents — rights of AI agents and of people around them

- Finding: people want to give work to AI agents, but an agent has no place in the CRM: nobody owns it, its rights are not limited, and what it did is not written down
- Area: Задачі, Чат, Склад · Severity: High · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-30, by the implementation thread inside the package «AI agents» the owner ordered on 2026-12-29.
  The owner has not confirmed the defaults of this table yet; each of them is one line in `config/permissionRegistry.js`
- Source: implementation branch `claude/ai-agents`, spec `docs/specs/agent-work.md`

## Decision

Everything is off until a director turns it on in «Агенти» → «Налаштування»: for chosen people or for everybody.
While it is off, the API answers 404, agents do nothing and nobody except a director sees a new entry in the menu.

| Right | Who by default | What it gives |
|---|---|---|
| page `/agents`, `agents.use` | every role of the staff | own agents, giving them work, own works and questions |
| `agents.manage_team` | creator, director | agents of the team: see, stop, pass on; the unfinished work of an agent whose owner has left |
| `agents.approve_critical` | creator, director; cannot be given to one person | approve money, rights, deletion, messages to the outside, when no section names its own right |
| `agents.settings.manage` | creator, director; cannot be given to one person | turn agents on and off, stop all of them at once, read the journal |

**An agent gets no right of its own.** Every action is allowed only when all of these agree at that very moment: the action is known;
this agent has it; the owner of the agent may do it; the person who gave the work may do it; every record belongs to the company of the work;
both people may touch this very record; an approval exists when the action needs one. An unknown action is refused.

The same check answers for an agent and for a person: where a section is closed to the person, it is closed to the agent
(for example the warehouse and purchases of another company).

**Who loses the right loses the agent.** When the owner or the person who gave the work has left the company or lost the section «Агенти»,
the running step is refused and its report is not taken. The agents of an owner who left are disconnected for good, the agents of an owner without the section
are paused; managers see the unfinished work and pass it on.

## Who decides about a piece of work

1. The person responsible for the task.
2. When they left or may not read the data of the work: the one who gave the work.
3. Otherwise the holders of `agents.manage_team`.

The same order for a question, for a sensitive step and for the acceptance of a report. The one who gave the work accepts nothing while the responsible person can.
Those who manage agents may accept, return or stop any work whose task and data they may see.
A critical step is allowed only by holders of the right it names (`agents.approve_critical` when it names none); holders see the facts of the request
also when the task itself is closed for them. Purchases are decided on their own page by the right of that section; here they are only shown to its holders.

## What others see

- In a chat: the name of the agent and the state of its work, under the message. The number of the task, its name, the parts and the links are
  only for those who see the task. A private task leaves no trace.
- A report and a question: the person responsible for the task, the one who gave the work, the owner of the agent and the managers of agents, and only while
  they still have every right the data of the report came from.
- Work that began in a chat not everybody reads: its report and questions are only for people of that chat and the one who gave the work. A director outside the chat
  sees the state and may stop the work, but not read it. The task gets no quote, and the words of such a chat are stopped on the way into records others read.
- An agent learns no more than its two people: the results of other parts come closed when one of them may not read their data.
- The journal has no words of messages and no contents of tasks, only who, what, when and why it was refused.

## Notes

- `agents.approve_critical` and `agents.settings.manage` are not in the list of personal exceptions (`configurable: false`).
- Rollback without a release: «Налаштування» → «Вимкнено». Rollback of the code: restore the previous application; the tables 552–555 stay and are not read.

## How to use this record

Tests that expect a refused action cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).

## 2026-12-30, second part: signals and the review of a week

No new right. Holders of `agents.settings.manage` (creator, director), who already read the journal, also get what is counted from it:

- «Налаштування» → «Огляд безпеки за 7 днів» and a line on top of the page «Агенти»; `GET /api/agent-work/v1/safety`, 403 for everybody else;
- a personal message «Безпека AI-агентів» in the park when the CRM has stopped an agent on the way to a record of another company or with words of a closed chat, and once a week.

Numbers and names of agents and actions only, each company apart. No words of messages, no names of tasks. A card opened after the right was lost shows nothing.

## 2026-12-30, third part: work by a schedule

No new right. A schedule starts work for one person, with what this person may do at that moment.

| Who | What they can do with a schedule |
|---|---|
| holders of `agents.use` and `tasks.create` | make one for themselves, with an agent they may give work to; change, pause, start again and remove their own |
| everybody else with the section | nothing: they do not see that it exists |
| holders of `agents.manage_team` (creator, director) | see all schedules of their company, pause and remove them. They cannot change one or start it again: it works with the rights of its person |

The schedule stops by itself when its person has lost the section or the right to create tasks, or when the agent is disconnected, closed for this person, has lost rights or got another owner.
Then its person sees it in «Потребує моєї уваги» and in a personal message; when they have no section any more, the managers of agents see it.
Rollback without a release: «Спинити всіх» or «Вимкнено», nothing begins. The table 556 stays and is not read by the previous application.

## 2026-12-31, fourth part: on in the park from the start

- Decided: 2026-12-31, by the owner: the section is released turned on, no AI is connected yet, and the page of an agent gives its prompt.

This replaces «Everything is off until a director turns it on» for the park only. Every other business stays off until its director turns it on. A saved choice always wins.
No new right.

| Who | What changes at once |
|---|---|
| every role of the staff in the park | the entry «Агенти» in the menu and the page; own agents, as in the table above |
| creator, director | «Додати всіх»: four ready agents, owned by the one who presses. Until then there are no agents and nothing works |
| holders of the right a role needs (purchases, warehouse, repairs, tasks) | give work to the shared agent of that role; the others see its card and cannot |
| owner of an agent, managers of agents | the list of permitted actions and the prompt in the card |

An agent may now send its own draft of a purchase for approval, when both people behind it may do the same. It cannot approve, order, pay or write to a supplier.
Who approves purchases does not change here.
Rollback without a release: «Налаштування» → «Вимкнено» or «Спинити всіх агентів».
