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
