# MOB-10 hand-off: `/tasks` links in files owned by other chats

Decision E-1 (option A): non-managers land in «Мій день» (`/profile?tab=myday`), not in the Task Center.
Managers keep `/tasks`. Server access to `/tasks` is unchanged.

Shared helper (loaded with `js/components/sidebar.js`, available on every page that has the sidebar):

```js
window.CrmTaskEntry.href('/tasks?view=my')          // manager/unknown: unchanged; non-manager: '/profile?tab=myday'
window.CrmTaskEntry.href('/tasks?open=42&businessContext=dar') // non-manager: '/profile?tab=myday&open=42&businessContext=dar'
```

Use it as `window.CrmTaskEntry?.href?.(url) || url`. Static anchors can carry `data-task-entry="/tasks"`;
the sidebar rewrites their `href` when the scope becomes known. Manager signal: `GET /api/tasks/permissions`
(`canAssignAnyone || taskVisibility in all|department`), cached per user+role in `sessionStorage`
(`eg_task_entry_scope_v1`). Until it is known the link stays `/tasks` (no regression for managers).

## js/dashboard-page.js (owner: dashboard stream)

| Line | Current | Recommendation |
|---|---|---|
| ~4635 | `tasks: '/tasks'` | wrap with `CrmTaskEntry.href` where it becomes a link |
| ~7441 | `href: '/tasks'` | `CrmTaskEntry.href('/tasks')` |
| ~7645 | `card.href \|\| '/tasks'` (risk cards) | wrap the fallback only |
| ~7682 | «Всі задачі →» `/tasks` | `CrmTaskEntry.href('/tasks')`; label «Мій день →» for non-managers |
| ~7794 | `dashboardHrefWithParams('/tasks', { dashboardFilter: 'my-overdue' })` | non-manager: `/profile?tab=myday` (My Day has the overdue bucket); no `focus` param exists yet |
| ~7876 | «Відкрити повну сторінку задач» | wrap |
| ~7934 | «Перевірити задачі →» | wrap |
| ~8249 | `DEFAULT_LINKS.warning = '/tasks'` | wrap at use |
| ~8522 | footer `/tasks` | wrap |
| ~9392 | `location.href = dashboardHrefWithParams('/tasks', { open: id })` | wrap: non-manager gets `/profile?tab=myday&open=ID` |
| ~9439 | «Відкрити на сторінці задач» | wrap |

## js/profile-page.js (owner: profile stream)

| Line | Current | Recommendation |
|---|---|---|
| ~4651 | `/tasks?view=my&open=ID` («Переглянути історію перенесень») | The page already is «Мій день»: use `TaskLinks.taskUrl(taskId)` / `/profile?tab=myday&open=ID` for everyone, or `CrmTaskEntry.href(...)` |

## Not changed in this branch (reason)

- `js/chat-page.js:1887` `/tasks?assignee=<user>`: lists a colleague's tasks (manager view), not «my task».
- `index.html:1555` `/tasks?rules=1`: automation-rule settings, Task Center only; no My Day equivalent.
- `js/crm-feature-registry.js:164,176`: shared with the server-side assistant and consumed by the header search in `js/auth.js` (Red area). Needs a consumer-side rewrite there.
- «Мій день» has no URL hint to focus the overdue bucket; the widget link is plain `?tab=myday`.
