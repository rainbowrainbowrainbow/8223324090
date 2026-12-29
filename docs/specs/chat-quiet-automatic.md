# Automatic messages of the CRM are quiet in shared chats

Owner decision, 2026-12-29: automatic messages come «без звуку і також, щоб воно не читалось у непрочитаних». The exceptions are
the reading of the coordinator of the project. No migration, no switch.

## What it does

In a shared chat a message the CRM writes by itself (a new booking, a payment, a change, a card, who came to work, a notice
about members, the moderator) makes no sound, no banner and no push. It is not in the number beside the chat, in the tab
«Непрочитані» or on the badge. The message itself, the preview in the list and the order of the chats stay as they were.

## What still counts

- Messages of people, also replies under an automatic message.
- An automatic message that mentions this very person (a row in `chat_mentions`): counts and rings for that person only. Today no
  automatic message mentions anybody.
- Personal chats, the cards of the conversation «CRM» and the answers of the assistant to a question.

## How

- One rule in two forms: `services/chatAutomatic.js`. `quietMessageSql` is a part of the unread count, `isAutomaticMessage` decides
  about the push (`chatMessageFanout`) and gives the pages `automatic: true`. The pages do not decide themselves.
- The jump to the first unread message leads to what a person wrote. When only automatic messages are on the first page,
  up to 500 older ones are loaded to find it.
- Old automatic messages stop counting right after the release: the count is always calculated.

## How to check

`npm run test:integration:chat-quiet-automatic`, `npm run test:browser:chat-quiet-automatic`. Rollback: restore the previous application.
