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

// CHECK-2's fixes (DESIGN.md §1, §9b DR2-2; the review's CF-9): a bill on file is "Already saved" only when it holds the
// typing (the firm, kind, date, buyer, number, payment, place of supply, tax heads, total and lines). The unit tests show
// that only against hand-built rows; this meets the real server's answer. The create reaches the server and is booked,
// and its answer is lost on the way back, as a proxy's 502 page.
test('a sale booked but its answer lost (502): said, looked up, "Already saved", the bill opened, and booked once', async ({ page }) => {
  await page.goto('/billing/invoice/add');
  await pickOption(page, /Search Business/, 'TEST JEWELLERS');
  await pickOption(page, /Search Customer/, 'TEST CUSTOMER');
  await pickOption(page, /Search Product/, 'Gold Ornaments');
  await page.getByRole('textbox', { name: 'Quantity, line 1' }).fill('1');
  await page.getByRole('textbox', { name: 'Rate, line 1' }).fill('6510');
  let creates = 0;
  let key = null;
  await page.route('**/api/invoices/', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    creates += 1;
    key = route.request().postDataJSON()?.intent_key ?? null;
    // Booked by the real server; the answer, lost.
    await route.fetch();
    return route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad Gateway' });
  });
  // The key's look-up held until the lost answer's words are seen, as they are said only until it answers.
  let lookUp;
  const looked = new Promise((r) => { lookUp = r; });
  await page.route(/\/api\/invoices\/\?(.*&)?intent_key=/, async (route) => {
    await looked;
    return route.continue();
  });
  await page.getByRole('button', { name: /Create Invoice/ }).first().click();
  await page.getByRole('button', { name: 'Confirm & Save' }).click();
  await expect(page.getByText(/The server's answer was lost \(502\)/).first()).toBeVisible();
  expect(key).toMatch(/^[A-Za-z0-9-]{8,64}$/);
  lookUp();
  // Looked up by its key at once; Check if saved only if that look-up couldn't be had.
  const saved = page.getByText(/Already saved: bill .+ of \d\d-\d\d-\d{4} for TEST CUSTOMER\./).first();
  const check = page.getByRole('button', { name: 'Check if saved' });
  await expect(saved.or(check)).toBeVisible();
  if (await check.isVisible()) await check.click();
  await expect(saved).toBeVisible();
  // Not "isn't on bill N": the server's own answer holds what was typed.
  await expect(page.getByText(/under this bill's save key/)).toHaveCount(0);
  // The bill's page: by its id as it opens, or by firm, year and number once the bill has loaded and the page has
  // rewritten its own URL (InvoiceDetail's canonical form, as for a number that is all digits). Which of the two is seen
  // here is a matter of timing; Add bill's own URL is neither.
  await expect(page).toHaveURL(/\/billing\/invoice\/(\d+|[^/?#]+\/\d{4}-\d{2}\/[^/?#]+)$/);
  // One create sent, and one bill on file under its key.
  expect(creates).toBe(1);
  const onFile = await page.evaluate(async (k) => {
    const res = await fetch(`/api/invoices/?intent_key=${encodeURIComponent(k)}`,
      { headers: { Authorization: `Bearer ${localStorage.getItem('gst_access_token')}` } });
    const data = await res.json();
    return Array.isArray(data) ? data.length : data.count;
  }, key);
  expect(onFile).toBe(1);
});

// CHECK-2's DR2-1 (DESIGN.md §9b) without Web Locks: a duplicated tab starts with a copy of its tab's sessionStorage. It
// mustn't take that tab's typing as its own: the first tab is still typing it, under one key. It names it, and offers
// nothing. The duplicate is made here as the browser makes one: tab 1's sessionStorage set in before the app loads.
test('without Web Locks, a duplicated tab names the first tab\'s bill and offers nothing', async ({ browser }) => {
  const context = await browser.newContext({ storageState: 'auth-state.json' });
  await context.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined, configurable: true }); });
  const tab1 = await context.newPage();
  await tab1.goto('/billing/invoice/add');
  await pickOption(tab1, /Search Business/, 'TEST JEWELLERS');
  await pickOption(tab1, /Search Customer/, 'TEST CUSTOMER');
  await pickOption(tab1, /Search Product/, 'Gold Ornaments');
  await tab1.getByRole('textbox', { name: 'Quantity, line 1' }).fill('2');
  await tab1.getByRole('textbox', { name: 'Rate, line 1' }).fill('6520');
  // Long enough for its copy to be written, and well inside its live mark's 15 s.
  await tab1.waitForTimeout(2600);
  const session = await tab1.evaluate(() => JSON.stringify(Object.entries(sessionStorage)));

  const tab2 = await context.newPage();
  await tab2.addInitScript((entries) => {
    for (const [name, value] of JSON.parse(entries)) sessionStorage.setItem(name, value);
  }, session);
  await tab2.goto('/billing/invoice/add');
  await expect(tab2.getByText(/^A bill for TEST CUSTOMER, ₹[\d,]+\.\d\d, is open in another tab of this browser\./)).toBeVisible();
  await expect(tab2.getByRole('button', { name: /Restore/ })).toHaveCount(0);
  await expect(tab2.getByText(OFFER)).toHaveCount(0);
  // Its own form is empty: tab 1's typing stays tab 1's.
  await expect(tab2.getByRole('textbox', { name: 'Rate, line 1' })).toHaveValue('');
  await expect(tab1.getByRole('textbox', { name: 'Rate, line 1' })).toHaveValue('6520');
  await context.close();
});
