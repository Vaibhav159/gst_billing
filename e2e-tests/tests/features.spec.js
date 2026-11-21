/**
 * The four features through the real UI, one test a flow, as the shop would use them: a delivery challan whose
 * pieces all came back (the everyday case), one partly billed, a credit note on that bill, a saved draft finished
 * by someone, and a practice bill that reaches nothing. UI-driven, API-asserted where the money or the count lands:
 * a challan is in no return and a practice bill goes nowhere, while a credit note lowers the output tax.
 */
const { test, expect } = require('@playwright/test');
const zlib = require('zlib');

const FIRM = 'TEST JEWELLERS';
const RUN = Date.now().toString().slice(-7); // unique names on persistent local DBs
const GOLD = 'Gold Ornaments'; // CI's seed
const CHAIN = `E2E Silver Chain ${RUN}`;

async function apiToken(page) {
  const token = await page.evaluate(() => localStorage.getItem('gst_access_token'));
  if (!token) throw new Error('no access token in storage state');
  return { Authorization: `Bearer ${token}` };
}

async function getJson(page, headers, path) {
  const resp = await page.request.get(path, { headers });
  expect(resp.status(), `${path}: ${await resp.text()}`).toBe(200);
  return resp.json();
}

/** A party of this run's own, in the test firm's State (CGST + SGST), so its figures are its own. */
async function ensureCustomer(page, headers, name) {
  const found = (await getJson(page, headers, `/api/customers/?search=${encodeURIComponent(name)}`))
    .results?.find((c) => c.name === name);
  if (found) return found;
  const firm = (await getJson(page, headers, '/api/businesses/')).results.find((b) => b.name === FIRM);
  const resp = await page.request.post('/api/customers/', {
    headers, data: { name, businesses: [firm.id], state_name: 'RAJASTHAN' },
  });
  expect(resp.status(), await resp.text()).toBe(201);
  return resp.json();
}

async function ensureProduct(page, headers, name) {
  const found = (await getJson(page, headers, `/api/products/?search=${encodeURIComponent(name)}`))
    .results?.find((p) => p.name === name);
  if (found) return found;
  const resp = await page.request.post('/api/products/', {
    headers, data: { name, hsn_code: '711311', gst_tax_rate: '0.03' },
  });
  expect(resp.status(), await resp.text()).toBe(201);
  return resp.json();
}

const billsCount = async (page, headers, query = '') =>
  (await getJson(page, headers, `/api/invoices/?page_size=1${query}`)).count;
const summary = (page, headers, query = '') => getJson(page, headers, `/api/invoices/gst_summary/${query}`);

/** SearchableSelect: click the trigger button, then the option by text. */
async function pickOption(page, triggerName, optionText) {
  await page.getByRole('button', { name: triggerName }).first().click();
  await page.getByText(optionText, { exact: true }).last().click();
}

/** The bill form's firm, party and lines (the practice and challan forms are the same form). */
async function fillForm(page, party, lines) {
  await pickOption(page, /Search Business/, FIRM);
  await pickOption(page, /Search Customer/, party);
  for (const [i, line] of lines.entries()) {
    const n = i + 1;
    if (n > 1) await page.getByRole('button', { name: 'Add item', exact: true }).click();
    await pickOption(page, `Product, line ${n}: Search Product`, line.product);
    await page.getByRole('textbox', { name: `Quantity, line ${n}` }).fill(line.qty);
    await page.getByRole('textbox', { name: `Rate, line ${n}` }).fill(line.rate);
  }
}

/** Submit, then the review sheet's Confirm & Save; the response of the POST it fires. */
async function submitAndConfirm(page, submitName, path) {
  const saved = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === 'POST');
  await page.getByRole('button', { name: submitName, exact: true }).click();
  await page.getByRole('button', { name: /Confirm & Save/ }).click();
  const resp = await saved;
  expect(resp.status(), await resp.text()).toBe(201);
  return resp;
}

async function newChallan(page, party, lines) {
  await page.goto('/billing/challan/new');
  await fillForm(page, party, lines);
  const resp = await submitAndConfirm(page, 'Create challan', '/api/delivery-challans/');
  const challan = await resp.json();
  await expect(page).toHaveURL(new RegExp(`/billing/challan/${challan.id}$`));
  return challan;
}

/** The words in a PDF's text operators (react-pdf writes the standard fonts' text as hex strings). */
function pdfText(buf) {
  const src = buf.toString('latin1');
  const words = [];
  for (let at = src.indexOf('stream'); at >= 0; at = src.indexOf('stream', at + 6)) {
    const start = src.indexOf('\n', at) + 1;
    const end = src.indexOf('endstream', start);
    if (start <= 0 || end < 0) break;
    const raw = Buffer.from(src.slice(start, end), 'latin1');
    let body;
    try {
      body = zlib.inflateSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('latin1');
    } catch {
      body = raw.toString('latin1');
    }
    for (const m of body.matchAll(/<([0-9a-fA-F]{2,})>/g)) words.push(Buffer.from(m[1], 'hex').toString('latin1'));
    for (const m of body.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) words.push(m[1]);
    at = end;
  }
  return words.join(' ');
}

test.describe('Delivery challans', () => {
  test('everything came back: one tap closes it, and no bill or tax moves', async ({ page }) => {
    await page.goto('/');
    const headers = await apiToken(page);
    const party = `E2E APPROVAL ${RUN}`;
    await ensureCustomer(page, headers, party);
    await ensureProduct(page, headers, CHAIN);
    const bills = await billsCount(page, headers);
    const tax = (await summary(page, headers)).gstr3b.output_tax.total;

    const challan = await newChallan(page, party, [
      { product: GOLD, qty: '10', rate: '7000' },
      { product: CHAIN, qty: '5', rate: '90' },
    ]);
    expect(challan.challan_number).toMatch(/^DC\//);
    await expect(page.getByText('Open · 2 of 2 pieces with the buyer')).toBeVisible();

    // All came back, on today's date (the dialog's default, in the browser's own calendar).
    const today = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    await page.getByRole('button', { name: 'All came back', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByLabel('Came back on')).toHaveValue(today);
    const back = page.waitForResponse((r) => r.url().includes(`/api/delivery-challans/${challan.id}/return_lines/`));
    await dialog.getByRole('button', { name: 'Mark all back' }).click();
    expect((await back).status()).toBe(200);
    await expect(page.getByText('Closed', { exact: true })).toBeVisible();
    await expect(page.getByText(/^Came back /)).toHaveCount(2);

    const stored = await getJson(page, headers, `/api/delivery-challans/${challan.id}/`);
    expect(stored.status).toBe('closed');
    expect(stored.lines.map((l) => [l.state, l.returned_on])).toEqual([['returned', today], ['returned', today]]);
    // In no return: no bill was made and the output tax stands.
    expect(await billsCount(page, headers)).toBe(bills);
    expect((await summary(page, headers)).gstr3b.output_tax.total).toBeCloseTo(tax, 2);
  });
});

test.describe.serial('A challan part billed, then a credit note on its bill', () => {
  const party = `E2E KEPT ${RUN}`;
  let bill; // the bill made for the kept part

  test('the kept part of one piece is billed; the rest stays with the buyer', async ({ page }) => {
    await page.goto('/');
    const headers = await apiToken(page);
    await ensureCustomer(page, headers, party);
    await ensureProduct(page, headers, CHAIN);

    const challan = await newChallan(page, party, [
      { product: GOLD, qty: '10', rate: '7000' },
      { product: CHAIN, qty: '5', rate: '90' },
    ]);
    await expect(page.getByText('Open · 2 of 2 pieces with the buyer')).toBeVisible();

    // The buyer kept 6 of the 10 gms of gold.
    await page.getByRole('checkbox', { name: `Kept: ${GOLD}` }).check();
    await page.getByRole('textbox', { name: `Kept weight, ${GOLD}` }).fill('6');
    await expect(page.getByText('Part kept: the other 4.000 gms stays with the buyer')).toBeVisible();
    await page.getByRole('button', { name: /Make bill for kept pieces/ }).click();

    // The bill form opens filled: the challan's firm and party, one line at the kept weight and the challan's rate.
    await expect(page).toHaveURL(/\/billing\/invoice\/add$/);
    await expect(page.getByRole('button', { name: `Customer: ${party}` })).toBeVisible();
    await expect(page.getByRole('button', { name: `Product, line 1: ${GOLD}` })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('6');
    await expect(page.getByRole('textbox', { name: 'Rate, line 1' })).toHaveValue('7000');
    await expect(page.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveCount(0);
    const resp = await submitAndConfirm(page, 'Create Invoice', '/api/invoices/');
    bill = await resp.json();

    const stored = await getJson(page, headers, `/api/invoices/${bill.id}/`);
    expect(stored.line_items).toHaveLength(1);
    expect(Number(stored.line_items[0].quantity)).toBeCloseTo(6, 3);
    expect(Number(stored.line_items[0].cgst)).toBeCloseTo(630, 2); // 42,000 × 3% ÷ 2
    expect(Number(stored.line_items[0].sgst)).toBeCloseTo(630, 2);

    // The challan: the kept 6 gms billed (linking the bill), the other 4 gms and the chain with the buyer.
    await page.goto(`/billing/challan/${challan.id}`);
    // A part-billed piece is still one piece (R2-F11): the bangles, part of them still with the buyer, and the chain.
    await expect(page.getByText('Open · 2 of 2 pieces with the buyer')).toBeVisible();
    const kept = page.locator('tbody tr', { hasText: '6.000 gms' });
    await expect(kept.getByRole('link', { name: `bill ${bill.invoice_number}` })).toHaveAttribute('href', `/billing/invoice/${bill.id}`);
    await expect(kept).toContainText('Billed:');
    await expect(page.locator('tbody tr', { hasText: '4.000 gms' })).toContainText('With the buyer');
    await expect(page.locator('tbody tr', { hasText: CHAIN })).toContainText('With the buyer');
  });

  test('a credit note for part of the bill\'s line lowers the output tax by its tax', async ({ page }) => {
    expect(bill, 'the bill from the part-billed challan').toBeTruthy();
    await page.goto('/');
    const headers = await apiToken(page);
    const customer = (await getJson(page, headers, `/api/invoices/${bill.id}/`)).customer;
    const customerId = typeof customer === 'object' ? customer.id : customer;
    const before = await summary(page, headers, `?customer_id=${customerId}`);
    expect(before.gstr3b.credit_notes.count).toBe(0);

    await page.goto(`/billing/invoice/${bill.id}`);
    await page.getByRole('link', { name: 'Credit note', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/billing/invoice/${bill.id}/credit-note$`));
    // 2 of the 6 gms came back.
    await page.getByRole('textbox', { name: `Came back, ${GOLD}` }).fill('2');
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/credit-notes/') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Review & save' }).click();
    await page.getByRole('dialog', { name: 'Review credit note before saving' }).getByRole('button', { name: /Confirm & Save/ }).click();
    const resp = await saved;
    expect(resp.status(), await resp.text()).toBe(201);
    const note = await resp.json();

    await expect(page).toHaveURL(new RegExp(`/billing/credit-note/${note.id}$`));
    await expect(page.getByRole('heading', { name: /^Credit note CN\// })).toBeVisible();
    await expect(page.getByRole('heading', { name: `Credit note ${note.note_number}` })).toBeVisible();

    const stored = await getJson(page, headers, `/api/credit-notes/${note.id}/`);
    const noteTax = Number(stored.cgst) + Number(stored.sgst) + Number(stored.igst);
    expect(noteTax).toBeCloseTo(420, 2); // 14,000 × 3%
    const after = await summary(page, headers, `?customer_id=${customerId}`);
    expect(after.gstr3b.credit_notes.count).toBe(1);
    expect(before.gstr3b.output_tax.total - after.gstr3b.output_tax.total).toBeCloseTo(noteTax, 2);
  });
});

test('a saved draft is opened and billed: it leaves the Drafts tab, and the bill exists once', async ({ page }) => {
  await page.goto('/');
  const headers = await apiToken(page);
  const party = `E2E DRAFT ${RUN}`;
  const customer = await ensureCustomer(page, headers, party);
  const draftsBefore = (await getJson(page, headers, '/api/bill-drafts/')).length;

  await page.goto('/billing/invoice/add');
  await fillForm(page, party, [{ product: GOLD, qty: '3', rate: '5000' }]);
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/bill-drafts/') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  const resp = await saved;
  expect(resp.status(), await resp.text()).toBe(201);
  const draft = await resp.json();

  await expect(page).toHaveURL(/\/billing\/invoice\/list\?tab=drafts$/);
  await expect(page.getByRole('tab', { name: 'Drafts' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(party, { exact: true })).toBeVisible();

  await page.getByRole('link', { name: `Open draft: ${party}` }).click();
  await expect(page).toHaveURL(new RegExp(`/billing/invoice/add\\?draft=${draft.id}$`));
  await expect(page.getByRole('button', { name: `Customer: ${party}` })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('3');
  const made = await submitAndConfirm(page, 'Create Invoice', '/api/invoices/');
  expect(made.request().postDataJSON().draft_id).toBe(draft.id);

  await page.goto('/billing/invoice/list?tab=drafts');
  await expect(page.getByText(party, { exact: true })).toHaveCount(0);
  if (draftsBefore === 0) await expect(page.getByText('No drafts. Save draft on a new bill keeps it here.')).toBeVisible();
  const drafts = await getJson(page, headers, '/api/bill-drafts/');
  expect(drafts.map((d) => d.id)).not.toContain(draft.id);
  expect(await billsCount(page, headers, `&customer_id=${customer.id}`)).toBe(1);
});

test('a practice bill prints PRACTICE, and the practice page sends nothing but GETs', async ({ page }) => {
  await page.goto('/');
  const headers = await apiToken(page);
  const bills = await billsCount(page, headers);

  const requests = [];
  const seen = (r) => requests.push({ method: r.method(), url: r.url() });
  page.on('request', seen);
  await page.goto('/billing/practice');
  await expect(page.getByRole('note').filter({ hasText: 'Practice.' })).toBeVisible();
  await fillForm(page, 'TEST CUSTOMER', [{ product: GOLD, qty: '2', rate: '6500' }]);
  await page.getByRole('button', { name: 'Save practice bill', exact: true }).click();
  await page.getByRole('button', { name: /Confirm & Save/ }).click();

  await expect(page).toHaveURL(/\/billing\/practice\/\d+\/print$/);
  // The print page's code comes with the PDF library: the first visit of a session waits for it.
  await expect(page.getByText(/^PRACTICE-\d+$/)).toBeVisible({ timeout: 30000 });
  const preview = page.locator('iframe[title="Practice bill PDF preview"]');
  await expect(preview).toBeVisible({ timeout: 30000 });
  page.off('request', seen);

  // The print itself carries the mark: its PDF's words.
  const src = await preview.getAttribute('src');
  const b64 = await page.evaluate(async (url) => {
    const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  }, src.split('#')[0]);
  // Kerning splits the words into pieces: compared without spaces.
  const text = pdfText(Buffer.from(b64, 'base64')).replace(/\s+/g, '');
  expect(text).toContain('PRACTICE·NOTABILL');
  expect(text).toContain('PRACTICE·NOTFORACUSTOMER');

  // Only reads went out: every request is a GET, to this app's own origin (its pages and its /api/).
  const origin = new URL(page.url()).origin;
  const api = requests.filter((r) => r.url.startsWith(`${origin}/api/`));
  const others = requests.filter((r) => r.method !== 'GET'
    || !(r.url.startsWith(`${origin}/`) || r.url.startsWith('blob:') || r.url.startsWith('data:')));
  console.log(`[PRACTICE] ${requests.length} requests, ${api.length} to /api/ (all GET: ${api.every((r) => r.method === 'GET')}); others: ${others.length}`);
  expect(api.length).toBeGreaterThan(0);
  expect(others, JSON.stringify(others)).toEqual([]);
  expect(await billsCount(page, headers)).toBe(bills);
});
