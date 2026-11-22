/**
 * The save key's root fix on two real tabs (notes/walkthrough/rootfix/DESIGN.md §2.7). A half-typed bill's device copy
 * is held by its form for as long as the form lives, by a Web Lock the browser keeps while the tab is hidden or frozen
 * and frees when the tab goes. A second tab is never offered a live tab's typing: one key on two forms that could hold
 * two sales lost a sale and billed another twice (the final check's CK-1, CK-2). Unit tests can't make a tab frozen or
 * closed beside a live one (the design review's DR-10); this does.
 */
const { test, expect } = require('@playwright/test');

const BUSY = /is open in another tab of this browser\. Once that tab is closed, Add bill offers it here\./;
const OFFER = /wasn't saved\. Restore it\?/;

async function pickOption(page, triggerText, optionText) {
  await page.getByRole('button', { name: triggerText }).first().click();
  await page.getByText(optionText, { exact: true }).last().click();
}

test('a bill typed in one tab is not offered to another while the first lives, even frozen; once it is closed, it is', async ({ page, context }) => {
  // Tab 1 types a bill and is left alone long enough for its copy to be written.
  await page.goto('/billing/invoice/add');
  await pickOption(page, /Search Business/, 'TEST JEWELLERS');
  await pickOption(page, /Search Product/, 'Gold Ornaments');
  await page.getByRole('textbox', { name: 'Quantity, line 1' }).fill('2');
  await page.getByRole('textbox', { name: 'Rate, line 1' }).fill('6100');
  await page.waitForTimeout(2600);

  // Tab 2: told where that bill is, and not offered it.
  const tab2 = await context.newPage();
  await tab2.goto('/billing/invoice/add');
  await expect(tab2.getByText(BUSY)).toBeVisible();
  await expect(tab2.getByText(OFFER)).toHaveCount(0);
  await tab2.close();

  // Tab 1 frozen, as a phone's hidden tab is: still its own.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
  const tab3 = await context.newPage();
  await tab3.goto('/billing/invoice/add');
  await expect(tab3.getByText(BUSY)).toBeVisible();
  await expect(tab3.getByText(OFFER)).toHaveCount(0);
  await tab3.close();
  await cdp.send('Page.setWebLifecycleState', { state: 'active' });

  // Tab 1 closed: its typing is offered, and Restore brings it back.
  await page.close();
  const tab4 = await context.newPage();
  await tab4.goto('/billing/invoice/add');
  await expect(tab4.getByText(OFFER)).toBeVisible();
  await tab4.getByRole('button', { name: /Restore/ }).click();
  await expect(tab4.getByRole('textbox', { name: 'Rate, line 1' })).toHaveValue('6100');
  await expect(tab4.getByText(BUSY)).toHaveCount(0);
});

// CHECK-2's C2-1 (notes/walkthrough/check2fix/DESIGN.md §3.1): a link away while the bill saved freed its copy at once,
// and another tab restored it under the same key. The form holds it until its save has ended and been handled.
test('a bill being saved when its tab leaves the form is named in another tab, not offered; once saved, nothing is left', async ({ page, context }) => {
  // Into the form from the list, inside the app, so the browser's Back stays in the app.
  await page.goto('/billing/invoice/list');
  await page.getByRole('link', { name: 'New Invoice' }).first().click();
  await expect(page).toHaveURL(/\/billing\/invoice\/add/);
  await pickOption(page, /Search Business/, 'TEST JEWELLERS');
  await pickOption(page, /Search Customer/, 'TEST CUSTOMER');
  await pickOption(page, /Search Product/, 'Gold Ornaments');
  await page.getByRole('textbox', { name: 'Quantity, line 1' }).fill('3');
  await page.getByRole('textbox', { name: 'Rate, line 1' }).fill('6200');
  // The create held on its way, as on a slow line.
  let letThrough;
  const held = new Promise((r) => { letThrough = r; });
  await page.route('**/api/invoices/', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await held;
    return route.continue();
  });
  await page.getByRole('button', { name: /Create Invoice/ }).first().click();
  await page.getByRole('button', { name: 'Confirm & Save' }).click();
  // Back while it says "Saving…": the review covers the page's links, but not the browser's Back.
  await expect(page.getByRole('button', { name: 'Saving…' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/billing\/invoice\/list/);
  const tab2 = await context.newPage();
  await tab2.goto('/billing/invoice/add');
  await expect(tab2.getByText(/is being saved in another tab of this browser\./)).toBeVisible();
  await expect(tab2.getByRole('button', { name: /Restore/ })).toHaveCount(0);
  letThrough();
  await expect(page.getByText(/Invoice Created/).first()).toBeVisible();
  // Once let go, the busy line looks again: the bill is saved and its copy gone, so nothing is offered.
  await expect(tab2.getByText(/is being saved in another tab/)).toHaveCount(0);
  await tab2.reload();
  await expect(tab2.getByRole('button', { name: /Restore/ })).toHaveCount(0);
});

// CHECK-2's C2-3 and C2-4 (DESIGN.md §4): without Web Locks (an iPhone before iOS 15.4, or plain http), a live tab's
// typing is named by its mark, not offered; once that tab is closed, it is offered, under its own key.
test('without Web Locks: a live tab\'s typing is named, not offered; closed, it is offered', async ({ browser }) => {
  const context = await browser.newContext({ storageState: 'auth-state.json' });
  await context.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined, configurable: true }); });
  const tab1 = await context.newPage();
  await tab1.goto('/billing/invoice/add');
  await pickOption(tab1, /Search Business/, 'TEST JEWELLERS');
  await pickOption(tab1, /Search Product/, 'Gold Ornaments');
  await tab1.getByRole('textbox', { name: 'Quantity, line 1' }).fill('2');
  await tab1.getByRole('textbox', { name: 'Rate, line 1' }).fill('6300');
  await tab1.waitForTimeout(2600);
  const tab2 = await context.newPage();
  await tab2.goto('/billing/invoice/add');
  await expect(tab2.getByText(BUSY)).toBeVisible();
  await expect(tab2.getByRole('button', { name: /Restore/ })).toHaveCount(0);
  await tab2.close();
  await tab1.close();
  const tab3 = await context.newPage();
  await tab3.goto('/billing/invoice/add');
  await expect(tab3.getByText(/wasn't saved\. Restore it\?/)).toBeVisible();
  await tab3.getByRole('button', { name: /Restore/ }).click();
  await expect(tab3.getByRole('textbox', { name: 'Rate, line 1' })).toHaveValue('6300');
  await context.close();
});

// CHECK-2's C2-6 (DESIGN.md §3.3, §9b DR2-10): a Logout in another tab sent the typing tab to the sign-in page with no
// word, and the bill was gone. Now its copy is kept for its owner, and the sign-in page says so.
test('a Logout in another tab: the bill being typed is kept, and the sign-in page says so', async ({ browser }) => {
  const context = await browser.newContext({ storageState: 'auth-state.json' });
  const tab1 = await context.newPage();
  await tab1.goto('/billing/invoice/add');
  await pickOption(tab1, /Search Business/, 'TEST JEWELLERS');
  await pickOption(tab1, /Search Product/, 'Gold Ornaments');
  await tab1.getByRole('textbox', { name: 'Quantity, line 1' }).fill('4');
  await tab1.getByRole('textbox', { name: 'Rate, line 1' }).fill('6400');
  tab1.on('dialog', (d) => d.dismiss());
  const tab2 = await context.newPage();
  await tab2.goto('/billing/invoice/list');
  await tab2.getByRole('button', { name: 'User profile menu' }).click();
  await tab2.getByRole('button', { name: 'Logout' }).click();
  await expect(tab1).toHaveURL(/\/login/);
  await expect(tab1.getByText('You were signed out. The bill being typed here is kept on this device, or saved: sign in again, and Add bill says which.')).toBeVisible();
  const kept = await tab1.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('gst_invoice_draft:'))
    .map((k) => JSON.parse(localStorage.getItem(k))).filter((c) => c.items?.some((it) => String(it.rate) === '6400')).length);
  expect(kept).toBe(1);
  await context.close();
});
