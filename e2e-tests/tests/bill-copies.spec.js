/**
 * The save key's root fix on two real tabs (notes/walkthrough/rootfix/DESIGN.md §2.7). A half-typed bill's device copy
 * is held by its form for as long as the form lives, by a Web Lock the browser keeps while the tab is hidden or frozen
 * and frees when the tab goes. A second tab is never offered a live tab's typing: one key on two forms that could hold
 * two sales lost a sale and billed another twice (the final check's CK-1, CK-2). Unit tests can't make a tab frozen or
 * closed beside a live one (the design review's DR-10); this does.
 */
const { test, expect } = require('@playwright/test');

const BUSY = /is being typed in another tab of this browser: finish it there\. Once that tab is closed, Add bill offers it here\./;
const OFFER = 'You have an unsaved draft. Would you like to restore it?';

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
