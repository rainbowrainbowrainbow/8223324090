# ACCESS-2026-12-28-location-rounds-test — owner decision

- Area: Location rounds (QR)
- Decided: 2026-12-28, by the owner (Сергій)

## Decision

Location rounds are released as a one-person test. Only the owner account sees and uses the section, its tasks,
its reminders and its repair reports; the messages go to one closed chat. The team is connected later.

- `/api/location-rounds` needs `manage_settings` and the account saved in `location_round_settings.test_user_id`.
  Every other account gets `403`, also one whose role has `manage_settings`. No other section is narrowed.
- `TEAM_ACCESS` in `config/locationRounds.js` ends the test. After that the section follows the registry again.
- A new owner decision is needed to switch it on. Add a dated section below.

## 2027-01-01 — the owner connects the team

The owner decided to open location rounds to everybody at once. `TEAM_ACCESS` is now `true`.

- Every signed-in account with access to Event Genix sees the rounds as team tasks and its own part of the journal.
- Only an administrator on shift that day, or the fallback person of the round, may scan a code, close items and report a repair.
  Everybody else gets `403 ROUND_NOT_ON_SHIFT`.
- Rules, codes, zones, people, reminders, reports and the repair channel still need `manage_settings`.
- Rounds, reminders and reports go to the administrators on shift. Repairs are observed by the people chosen in the settings.
- To return to the one-person test, set `TEAM_ACCESS` to `false` and release. Columns and settings stay.
  Tasks created for the team stay visible to the team; close or cancel the open ones.
