// Shortcuts for a confirmed empty view. Roles choose copy, never entitlement.
window.EmptyStart = (() => {
    const suggestions = {
        director: ['/dashboard', [
            ['/staff', 'Перевірити графік', 'Хто працює на зміні'],
            ['/training', 'Відкрити навчання', 'Матеріали для команди']
        ]],
        manager: ['/dashboard', [
            ['/sales-funnel', 'Відкрити ліди', 'Звернення клієнтів'],
            ['/tasks', 'Переглянути задачі', 'План роботи команди']
        ]],
        animator: ['/tasks', [
            ['/training', 'Перевірити призначення', 'План навчання й відповідальний', '#onboarding'],
            ['/training', 'Відкрити матеріали', 'Інструкції для роботи']
        ]]
    };

    function links() {
        if (typeof Sidebar === 'undefined' || typeof getPermissionLifecycle !== 'function'
            || getPermissionLifecycle().status !== 'ready' || !AppState.currentUser
            || window.__crmBusinessNavigationPending || window.RolePreview?.getPreviewRole?.()) return [];
        const plan = suggestions[getEffectiveUserRole()];
        if (!plan || location.pathname !== plan[0] || location.search || location.hash) return [];
        // Same capability, module, visibility and business routing as the phone menu.
        const items = Sidebar.mobileItems();
        const result = [];
        for (const [key, title, description, hash] of plan[1]) {
            const item = items.find(entry => entry.key === key);
            if (!item?.href) continue;
            const url = new URL(item.href, location.origin);
            if (url.origin !== location.origin || url.pathname !== key) continue;
            if (hash) url.hash = hash;
            result.push({ href: url.href, title, description });
        }
        return result;
    }

    let current = null;
    let expanded = true;
    function clear() {
        if (current) expanded = current.open;
        current?.remove();
        current = null;
    }

    function render(anchor, empty) {
        const choices = empty && anchor ? links() : [];
        if (!choices.length) return clear();
        const signature = JSON.stringify(choices);
        if (current?.isConnected && current.dataset.links === signature) return;
        clear();
        current = document.createElement('details');
        current.className = 'empty-start';
        current.open = expanded;
        current.dataset.links = signature;
        current.innerHTML = '<summary>З чого почати<span aria-hidden="true"></span></summary><div></div>';
        for (const { href, title, description } of choices) {
            const link = document.createElement('a');
            link.href = href;
            const label = document.createElement('strong');
            label.textContent = title;
            const note = document.createElement('span');
            note.textContent = description;
            link.append(label, note);
            link.addEventListener('click', event => {
                if (!links().some(item => item.href === href)) {
                    event.preventDefault();
                    clear();
                }
            });
            current.lastElementChild.append(link);
        }
        anchor.before(current);
    }

    for (const event of ['permissions:lifecycle', 'rolePreviewChanged', 'workingRoleChanged',
        'crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged', 'popstate', 'hashchange']) {
        window.addEventListener(event, clear);
    }
    return { render, clear };
})();
