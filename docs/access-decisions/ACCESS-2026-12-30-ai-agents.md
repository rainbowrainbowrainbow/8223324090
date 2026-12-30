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

## What others see

- In a chat: the name of the agent and the state of its work, under the message. The number of the task, its name, the parts and the links are
  only for those who see the task. A private task leaves no trace.
- A report and a question: the person responsible for the task, the one who gave the work and the owner of the agent, and only while they still have
  every right the data of the report came from.
- The journal has no words of messages and no contents of tasks, only who, what, when and why it was refused.

## Notes

- `agents.approve_critical` and `agents.settings.manage` are not in the list of personal exceptions (`configurable: false`).
- Rollback without a release: «Налаштування» → «Вимкнено». Rollback of the code: restore the previous application; the tables 552–555 stay and are not read.

## How to use this record

Tests that expect a refused action cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
