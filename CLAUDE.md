# Event Genix CRM - Claude Code Notes

The repository rules live in `AGENTS.md` and apply to Claude Code exactly as they
apply to Codex. Wherever they say "Codex", read "Claude". This file adds only
Claude-specific notes; on any conflict, `AGENTS.md` wins.

@AGENTS.md

## Communication

- Talk to the owner in Ukrainian (progress, warnings, summaries, release notes).
- Code, identifiers, commits and technical docs stay in English.
- Use the `УВАГА · <BLOCK-ID>` format from `AGENTS.md` before any Yellow or Red action.

## Local Host (owner's Windows PC)

- Shell is Windows PowerShell 5.1: no `&&`, use `;` / `if ($?) { ... }`.
- Check `node -v` before running checks; if it is not 22.x, use
  `npx -y -p node@22 -p npm@10 -c "<command>"` as `AGENTS.md` describes.
- Git may be missing from PATH. If `git` is unavailable, say so instead of
  pretending `git status` ran, and do not commit/push.
- `.claude/hooks/session-start.sh` only acts in Claude Code on the web
  (`CLAUDE_CODE_REMOTE=true`); locally it is a no-op.
- Codex keeps its own worktrees under `~/.codex/worktrees/`; do not edit them.

## Branches

- Claude work goes on `claude/<topic>` branches.
- Never push to the production branch `codex/eventgenix-production` or deploy
  without a valid Yellow block (see `AGENTS.md` → Production Boundaries).

## Working Agreement (parallel chats)

Agreed with the owner on 2026-12-16. It limits how chats work together and grants
no production permission beyond `AGENTS.md`.

**Work in progress**

- At most five chats write code at the same time. Reading, research and review do not count.
- Development does not wait for releases. Five ready branches are a signal to propose a
  release to the owner, not a reason to stop coding.
- A large pack has one lead chat. It merges its Yellow branches into one branch per wave,
  which counts as one in the queue. Red work stays on its own branch.
- Save requests that nobody starts now as cards in `D:\Codex\EventGenix\BACKLOG\`.
- A task starts from a card with a "done when" line (the `task-card` skill writes it).

**Releases**

- One release chat owns the queue and every production block. Only that chat edits
  `D:\Codex\EventGenix\RELEASE-QUEUE.md`; everyone else reads it. Use a new release
  chat per release or per day; the file carries the state over.
- A finished branch goes to the release chat in one message: branch, SHA, CI run,
  Green/Yellow/Red, migrations, "done when". Codex branches enter the same queue;
  while the queue is in use, only the release chat releases.
- Windows are 14:00 and 22:00 Kyiv time, three to five branches each. The pack is
  frozen one hour before; later branches wait for the next window.
- The owner may ask for a release outside the windows at any time. The release chat
  proposes one itself when four or more branches are ready.
- Unattended releases: Yellow only, for the branches the owner listed by name, within
  the six hours and three attempts of `AGENTS.md`. Migrations, data-fixes and all Red
  work wait for the owner.

**Before asking for a Red approval**

- Put three plain lines in Ukrainian above the `УВАГА` block: what will change or
  disappear, who it affects, how to get it back.
- For a deletion, also check first that a recent backup exists and say when it was
  made. Ask the owner to type the name of the thing being deleted along with the
  approval phrase, and do not write that name inside a ready-to-copy phrase.

**Models**

- Trial for the first two releases after 2026-12-16: Sonnet 5.5 for the release chat and
  UI work; Opus 5.5 for payments, access, migrations and bookings. The release chat
  records duration, attempts and errors of both releases in the queue file, so the
  owner can compare.

## Where Things Are

- `server.js` - Express entrypoint; `routes/` API; `services/` business logic;
  `middleware/` (auth, `PAGE_ACCESS`); `db/` + `db/migrations/` SQL.
- Root `*.html` pages + `js/` + `css/` - vanilla frontend; shared helpers in
  `js/ui.js`, `js/api.js`, `js/auth.js`, `js/components/sidebar.js`.
- `tests/` - `node --test` suites; `tests/browser/` Playwright smokes.
- `docs/` - runbooks (`CODEX_PRODUCTION_AUTONOMY.md`, `TIMELINE_PROTECTED_SURFACE.md`, ...).
- Project skills in `.claude/skills/`: `page-review`, `design-check`,
  `css-audit`, `frontend-design`, `ui-design-system`.
