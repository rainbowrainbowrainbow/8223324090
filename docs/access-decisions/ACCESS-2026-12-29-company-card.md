# ACCESS-2026-12-29-company-card — made under a standing permission

- Finding: the panel «Компанія» of the auto catalogs edits the record that now feeds every page, print and message
- Area: Settings, catalogs · Severity: Medium · Red: no (access in code; no payments, accounts or sessions)
- Decided: 2026-12-29, by the coordinator (Claude), **not by the owner**
- Permission: the owner's standing permission of 2026-12-28 in the project instructions: access changes may be made in
  development without asking each time, with a separate reviewer, a way back and a line in the handoff.
  It is a general permission. The owner has not decided on this card; the coordinator tells him, and he may change it
- Source: branch `claude/company-card`, spec `docs/specs/company-card.md`

## Decision

| Who | What |
|---|---|
| holders of `manage_settings` in Park (creator, director) | new: read and change the company card in the settings |
| holders of `catalogs.manage` without `manage_settings`: vice_director, senior_manager, manager, art_director, marketer, accountant (admin and hr hold the action but cannot open `/designs`) | until the card is first saved in the settings: change name, address and phone in the auto catalogs, as before |
| the same people, after the card is first saved | narrowed: see these details in the auto catalogs with an explanation where they are changed; saving answers `403` |
| everybody else | no change |

Saving the panel itself does not count as saving the card, so nothing narrows until a holder of `manage_settings` acts.

## Rollback

In `canEditCatalogCompany` (`routes/catalogs.js`) leave only the `catalogs.manage` check. No data changes.
