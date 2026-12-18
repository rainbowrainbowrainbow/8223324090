/* Chat app mode: the "Genix Чат" Home Screen app (chat-manifest.json, start_url /chat?app=chat)
 * remembers that it is the chat app and hides the other CRM sections in the menu.
 * Runs before auth.js and never does anything in a normal browser tab or in the full-CRM icon. */
(function () {
    'use strict';
    var KEY = 'crm:chat-app';
    try {
        var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
            || window.navigator.standalone === true;
        if (!standalone) return;
        if (/[?&]app=chat(?:&|$)/.test(window.location.search)) window.localStorage.setItem(KEY, '1');
        if (window.localStorage.getItem(KEY) === '1') document.documentElement.classList.add('chat-app-mode');
    } catch (e) { /* storage blocked: keep the normal CRM menu */ }
}());
