# Chat routes: who may call them and what a foreign id returns

Source: `routes/chat.js` on `claude/pkg4-e-server-0b6e02` (base: 0.86.19 plus the two branches of 0.86.20), 2026-12-19.
Search by path or function name; line numbers are left out because parallel branches edit the file.

## Checks every route passes first

Login (`authenticateToken`), the action `chat.access`, access to the `/chat` page, the `chat` business
surface and work module, and game-zone scope. Responses go through `projectParkChatResponse`
(503 `chat_projection_unavailable` if it cannot decide). Files under `/uploads` have their own guard,
`requireParkChatUpload` (404 `chat_upload_not_found`).

## Words used in the table

| Word | Server check | Foreign or hidden id |
| --- | --- | --- |
| reader | `canReadParkChatChannel` | 403 |
| member | `requireChannelMember` / `requireChannelMemberOrRespond` | 400 for a bad id, 403 for a foreign channel |
| message member | `getMessageForChannelMember` | 404 for missing, deleted, expired or still scheduled; 403 for a foreign channel |
| poll member | `getPollForChannelMember` | 404 missing, 403 foreign |
| own | the query is limited to `req.user.id` | 404, or "done" with nothing changed where noted |
| manager | `canManageChatChannel`: `chat.channels.manage` or the channel's creator; never for DM and assistant | 403 |
| moderator | `chat.messages.moderate` | 403 |
| announce | in an announcement channel: moderator or `chat.announcements.post` | 403 |
| block, rate | `respondIfChatBlocked`, `checkRateLimit` | 403 `chat_muted`, 429 |

## Channels

| Route | Who | Foreign id |
| --- | --- | --- |
| GET `/channels`, `/archived-channels`, `/unread`, `/search` | own readable channels | not in the list |
| POST `/channels` | any chat user; special kinds need `chat.channels.manage` | - |
| PATCH, DELETE `/channels/:id` | member and manager | 403 |
| POST `/channels/:id/restore` | decided in `restoreChannel` | 403 / 404 |
| POST `/channels/:id/join` | default public channels, or already readable | 403, 404 if missing or archived |
| GET `/channels/:id/members`, PUT `/channels/:id/mute`, PUT `/channels/:id/read` | member | 403 |
| POST `/channels/:id/members` | member and manager; the added person must be a chat participant | 403 |
| DELETE `/channels/:id/members/:userId` | yourself, or manager | 403 |
| GET `/channels/:id/substitutions` | member | 403 |
| GET `/channels/:id/read-receipts` | member; a moderator sees more | 403 |
| POST `/dm` | target must be a chat participant | 403 |
| POST `/booking-channel`, GET `/booking-channel/:bookingId` | visible booking, then member; creating also needs `edit_booking` | 404 |
| GET `/booking-channel/:bookingId/options` | visible booking, then member of an existing chat; people only with `edit_booking` | 404 |
| POST `/room-channels/init` | `chat.channels.manage` and timeline access | 403 |
| GET `/room-channels/:lineId/history` | member; bookings need the right to view details and contacts | 403 |

## Reading and sending messages

| Route | Who | Foreign id |
| --- | --- | --- |
| GET `/channels/:id/messages`, `/messages/after/:seq`, `/changes` | reader | 403 |
| POST `/channels/:id/messages` | reader, announce, block, rate; the quote must be live and from this channel | 403; quote: 400 `reply_unavailable` |
| POST `/channels/:id/upload`, `/ephemeral`, `/poll` | member, announce, block, rate (creating a poll then fails with 500: `chat_messages` has no `type` column; older defect, not fixed here) | 403 |
| POST `/channels/:id/schedule` | member, announce, block | 403 |
| GET `/scheduled`, PATCH, DELETE `/scheduled/:id` | own | 404 `scheduled_not_found` |
| GET, POST `/messages/:id/thread` | message member; posting also announce, block, rate | 403 / 404 |
| POST `/messages/:id/forward` | message member, reader of the target, announce, block, rate | 403 / 404 |
| PUT `/messages/:id` | message member and author; may write in the channel now; not a forwarded message | 403 / 404 |
| DELETE `/messages/:id` | message member; author or moderator | 403 / 404 |
| PATCH `/messages/:id/important` | message member and moderator | 403 / 404 |
| GET `/messages/:id/readers` | message member; author only | 403 / 404 |
| POST, DELETE `/messages/:id/reactions`, POST `/super-reaction`, POST `/remind` | message member | 403 / 404 |
| GET `/messages/:id/task-source` | reader, checked inside the service; a task only if it is visible to the caller | 200 with `available: false` and no message text |
| GET, POST `/channels/:id/pinned`, DELETE `/channels/:id/pinned/:messageId` | GET: any member. POST, DELETE: author or moderator, in a private dialog both people | 403 |
| POST `/polls/:pollId/vote`, GET `/polls/:pollId/results` | poll member | 403 / 404 |
| POST `/polls/:pollId/close` | poll creator | 404 |

Access at the moment a scheduled message is sent is covered by a separate branch (session
"scheduled access"), not by this one.

## Personal data, push and helpers

| Route | Who | Foreign id |
| --- | --- | --- |
| GET `/users` | chat participants only | - |
| GET `/users/:id/profile` | chat participant; phone and Telegram only for yourself or `hr.staff.view` | 404 |
| GET `/users/:id/last-seen`, `/online` | chat users | - |
| PATCH `/users/me/avatar`, `/users/me/status`, GET, PATCH `/preferences` | own | - |
| POST `/bookmarks` | message member | 403 / 404 |
| GET `/bookmarks`, DELETE `/bookmarks/:id` | own | delete reports success, nothing changes |
| GET, POST `/templates`, DELETE `/templates/:id` | own | delete reports success, nothing changes |
| GET `/tasks` | readable channels | not in the list |
| POST `/tasks` | `/tasks` page, member, message member | 403 / 404 |
| PATCH `/tasks/:id` | member; task participant or `tasks.review` | 403 / 404 |
| POST `/slash` | the capability of the module the command opens | 403 |
| POST `/assistant/reply`, `/assistant/transcript` | own assistant channel | 403 |
| POST `/push/subscribe` | own; endpoint must be a browser push service | 400 |
| DELETE `/push/unsubscribe`, POST `/push/check`, `/push/test` | own | nothing changes |
| GET `/push/status` | `manage_settings` | 403 |
| GET `/push/vapid-key`, `/features`, `/stickers`, `/gifs`, POST `/translate` | any chat user, no ids | - |
| GET `/stats/me`, `/stats/leaderboard` | stream B removes them, not reviewed here | - |

## Confirmed gaps closed in this branch

| Gap | Now | Test |
| --- | --- | --- |
| Client `metadata` was stored as sent, so server-made cards and the "forwarded" badge could be imitated | Whitelist in `services/chatMessageMetadata.js`; forwarding reads the source from the database | `chat-route-guards`, `chat-forward-readers-route` |
| Thread, self-destruct, poll and caption skipped some text, block or rate checks | Same checks as an ordinary message | `chat-route-guards` |
| Reminder and super-reaction looked the message up without the shared membership check | `getMessageForChannelMember` | `chat-route-guards`, `chat-reminders` |
| Deleted, expired and scheduled messages could still be acted on by id | 404 | `chat-route-guards` |
| Reaction, avatar and status values were not validated | Validated on the server | `chat-route-guards` |
| Link previews could be pointed at internal addresses, directly, by redirect or by DNS | `services/publicUrlGuard.js` | `chat-link-preview-guard` |
| A push subscription could name any address | Known browser push services only | `chat-push`, `push-self-check`, `chat-route-guards` |
| Reactions, typing names, profile fields and some ids reached the page as HTML | Escaped in `js/chat-page.js` | `chat-render-safety` |

## Owner decisions of 2026-12-19 (rights)

All three answer 403 with a Ukrainian text. Test: `chat-route-guards`.

1. Pinning and unpinning in groups and channels: the message's author or a holder of
   `chat.messages.moderate`. In a private dialog both people may (`respondIfPinForbidden`).
2. A person whose writing is blocked, or who may not post in an announcement channel, cannot edit
   their old messages there. Deleting an own message works as before.
3. A forwarded message cannot be edited, only deleted. The stored `metadata.forwarded` decides.
