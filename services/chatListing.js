'use strict';

// One rule for "is this chat in the conversation list?". The list (/api/chat/channels sends
// `listed` per chat) and the unread counter (/api/chat/unread) both ask here, so the counter
// can never show a number for a chat the person does not see.
// Input is a chat_channels row. The personal AI assistant dialog is opened from its own button.
function isListedChatChannel(row = {}) {
    const type = String(row.type || '').toLowerCase();
    const linkedEntityType = String(row.linked_entity_type || '').toLowerCase();
    const slug = String(row.slug || '').toLowerCase();
    const name = String(row.name || '').toLowerCase();
    return !(type === 'assistant'
        || linkedEntityType === 'assistant_dialog'
        || slug.startsWith('assistant-dialog-')
        // Older dialogs without a type; a group named «Помічники аніматорів» is an ordinary chat.
        || name === 'помічник'
        || name.includes('openclaw'));
}

module.exports = { isListedChatChannel };
