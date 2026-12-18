# Sound theme «Призма» (Prism)

Nine short WAV files in `sounds/prism/` (owner-approved, unchanged). One engine: `js/sound-engine.js`
(`SoundPolicy` = pure rules, tested in `tests/sound-prism-policy.test.js`; `SoundEngine` = browser player).

| Sound | Event | Where it is triggered | Default |
|---|---|---|---|
| message-dm | incoming direct message | `chat-page.js` `_soundIncoming`; `ws.js` on other pages | on |
| message-group | incoming message in group / channel / room / booking chat | same, max 1 per 8 s per chat | off |
| mention | @mention or reply to your message | `chat:mention` WS event; wins over the message sound | on |
| message-sent | send confirmed by the server (outbox ack) | `chat-page.js` `_settleOutboxEntry` | off |
| task-new | task assigned / added as co-assignee | `task:assigned` in `ws.js` | on |
| urgent | urgent task assigned | same event, wins over task-new | on |
| reminder | a task reminder fired | `task:reminder`, sent by `services/taskReminderSound.js` | on |
| error | final send failure or failed important action | outbox failure paths | on |
| task-complete | you completed a task | `playTask('task-complete')` | off |

Rules: own messages and the chat open in the focused window are silent; resync, history load, reconnect,
reactions, reads, typing and service updates are silent; one sound per event; one sound per device across tabs
(`eg_sound_claims` in localStorage); a system push is sent silent when a CRM tab is visible (`sw.js`).
Visible notifications never depend on sound settings.

Settings: personal settings → «Звуки та сповіщення» (`js/sound-settings-ui.js`), stored per user in
`user_sound_settings` (`/api/sound-settings`, migration 484). No row = never chose = Prism defaults.
Users with a legacy local choice keep their theme and all sounds.

Limits: pages without `js/ws.js` have no live sounds; booking reminders stay Telegram-only; browsers
need one user gesture before audio can play; iOS/PWA background push plays the system sound.
