# Chat beside the working page

Owner, idea 22 of «Чат як Telegram», variant A «Поруч». The person opens the chat beside the page and keeps the open booking.
No migration, no change of access.

## What it is

- «Чат» and «Мої віджети» are two tabs of one right column. The edge of the page has a tab «Чат» with the number of unread messages.
- The chat is the ordinary chat page in a frame (`/chat?embed=1`), never a second chat. Drafts, sounds, rights and limits are its own.
- The timeline, the schedule and the tasks make room for the column from 1024 px; below 1200 px the menu folds to icons meanwhile.
  Other pages and narrower tablets get the column over the page. The timeline scrolls sideways instead of squeezing the hours.
- The booking panel stands to the left of the column. Up to 1024 px, or where both do not fit, the column steps aside while the
  booking is open and comes back after it.
- Another section opens with the same conversation. It does not take the keyboard from the page. This is remembered for one
  browser tab and one person.
- A link in the chat to another section opens in the page beside it. The usual question about unsaved changes is asked first.
- «Відкрити чат на весь екран» and the «Чат» row of the menu open the full chat page. Phones have no column: nothing is loaded there.

## One message, one sound, one unread

- The open conversation beside a page counts as read only when the person is in the chat (`document.hasFocus()` of the frame). Until
  then a message is +1 and one sound, without a banner over the conversation.
- The page takes the unread numbers from the open chat (`CrmSideChat.noteUnread`).
- Several tabs share one sound: `SoundEngine._claim`, and a browser lock for tabs that get the message in the same moment.
- A page with the chat holds two live connections, so the server allows ten per person instead of five.

- While the column is closed, shows the widgets or steps aside, the chat keeps its size and is only not seen. Who was at the end
  comes back to the newest message; who was reading above stays there and has the «Нові» button. Nothing is read meanwhile.

## Code

- `js/crm-day-panel.js` owns the column; `js/crm-side-chat.js` and `css/crm-side-chat.css` are the chat tab, loaded from 769 px.
- `js/chat-side-mode.js` runs in the frame: links, theme, the open conversation, unread numbers, Back.
- Access is the rule of the «Чат» row of the menu (`Sidebar.canOpenItem`); the server decides about every conversation as before.

## Not done

- Pages do not receive chat messages live while the column was never opened there: the number is as fresh as in the menu today.
- An unsent file, voice message or scroll position stays while the column is closed, but not after going to another section.

Check: `node --test tests/crm-side-chat.test.js`, `npm run test:browser:chat-side`.
Rollback: restore the previous application.
