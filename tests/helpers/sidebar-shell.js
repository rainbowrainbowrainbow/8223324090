'use strict';

/** The profile menu of the left column: sign out, theme, settings, the app. */
async function openProfileMenu(page) {
    const card = page.locator('#sidebarIdentityCard');
    await card.waitFor({ state: 'attached' });
    const inView = () => card.evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.left >= 0 && box.right <= window.innerWidth && getComputedStyle(el).visibility !== 'hidden';
    });
    if (!await inView()) {
        await page.locator('#sidebarToggle').click();
        await page.waitForFunction(() => {
            const box = document.getElementById('sidebarIdentityCard').getBoundingClientRect();
            return box.width > 0 && box.left >= 0;
        });
    }
    if (await card.getAttribute('aria-expanded') !== 'true') await card.click();
    await page.locator('#sidebarProfileMenu').waitFor({ state: 'visible' });
}

/** The business is chosen in the profile menu. */
async function chooseSidebarBusiness(page, business) {
    await openProfileMenu(page);
    await page.locator('#sidebarBusinessContextSelect').selectOption(business);
}

async function signOut(page) {
    await openProfileMenu(page);
    await page.locator('#sidebarProfileMenu #logoutBtn').click();
}

/** Switches the theme through the column's own button, also while the phone menu is closed. */
async function setTheme(page, theme) {
    await page.locator('#sidebarThemeButton').waitFor({ state: 'attached' });
    const current = await page.evaluate(() => document.documentElement.dataset.theme || 'light');
    if (current === theme) return;
    await page.locator('#sidebarThemeButton').evaluate(button => button.click());
    await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);
}

/** Finds a menu link the way a person does: one group is open at a time, so its closed group is pressed first. */
async function revealMenuLink(page, selector) {
    const link = page.locator(`#sidebarNav ${selector}`).first();
    await link.waitFor({ state: 'attached' });
    const head = page.locator('#sidebarNav .sbn-group').filter({ has: page.locator(selector) }).locator('.sbn-group-head');
    if (await head.count() && await head.getAttribute('aria-expanded') !== 'true') await head.click();
    await link.waitFor({ state: 'visible' });
    return link;
}

module.exports = { chooseSidebarBusiness, openProfileMenu, revealMenuLink, setTheme, signOut };
