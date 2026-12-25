
(() => {
    'use strict';

    const api = window.ChuwowPreview;
    if (!api) return;
    const tablist = document.querySelector('.content-tabs');
    const panel = document.getElementById('tab-chuwow');
    const tabs = [...tablist.querySelectorAll('.content-tab')];
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Контент-матриця');

    const paragraphs = {
        calendar: 'Календар контенту',
        posts: 'Всі пости',
        cards: 'Картки контенту',
        analytics: 'Аналітика контенту',
        accounts: 'Акаунти',
    };
    const panels = tabs.map(tab => {
        const id = tab.dataset.tab;
        const target = document.getElementById('tab-' + id);
        tab.id ||= 'content-tab-' + id;
        tab.type = 'button';
        tab.hidden = false;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', target.id);
        target.setAttribute('role', 'tabpanel');
        target.setAttribute('aria-labelledby', tab.id);
        target.tabIndex = 0;
        target.style.removeProperty('display');
        if (id !== 'chuwow') {
            const heading = document.createElement('h2');
            heading.textContent = paragraphs[id];
            const text = document.createElement('p');
            text.textContent = 'У цьому прев’ю тестові дані доступні у вкладці Chuwow.';
            target.replaceChildren(heading, text);
        }
        return target;
    });

    function select(tab) {
        tabs.forEach((item, index) => {
            const active = item === tab;
            api.setSelected(item, active);
            item.classList.toggle('active', active);
            panels[index].hidden = !active;
        });
    }

    api.setupTabs(tablist, select);
    select(tabs.find(tab => tab.id === 'content-chuwow-tab'));

    const theme = document.getElementById('preview-theme');
    theme.addEventListener('click', () => {
        const dark = theme.getAttribute('aria-pressed') !== 'true';
        theme.setAttribute('aria-pressed', String(dark));
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
        document.body.classList.toggle('dark-mode', dark);
    });

    const menu = document.getElementById('sidebarToggle');
    const sidebar = document.getElementById('sidebarNav');
    const overlay = document.getElementById('sidebarOverlay');
    menu.setAttribute('aria-controls', sidebar.id);
    function setMenu(open) {
        menu.setAttribute('aria-expanded', String(open));
        sidebar.classList.toggle('open', open);
        overlay.classList.toggle('hidden', !open);
    }
    setMenu(false);
    menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') !== 'true'));
    overlay.addEventListener('click', () => setMenu(false));
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
            setMenu(false);
            menu.focus();
        }
    });
})();

