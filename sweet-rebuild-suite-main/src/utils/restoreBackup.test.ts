import { describe, it, expect, vi } from "vitest";
import { restoreBackup, backupInvoiceToImportRow, restoreSummary, firmsToAdd } from "./restoreBackup";
import fx from "@/test/fixtures/backup-restore.json";

function fakeApi(existing: Record<string, string[]>, bulk: object = { created: 0, skipped: 0, errors: [] as string[] }) {
  const posts: { url: string; body: any }[] = [];
  const api = {
    get: vi.fn(async (url: string) => {
      const key = url.split("?")[0];
      return { data: { results: (existing[key] || []).map((name) => ({ name })), next: null } };
    }),
    post: vi.fn(async (url: string, body: any) => {
      posts.push({ url, body });
      return { data: url.includes("bulk-import") ? bulk : { id: posts.length } };
    }),
  };
  return { api: api as any, posts };
}

const backup = {
  businesses: [{ id: "b1", name: "LODHA JEWELLERS", gst_number: "08ABCDE1234A1Z5" }, { id: "b2", name: "Existing Biz" }],
  products: [{ name: "Diamond", hsn: "7102", gstRate: 0.25 }, { name: "existing product" }],
  customers: [{ name: "New Buyer", state_name: "RAJASTHAN" }, { name: "EXISTING CUSTOMER" }],
  invoices: [{
    invoiceNumber: "1", invoice_date: "2026-04-01", customerName: "New Buyer", businessId: "b1", type: "OUTWARD", total: 10025,
    items: [{ productName: "Diamond", hsn: "7102", gstRate: 0.25, qty: 1, rate: 10000, cgst: 12.5, sgst: 12.5, amount: 10025 }],
  }],
};

describe("restoreBackup — through the API, with the server's counts (E1)", () => {
  it("creates only what is missing, matching names case-insensitively", async () => {
    const { api, posts } = fakeApi(
      { "businesses/": ["existing biz"], "products/": ["Existing Product"], "customers/": ["existing customer"] },
      { created: 1, skipped: 0, errors: [] },
    );
    const report = await restoreBackup(backup, api);
    expect([report.businesses, report.products, report.customers]).toEqual([1, 1, 1]);
    const created = posts.filter((p) => !p.url.includes("bulk-import")).map((p) => [p.url, p.body.name]);
    expect(created).toEqual([["businesses/", "LODHA JEWELLERS"], ["products/", "Diamond"], ["customers/", "New Buyer"]]);
    expect(report.invoices).toEqual({ created: 1, skipped: 0, errors: [], errorCount: 0, alreadyOnFile: 0, notes: [],
                                      noteCount: 0 });
  });

  it("posts a product's rate as the stored fraction, not the percent", async () => {
    const { api, posts } = fakeApi({});
    await restoreBackup({ products: [{ name: "Diamond", gstRate: 0.25 }] }, api);
    expect(posts[0].body.gst_tax_rate).toBe(0.0025);
  });

  it("sends invoices through bulk-import in chunks and sums what the server says", async () => {
    const invoices = Array.from({ length: 250 }, (_, i) => ({ ...backup.invoices[0], invoiceNumber: String(i + 1) }));
    const { api, posts } = fakeApi({}, { created: 90, skipped: 10, errors: ["Row 3: bad"], error_count: 4,
                                         already_on_file: ["Invoice 7 of 2026-04-01: skipped, already on file"],
                                         already_on_file_count: 6 });
    const report = await restoreBackup({ businesses: backup.businesses, invoices }, api);
    const bulk = posts.filter((p) => p.url === "invoices/bulk-import/");
    expect(bulk.map((p) => p.body.invoices.length)).toEqual([100, 100, 50]);
    // The server sends 20 messages of each kind a request, and how many there were.
    expect(report.invoices).toEqual({ created: 270, skipped: 30, errors: ["Row 3: bad", "Row 3: bad", "Row 3: bad"],
                                      errorCount: 12, alreadyOnFile: 18, notes: [], noteCount: 0 });
  });

  it("counts the messages when a reply gives no error_count, as a server from before it does (review of P2-G3b, M-6)", async () => {
    const { api } = fakeApi({}, { created: 0, skipped: 2, errors: ["Invoice 1: bad", "Invoice 2: bad"] });
    const report = await restoreBackup({ businesses: backup.businesses, invoices: backup.invoices }, api);
    expect(report.invoices.errorCount).toBe(2);
  });

  it("says a restore over current data is complete: a bill already on file is no failure (review of P2-G3a, I1)", () => {
    const report = { businesses: 0, products: 0, customers: 0, skipped: [],
                     invoices: { created: 0, skipped: 30, errors: [], errorCount: 0, alreadyOnFile: 30 } };
    expect(restoreSummary(report)).toEqual({ failed: 0, title: "Restore Complete",
      description: "Created 0 businesses, 0 products, 0 customers · 0 invoices imported, 30 already on file" });
  });

  it("counts every refusal, past the messages the server sent, and names the first", () => {
    const report = { businesses: 1, products: 0, customers: 2, skipped: ["OLD FIRM: refused"],
                     invoices: { created: 5, skipped: 30, errors: ["Invoice 9: bad"], errorCount: 25, alreadyOnFile: 5 } };
    expect(restoreSummary(report)).toMatchObject({ failed: 26, title: "Restore finished with errors",
      description: "Created 1 businesses, 0 products, 2 customers · 5 invoices imported, 5 already on file · 26 failed: "
        + "OLD FIRM: refused | Invoice 9: bad" });
  });

  it("never writes the gst_data_* localStorage keys the old restore used", async () => {
    const { api } = fakeApi({});
    await restoreBackup(backup, api);
    expect(Object.keys(localStorage).filter((k) => k.startsWith("gst_data_"))).toEqual([]);
  });
});

describe("backupInvoiceToImportRow", () => {
  it("carries the firm from the backup's business list and the lines as stored", () => {
    const row = backupInvoiceToImportRow(backup.invoices[0], new Map(backup.businesses.map((b) => [b.id, b])));
    expect(row.firmName).toBe("LODHA JEWELLERS");
    expect(row.firmGSTIN).toBe("08ABCDE1234A1Z5");
    expect(row.customerName).toBe("New Buyer");
    expect(row.items[0]).toMatchObject({ productName: "Diamond", gstRate: 0.25, cgst: 12.5, sgst: 12.5, igst: 0, amount: 10025 });
  });
});

describe("a v4.0 backup's invoices (review of H8)", () => {
  // The Backup page saves invoices as the API returns them (invoice_number,
  // customer_name, line_items); restore read the app's own shape
  // (invoiceNumber, customerName, items), so every invoice of a current
  // backup failed with "No customer name for invoice ?".
  const raw = {
    id: 41, invoice_number: "INV/41", invoice_date: "2026-04-01", customer: 7, customer_name: "Registered Buyer",
    business: "b1", business_name: "LODHA JEWELLERS", type_of_invoice: "outward", total_amount: "10025.000",
    line_items: [{ product_name: "Diamond", hsn_code: "7102", gst_tax_rate: "0.0025", quantity: "1.000",
                   rate: "10000.000", cgst: "12.500", sgst: "12.500", igst: "0.000", amount: "10025.000", unit: "ct" }],
  };
  const customers = [{ id: 7, name: "Registered Buyer", gst_number: "27AAAAA0000A1Z5" }];

  it("reads an invoice saved as the API returns it, its party's GSTIN from the backup's customers", () => {
    const row = backupInvoiceToImportRow(raw, new Map(backup.businesses.map((b) => [b.id, b])),
      new Map(customers.map((c) => [String(c.id), c])));
    expect(row).toMatchObject({
      invoiceNumber: "INV/41", invoice_date: "2026-04-01", customerName: "Registered Buyer", customerGST: "27AAAAA0000A1Z5",
      firmName: "LODHA JEWELLERS", firmGSTIN: "08ABCDE1234A1Z5", type: "OUTWARD", total: 10025,
    });
    expect(row.items[0]).toMatchObject({ productName: "Diamond", hsn: "7102", gstRate: 0.25, qty: 1, rate: 10000,
      cgst: 12.5, sgst: 12.5, igst: 0, amount: 10025 });
  });

  it("sends it to bulk import", async () => {
    const { api, posts } = fakeApi({});
    await restoreBackup({ businesses: backup.businesses, customers, invoices: [raw] }, api);
    const sent = posts.find((p) => p.url === "invoices/bulk-import/")!.body.invoices[0];
    expect(sent).toMatchObject({ invoiceNumber: "INV/41", customerName: "Registered Buyer", customerGST: "27AAAAA0000A1Z5" });
  });
});

describe("a backup's sale and its place of supply (review of B-05)", () => {
  it("carries the place the sale records", () => {
    const sale = { id: 42, invoice_number: "INV/42", invoice_date: "2026-04-01", customer: 7, customer_name: "Kerala Walk-in",
      business: "b1", type_of_invoice: "outward", total_amount: "10300.000", place_of_supply: "32", line_items: [] };
    expect(backupInvoiceToImportRow(sale, new Map(backup.businesses.map((b) => [b.id, b]))).placeOfSupply).toBe("32");
  });
});

describe("a restore by someone who may not add firms (D-16, review of G7)", () => {
  it("skips the firm the server refuses, says why, and restores the rest", async () => {
    const { api, posts } = fakeApi({}, { created: 1, skipped: 0, errors: [] });
    api.post.mockImplementation(async (url: string, body: any) => {
      posts.push({ url, body });
      if (url === "businesses/") throw Object.assign(new Error("Request failed with status code 403"), {
        response: { status: 403, data: { detail: "Only an admin can add a firm: its GSTIN and bank account go on every bill." } } });
      return { data: url.includes("bulk-import") ? { created: 1, skipped: 0, errors: [] } : { id: posts.length } };
    });
    const report = await restoreBackup(backup, api);
    expect(report.businesses).toBe(0);
    expect(report.skipped).toEqual(["LODHA JEWELLERS", "Existing Biz"].map((firm) =>
      `${firm}: Only an admin can add a firm: its GSTIN and bank account go on every bill.`));
    expect([report.products, report.customers, report.invoices.created]).toEqual([2, 2, 1]);
  });
});

describe("a firm the server won't take as the backup has it (review of G8, I3)", () => {
  function refusing(status: number, data: object) {
    const { api, posts } = fakeApi({}, { created: 1, skipped: 0, errors: [] });
    api.post.mockImplementation(async (url: string, body: unknown) => {
      posts.push({ url, body });
      if (url === "businesses/") throw Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });
      return { data: url.includes("bulk-import") ? { created: 1, skipped: 0, errors: [] } : { id: posts.length } };
    });
    return { api, posts };
  }

  it("restores a firm whose prefix predates the prefix check without it, and says so", async () => {
    // "SGJ/" was refused with a 400, and the restore stopped there: no later firm, product, customer or bill.
    const { api, posts } = fakeApi({});
    const report = await restoreBackup({ businesses: [{ name: "OLD FIRM", invoice_prefix: "SGJ/" }] }, api);
    expect(posts.find((p) => p.url === "businesses/")!.body).not.toHaveProperty("invoice_prefix");
    expect(report.businesses).toBe(1);
    expect(report.skipped).toEqual(['OLD FIRM: its invoice prefix "SGJ/" wasn\'t restored (letters, digits and dashes only). Set a new one on the firm.']);
  });

  it("skips any firm the server refuses, says why, and restores the rest", async () => {
    const { api } = refusing(400, { gst_number: ["Enter a valid GSTIN."] });
    const report = await restoreBackup(backup, api);
    expect(report.skipped).toEqual(["LODHA JEWELLERS", "Existing Biz"].map((firm) => `${firm}: gst_number: Enter a valid GSTIN.`));
    expect([report.businesses, report.products, report.customers, report.invoices.created]).toEqual([0, 2, 2, 1]);
  });

  it("still stops at a failure that isn't the firm's", async () => {
    const { api } = refusing(500, {});
    await expect(restoreBackup(backup, api)).rejects.toThrow("500");
  });
});

describe("a restore gives back the bill it saved (D-05)", () => {
  // billing/tests/test_backup_restore.py imports fx.row and reads back fx.invoice.
  it("sends the lines' units, the payment mode and the e-way details", () => {
    const row = backupInvoiceToImportRow(fx.invoice, new Map([[fx.firm.id, fx.firm]]), new Map([[String(fx.customer.id), fx.customer]]));
    expect(row).toEqual(fx.row);
  });

  it("puts back the firm's invoice prefix and the product's unit", async () => {
    const { api, posts } = fakeApi({});
    await restoreBackup({ businesses: [fx.firm], products: [fx.product] }, api);
    expect(posts.find((p) => p.url === "businesses/")!.body.invoice_prefix).toBe("LJ");
    expect(posts.find((p) => p.url === "products/")!.body.default_unit).toBe("ct");
  });

  it("puts back the firm's starting credit (review of PR 1, I4)", async () => {
    // Restored without it, the credit chain started from nothing and the net tax was overstated.
    const { api, posts } = fakeApi({});
    await restoreBackup({ businesses: [fx.firm] }, api);
    expect(posts.find((p) => p.url === "businesses/")!.body).toMatchObject({
      opening_credit_month: "2026-04-01", opening_credit_cgst: "1200.00", opening_credit_sgst: "1200.00", opening_credit_igst: "350.50" });
  });

  it("leaves a firm's starting credit to the server when the backup has none", async () => {
    const { api, posts } = fakeApi({});
    await restoreBackup({ businesses: [{ name: "OLD FIRM" }] }, api);
    expect(posts[0].body).not.toHaveProperty("opening_credit_month");
  });

  it("sends no party copy for a bill from before bills kept one", () => {
    const { party_name: _n, party_address: _a, party_gstin: _g, party_state: _s, ...before } = fx.invoice;
    const row = backupInvoiceToImportRow(before, new Map([[fx.firm.id, fx.firm]]), new Map([[String(fx.customer.id), fx.customer]]));
    expect(row).not.toHaveProperty("partyName");
  });

  it("leaves a product's unit to the server when the backup has none", async () => {
    const { api, posts } = fakeApi({});
    await restoreBackup({ products: [{ name: "Gold Chain", gstRate: 3 }] }, api);
    expect(posts[0].body).not.toHaveProperty("default_unit");
  });
});

describe("a product the server won't take as the backup has it (review of P2-G1, I1)", () => {
  it("is skipped with the server's reason, and the rest is restored", async () => {
    // Saved at 0.03% by A-28, the rate is off the slab list, which the server now refuses: the restore threw there,
    // and no customer or invoice came back.
    const { api, posts } = fakeApi({}, { created: 1, skipped: 0, errors: [] });
    api.post.mockImplementation(async (url: string, body: { name?: string }) => {
      posts.push({ url, body });
      if (url === "products/" && body.name === "Tiny Rate") throw Object.assign(new Error("Request failed with status code 400"), {
        response: { status: 400, data: { gst_tax_rate: ["Use a GST slab: 0%, 0.1%, 0.25%, 1%, 1.5%, 3%, 5%, 12%, 18%, 28% or 40%."] } } });
      return { data: url.includes("bulk-import") ? { created: 1, skipped: 0, errors: [] } : { id: posts.length } };
    });
    const report = await restoreBackup({ ...backup, products: [{ name: "Tiny Rate", hsn_code: "711311", gst_tax_rate: "0.0003" },
      { name: "Gold Coin", hsn_code: "711890", gst_tax_rate: "0.0300" }] }, api);
    expect(report.products).toBe(1);
    expect(report.skipped.some((s) => s.startsWith("Tiny Rate: ") && s.includes("Use a GST slab"))).toBe(true);
    expect(report.customers).toBeGreaterThan(0);
    // As stored: the server reads 0.25 and 1 as their slabs, and refuses what isn't one.
    expect(posts.find((p) => p.url === "products/" && (p.body as { name: string }).name === "Tiny Rate")!.body)
      .toMatchObject({ gst_tax_rate: "0.0003" });
  });

  it("still stops at a failure that isn't the product's", async () => {
    // Only a refusal is the product's: a server error, skipped as one, would restore a firm's bills without it.
    const { api, posts } = fakeApi({});
    api.post.mockImplementation(async (url: string, body: unknown) => {
      posts.push({ url, body });
      if (url === "products/") throw Object.assign(new Error("Request failed with status code 500"), { response: { status: 500, data: {} } });
      return { data: { id: posts.length } };
    });
    await expect(restoreBackup({ products: [{ name: "Gold Coin", hsn_code: "711890", gst_tax_rate: "0.0300" }] }, api))
      .rejects.toThrow("500");
  });
});

describe("a customer the server won't take as the backup has it (full review of PR 2, R3-I2)", () => {
  // A State the old CSV import stored as "Maharashtra", an email from before the check: the restore threw there, and
  // no later customer and not one bill came back, the disaster restore lost whole.
  it("is skipped with the server's reason, and the rest and the bills are restored", async () => {
    const { api, posts } = fakeApi({}, { created: 1, skipped: 0, errors: [] });
    api.post.mockImplementation(async (url: string, body: { name?: string }) => {
      posts.push({ url, body });
      if (url === "customers/" && body.name === "OLD BUYER") throw Object.assign(new Error("Request failed with status code 400"), {
        response: { status: 400, data: { state_name: ['"Maharashtra" is not a valid choice.'] } } });
      return { data: url.includes("bulk-import") ? { created: 1, skipped: 0, errors: [] } : { id: posts.length } };
    });
    const report = await restoreBackup({ ...backup, customers: [{ name: "OLD BUYER", state_name: "Maharashtra" },
      { name: "New Buyer", state_name: "RAJASTHAN" }] }, api);
    expect(report.customers).toBe(1);
    expect(report.skipped).toEqual(['OLD BUYER: state_name: "Maharashtra" is not a valid choice.']);
    expect(posts.filter((p) => p.url === "customers/").map((p) => p.body.name)).toEqual(["OLD BUYER", "New Buyer"]);
    expect(posts.filter((p) => p.url === "invoices/bulk-import/")).toHaveLength(1);
    expect(report.invoices.created).toBe(1);
  });

  it("still stops at a failure that isn't the customer's", async () => {
    const { api, posts } = fakeApi({});
    api.post.mockImplementation(async (url: string, body: unknown) => {
      posts.push({ url, body });
      if (url === "customers/") throw Object.assign(new Error("Request failed with status code 500"), { response: { status: 500, data: {} } });
      return { data: { id: posts.length } };
    });
    await expect(restoreBackup({ customers: [{ name: "New Buyer" }], invoices: backup.invoices }, api)).rejects.toThrow("500");
    expect(posts.some((p) => p.url === "invoices/bulk-import/")).toBe(false);
  });
});

describe("a restored customer's firms (full review of PR 2, R3-M6)", () => {
  // Posted without its firms, a customer added for a firm but not yet billed came back in no firm's list.
  it("are linked again: each backup firm, by name, to the firm on file or the one just restored", async () => {
    const bodies: Record<string, unknown>[] = [];
    const api = {
      get: vi.fn(async (url: string) => ({ data: { next: null,
        results: url.startsWith("businesses/") ? [{ id: 7, name: "Kiran Gold House" }] : [] } })),
      post: vi.fn(async (url: string, body: Record<string, unknown>) => {
        if (url === "customers/") bodies.push(body);
        return { data: url === "businesses/" ? { id: 12 } : { id: 1, created: 0, skipped: 0, errors: [] } };
      }),
    };
    await restoreBackup({ businesses: [{ id: 1, name: "AARAV JEWELLERS" }, { id: 2, name: "KIRAN GOLD HOUSE" }],
      customers: [{ id: "c1", name: "NO BILL YET", businesses: [1, 2] }, { id: "c2", name: "OLD BACKUP" }, { id: "c3", name: "GONE FIRM", businesses: [9] }],
      products: [], invoices: [] }, api as never);
    expect(bodies.map((b) => [b.name, b.businesses])).toEqual([["NO BILL YET", [12, 7]], ["OLD BACKUP", undefined],
                                                               ["GONE FIRM", undefined]]);
  });
});

describe("a restore's failures are bills, not the server's messages (full review of PR 2, R3-M7)", () => {
  it("counts a bill refused for three of its lines once", () => {
    // Bills refused are those skipped and not on file: one bill of three refused lines read "3 failed".
    const report = { businesses: 0, products: 0, customers: 0, skipped: [],
                     invoices: { created: 4, skipped: 2, errors: ["Invoice 9 item 'A': x", "Invoice 9 item 'B': x",
                                 "Invoice 9 item 'C': x"], errorCount: 3, alreadyOnFile: 1 } };
    expect(restoreSummary(report)).toMatchObject({ failed: 1, title: "Restore finished with errors" });
  });
});

describe("bulk import's notes on a restore (full review of PR 2, R1-M4)", () => {
  const note = (n: number) => `Invoice ${n} of 10-05-2026: its total 10500.00 is Rs 199.59 from its lines (10300.41). `
    + "Booked at its lines, rounded to the rupee.";

  it("are kept from every chunk, and counted past the 20 a reply sends", async () => {
    const invoices = Array.from({ length: 150 }, (_, i) => ({ ...backup.invoices[0], invoiceNumber: String(i + 1) }));
    const { api } = fakeApi({}, { created: 100, skipped: 0, errors: [], notes: [note(1)], note_count: 21 });
    const report = await restoreBackup({ businesses: backup.businesses, invoices }, api);
    expect([report.invoices.notes, report.invoices.noteCount]).toEqual([[note(1), note(1)], 42]);
  });

  it("are said apart from the failures, as no failure, with how many more", () => {
    const report = { businesses: 0, products: 0, customers: 0, skipped: [],
                     invoices: { created: 5, skipped: 0, errors: [], errorCount: 0, alreadyOnFile: 0,
                                 notes: [note(1), note(2), note(3), note(4)], noteCount: 25 } };
    expect(restoreSummary(report)).toEqual({ failed: 0, title: "Restore Complete",
      description: "Created 0 businesses, 0 products, 0 customers · 5 invoices imported, 0 already on file · "
        + `Notes: ${note(1)} | ${note(2)} | ${note(3)} …and 22 more.` });
  });
});

describe("a restore's HSN codes GSTR-1 won't take (PR 1's hand-on to PR 2, C-19)", () => {
  // GSTR-1's HSN summary takes codes of 4, 6 or 8 digits. A backup's sales come back through bulk import, which books a
  // line's own code, or for a blank one its product's on file; and its products through the products API, which takes
  // any code. Both came back without a word. Noted, a product as the product file notes it, and restored as today.
  // `bulk` is bulk import's reply, or one a chunk of 100 bills.
  function onFileApi(products: { name: string; hsn_code: string }[], bulk: object | object[]) {
    const replies = Array.isArray(bulk) ? bulk : [bulk];
    let sent = 0;
    const api = {
      get: vi.fn(async (url: string) => ({ data: { results: url.startsWith("products/") ? products : [], next: null } })),
      post: vi.fn(async (url: string) => ({ data: url.includes("bulk-import") ? replies[Math.min(sent++, replies.length - 1)]
        : { id: 1 } })),
    };
    return api as unknown as Parameters<typeof restoreBackup>[1];
  }
  const bill = (invoiceNumber: string, type: string, ...items: [string, string][]) => ({
    invoiceNumber, invoice_date: "2026-09-15", customerName: "New Buyer", businessId: "b1", type, total: 10300,
    items: items.map(([productName, hsn]) => ({ productName, hsn, gstRate: 3, qty: 1, rate: 10000, cgst: 150, sgst: 150,
                                                amount: 10300 })),
  });
  const serverNote = "Invoice S9 of 15-09-2026: its total 10500.00 is Rs 199.59 from its lines (10300.41). Booked at its lines.";

  it("notes a booked sale's line by the code booked, a blank one its product's, and a product restored", async () => {
    const api = onFileApi([{ name: "Gold Chain", hsn_code: "711319" }, { name: "Silver Payal", hsn_code: "" }],
      { created: 4, skipped: 1, errors: [], created_bills: [{ row: 0 }, { row: 1 }, { row: 3 }, { row: 4 }],
        notes: [serverNote], note_count: 1 });
    const report = await restoreBackup({
      businesses: backup.businesses,
      products: [{ name: "Gold Ornaments", hsn: "71131", gstRate: 3 }, { name: "Diamond", hsn: "7102", gstRate: 0.25 }],
      invoices: [
        // 71131 as the line has it; Gold Chain's blank booked as its product's on file, 711319.
        bill("S1", "OUTWARD", ["Gold Ornaments", "71131"], ["Gold Chain", ""]),
        // Blank, and its product on file has none either.
        bill("S2", "OUTWARD", ["Silver Payal", ""]),
        // Not booked (the server refused it, or had it on file): no note.
        bill("S3", "OUTWARD", ["Gold Ornaments", "71131"]),
        // A purchase: a supplier's code blocks no filing.
        bill("P1", "INWARD", ["Gold Ornaments", "71131"], ["Silver Payal", ""]),
        // Blank, booked as the product just restored, of 4 digits, its name's case aside.
        bill("S4", "OUTWARD", ["diamond", ""]),
      ],
    }, api);
    expect(report.invoices.notes).toEqual([
      serverNote,
      "Product 'Gold Ornaments': HSN 71131 isn't 4, 6 or 8 digits. Saved as given; check it.",
      "Invoice S1 of 15-09-2026: GSTR-1 takes HSN codes of 4, 6 or 8 digits: Gold Ornaments has 71131. "
        + "Correct it in Products, then pick the product again on this bill.",
      "Invoice S2 of 15-09-2026: GSTR-1 takes HSN codes of 4, 6 or 8 digits: Silver Payal has none. "
        + "Correct it in Products, then pick the product again on this bill.",
    ]);
    expect(report.invoices.noteCount).toBe(4);
    expect([report.products, report.invoices.created, report.skipped]).toEqual([2, 4, []]);
  });

  it("notes nothing of codes of 4, 6 or 8 digits", async () => {
    const api = onFileApi([], { created: 1, skipped: 0, errors: [], created_bills: [{ row: 0 }] });
    const report = await restoreBackup({ businesses: backup.businesses, products: [{ name: "Silver Coin", hsn: "7106" }],
      invoices: [bill("S5", "OUTWARD", ["Silver Coin", "7106"], ["Gold Chain", "711319"], ["Diamond Ring", "71131910"])] }, api);
    expect([report.invoices.notes, report.invoices.noteCount]).toEqual([[], 0]);
  });

  // The review's probes C1 and C2 (HSN review, HSN-6): the two mutants no test killed.
  it("names a second chunk's bill by its own row: the server's row is the chunk's", async () => {
    const bills = Array.from({ length: 101 }, (_, i) => bill(`S${i + 1}`, "OUTWARD", ["Gold Chain", i === 100 ? "71131" : "711319"]));
    const report = await restoreBackup({ invoices: bills }, onFileApi([], [
      { created: 0, skipped: 100, errors: [], created_bills: [] }, { created: 1, skipped: 0, errors: [], created_bills: [{ row: 0 }] }]));
    expect(report.invoices.notes).toEqual(["Invoice S101 of 15-09-2026: GSTR-1 takes HSN codes of 4, 6 or 8 digits: "
      + "Gold Chain has 71131. Correct it in Products, then pick the product again on this bill."]);
  });

  it("goes by a line's own code before its product's, as bulk import books it", async () => {
    // The product on file has 71131; the line's own 711319 is booked: no note. Its blank twin books 71131: a note.
    const report = await restoreBackup({ invoices: [bill("S1", "OUTWARD", ["Gold Ornaments", "711319"]),
      bill("S2", "OUTWARD", ["Gold Ornaments", ""])] }, onFileApi([{ name: "Gold Ornaments", hsn_code: "71131" }],
      { created: 2, skipped: 0, errors: [], created_bills: [{ row: 0 }, { row: 1 }] }));
    expect(report.invoices.notes).toEqual(["Invoice S2 of 15-09-2026: GSTR-1 takes HSN codes of 4, 6 or 8 digits: "
      + "Gold Ornaments has 71131. Correct it in Products, then pick the product again on this bill."]);
  });
});

describe("a backup's numbers where text was (HSN review, HSN-3)", () => {
  // A backup made by hand or by another tool may hold a JSON number. Restored before the HSN notes, the server saved it
  // as text; read as text by the notes, "71131".trim stopped the restore there: no product after it, no customer and
  // no bill came back.
  const api = (bulks: object[] = [{ created: 0, skipped: 0, errors: [] }]) => {
    let sent = 0;
    const posts: { url: string; body: Record<string, unknown> }[] = [];
    return { posts, api: {
      get: vi.fn(async () => ({ data: { results: [], next: null } })),
      post: vi.fn(async (url: string, body: Record<string, unknown>) => {
        posts.push({ url, body });
        return { data: url.includes("bulk-import") ? bulks[Math.min(sent++, bulks.length - 1)] : { id: 1 } };
      }),
    } as unknown as Parameters<typeof restoreBackup>[1] };
  };

  it("restores a product whose HSN is a number, noted as text, and the customers after it", async () => {
    const { api: server, posts } = api();
    const report = await restoreBackup({ products: [{ name: "Gold Coin", hsn: 71131, gstRate: 3 }, { name: "Silver Coin", hsn: 7106 }],
      customers: [{ name: "New Buyer" }], invoices: [] }, server);
    expect([report.products, report.customers]).toEqual([2, 1]);
    expect(posts.filter((p) => p.url === "products/").map((p) => p.body.hsn_code)).toEqual(["71131", "7106"]);
    expect(report.invoices.notes).toEqual(["Product 'Gold Coin': HSN 71131 isn't 4, 6 or 8 digits. Saved as given; check it."]);
  });

  it("restores a sale whose line names its product by a number, and the bills after it", async () => {
    const sale = (n: string, productName: string | number) => ({ ...backup.invoices[0], invoiceNumber: n,
      items: [{ ...backup.invoices[0].items[0], productName, hsn: "711319" }] });
    const bills = [sale("S1", 916), ...Array.from({ length: 100 }, (_, i) => sale(`S${i + 2}`, "Gold"))];
    const { api: server } = api([{ created: 100, skipped: 0, errors: [], created_bills: Array.from({ length: 100 }, (_, row) => ({ row })) },
      { created: 1, skipped: 0, errors: [], created_bills: [{ row: 0 }] }]);
    const report = await restoreBackup({ businesses: backup.businesses, invoices: bills }, server);
    expect([report.invoices.created, report.invoices.notes]).toEqual([101, []]);
  });
});

describe("a restore after a firm rename (the audit rerun's O-1)", () => {
  // The firm step went by name: renamed, a firm was posted again under its old name with its GSTIN, and bulk import,
  // taking the newest firm of a GSTIN, booked its whole book again under it, filed months too, "Restore Complete".
  const KIRAN = "08VRHFA2322D1ZI";
  function server(firms: object[], bulk: object = { created: 0, skipped: 2, errors: [], already_on_file_count: 2 }) {
    // A post's body as the restore sends it: a firm's or customer's fields, or bulk import's rows.
    type Body = { name?: string; businesses?: unknown; invoices: Array<Record<string, unknown>> };
    const posts: { url: string; body: Body }[] = [];
    const api = {
      get: vi.fn(async (url: string) => ({ data: { next: null, results: url.startsWith("businesses/") ? firms : [] } })),
      post: vi.fn(async (url: string, body: Body) => {
        posts.push({ url, body });
        return { data: url.includes("bulk-import") ? bulk : { id: 50 + posts.length } };
      }),
    };
    return { api: api as unknown as Parameters<typeof restoreBackup>[1], posts, firmPosts: () => posts.filter((p) => p.url === "businesses/").map((p) => p.body.name) };
  }
  // A backup made before the rename: the firm, a customer of it, and two of its bills as the API lists them.
  const before = (id: number, name: string, gst_number: string) => ({
    businesses: [{ id, name, gst_number, state_name: "RAJASTHAN" }],
    customers: [{ id: 3, name: "WALK-IN", businesses: [id] }],
    invoices: ["1", "2"].map((n) => ({ id: Number(n), invoice_number: `K-${n}`, invoice_date: "2026-05-10", customer: 3,
      customer_name: "WALK-IN", business: id, business_name: name, type_of_invoice: "outward", total_amount: "10300.000",
      line_items: [] })),
  });

  it.each([
    ["the admin's", 6, "KIRAN GOLD HOUSE (SANDBOX)", "KIRAN GOLD HOUSE PVT LTD (SANDBOX)", KIRAN],
    ["the owner's", 5, "MEERA ORNAMENTS (SANDBOX)", "MEERA ORNAMENTS PVT LTD (SANDBOX)", "08WWUFP9975S1ZN"],
  ])("finds %s renamed firm by its GSTIN: no second firm, its bills on file, and says so", async (_who, id, old, now, gstin) => {
    const { api, posts, firmPosts } = server([{ id, name: now, gst_number: gstin }, { id: 4, name: "AARAV JEWELLERS (SANDBOX)",
                                                                                 gst_number: "08DLTFT2681H1ZV" }]);
    const report = await restoreBackup(before(id, old, gstin), api);
    expect(firmPosts()).toEqual([]);
    expect(report.businesses).toBe(0);
    // Its customer linked to it, and its bills sent under the firm found, as bulk import finds them on file.
    expect(posts.find((p) => p.url === "customers/")!.body.businesses).toEqual([id]);
    const rows = posts.find((p) => p.url === "invoices/bulk-import/")!.body.invoices;
    expect(rows.map((r) => [r.invoiceNumber, r.firmName, r.firmGSTIN])).toEqual([["K-1", now, gstin], ["K-2", now, gstin]]);
    expect(restoreSummary(report)).toEqual({ failed: 0, title: "Restore Complete",
      description: "Created 0 businesses, 0 products, 1 customers · 0 invoices imported, 2 already on file · Notes: "
        + `The backup's ${old} is your firm ${now} (same GSTIN).` });
  });

  it("compares GSTINs in capitals with the spaces out, and says nothing of a firm found under its own name", async () => {
    const { api, firmPosts } = server([{ id: 6, name: "Kiran Gold House", gst_number: " 08vrhfa2322d1zi" }]);
    const report = await restoreBackup(before(6, "KIRAN GOLD HOUSE", "08VRHFA 2322D1ZI"), api);
    expect([firmPosts(), report.invoices.notes]).toEqual([[], []]);
  });

  it("still finds a firm with no GSTIN by its name, and makes a firm whose GSTIN no firm has", async () => {
    const { api, posts, firmPosts } = server([{ id: 6, name: "KIRAN GOLD HOUSE", gst_number: KIRAN }]);
    const backup = before(1, "SHREE GOLD", "");
    backup.businesses.push({ id: 2, name: "MUMBAI GEMS", gst_number: "27AAACM1234A1Z5", state_name: "MAHARASHTRA" });
    const report = await restoreBackup({ ...backup, businesses: [...backup.businesses, { id: 6, name: "kiran gold house",
                                                                                           gst_number: "", state_name: "" }] }, api);
    expect(firmPosts()).toEqual(["SHREE GOLD", "MUMBAI GEMS"]);
    expect([report.businesses, report.invoices.notes]).toEqual([2, []]);
    expect(posts.find((p) => p.url === "invoices/bulk-import/")!.body.invoices[0].firmName).toBe("SHREE GOLD");
  });

  describe("two firms on file of the backup firm's GSTIN", () => {
    const pair = [{ id: 6, name: "KIRAN GOLD HOUSE PVT LTD", gst_number: KIRAN }, { id: 10, name: "KIRAN GOLD HOUSE", gst_number: KIRAN }];

    it("is the one of its exact name, case and spaces aside", async () => {
      const { api, posts, firmPosts } = server(pair);
      const report = await restoreBackup(before(6, "Kiran Gold  House Pvt Ltd", KIRAN), api);
      expect(firmPosts()).toEqual([]);
      expect(posts.find((p) => p.url === "customers/")!.body.businesses).toEqual([6]);
      expect(posts.find((p) => p.url === "invoices/bulk-import/")!.body.invoices[0].firmName).toBe("KIRAN GOLD HOUSE PVT LTD");
      expect(report.skipped).toEqual([]);
    });

    it("naming neither, makes no third firm and says why; its bills go as the backup names them, for the server to refuse", async () => {
      const { api, posts, firmPosts } = server(pair, { created: 0, skipped: 2, errors: ["Invoice K-1: two firms …"], error_count: 2 });
      const report = await restoreBackup(before(6, "KIRAN JEWELLERS", KIRAN), api);
      expect(firmPosts()).toEqual([]);
      expect(report.skipped).toEqual([`KIRAN JEWELLERS: two firms have GSTIN ${KIRAN} (KIRAN GOLD HOUSE PVT LTD, KIRAN GOLD `
        + "HOUSE), and neither is the backup's name, so neither was taken for it."]);
      expect(posts.find((p) => p.url === "customers/")!.body.businesses).toBeUndefined();
      expect(posts.find((p) => p.url === "invoices/bulk-import/")!.body.invoices[0].firmName).toBe("KIRAN JEWELLERS");
      expect(restoreSummary(report).title).toBe("Restore finished with errors");
    });
  });

  it("takes neither when the backup firm's GSTIN is another firm's and its own name is on file (RR-4)", async () => {
    // KIRAN's GSTIN, corrected since the backup, is MEERA's now: taken as MEERA, KIRAN's bills were booked again under
    // her, with a note that it was the same firm.
    const { api, posts, firmPosts } = server([{ id: 6, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
                                              { id: 7, name: "MEERA ORNAMENTS", gst_number: KIRAN }],
                                             { created: 0, skipped: 2, errors: ["Invoice K-1: GSTIN …"], error_count: 2 });
    const report = await restoreBackup(before(6, "Kiran Gold House", KIRAN), api);
    expect(firmPosts()).toEqual([]);
    expect(report.skipped).toEqual([`Kiran Gold House: its GSTIN ${KIRAN} is your firm MEERA ORNAMENTS's, and your firm `
      + "KIRAN GOLD HOUSE has its name, so neither was taken for it."]);
    expect(report.invoices.notes).toEqual([]);
    expect(posts.find((p) => p.url === "customers/")!.body.businesses).toBeUndefined();
    // Its bills go as the backup names them, for the server to refuse in its words.
    expect(posts.find((p) => p.url === "invoices/bulk-import/")!.body.invoices[0].firmName).toBe("Kiran Gold House");
  });

  it("takes no firm by a placeholder for a GSTIN (RR-5)", async () => {
    // SHREE GOLD holds "NA" from before H12: the backup's MAHESH JEWELLERS (NA) was taken as it, its bills sent under
    // SHREE GOLD's name, with a note that it was the same GSTIN.
    const { api, posts, firmPosts } = server([{ id: 1, name: "SHREE GOLD", gst_number: "NA" }]);
    const report = await restoreBackup(before(2, "MAHESH JEWELLERS", "NA"), api);
    expect([firmPosts(), report.invoices.notes]).toEqual([["MAHESH JEWELLERS"], []]);
    expect(posts.find((p) => p.url === "invoices/bulk-import/")!.body.invoices[0].firmName).toBe("MAHESH JEWELLERS");
  });

  // RR-7: the restore's question names each firm it will add, as its firm step decides.
  it.each([
    ["renamed and given a new GSTIN, which no key can catch", [{ id: 6, name: "KIRAN GOLD HOUSE PVT LTD", gst_number: "08AAGPL3375F1ZO" }],
     "KIRAN GOLD HOUSE", KIRAN, [{ name: "KIRAN GOLD HOUSE", gstin: KIRAN, bills: 2 }]],
    ["renamed, its GSTIN kept", [{ id: 6, name: "KIRAN GOLD HOUSE PVT LTD", gst_number: KIRAN }], "KIRAN GOLD HOUSE", KIRAN, []],
    ["on file by its name", [{ id: 6, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }], "kiran gold house", "", []],
    ["its GSTIN another firm's, its name on file", [{ id: 6, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
                                                    { id: 7, name: "MEERA ORNAMENTS", gst_number: KIRAN }], "KIRAN GOLD HOUSE", KIRAN, []],
    ["a placeholder's", [{ id: 1, name: "SHREE GOLD", gst_number: "NA" }], "MAHESH JEWELLERS", "NA", [{ name: "MAHESH JEWELLERS", gstin: "", bills: 2 }]],
  ])("the question's firms to add are those the restore adds: %s", async (_case, firms, name, gstin, adding) => {
    const backup = before(6, name, gstin);
    expect(firmsToAdd(backup, firms)).toEqual(adding);
    const { api, firmPosts } = server(firms);
    await restoreBackup(backup, api);
    expect(firmPosts()).toEqual(adding.map((f) => f.name));
  });

  it("restores a backup's two firms of one GSTIN as two, onto a book with neither", async () => {
    const { api, firmPosts } = server([]);
    const backup = before(1, "KIRAN GOLD HOUSE", KIRAN);
    backup.businesses.push({ id: 2, name: "KIRAN GOLD HOUSE BRANCH", gst_number: KIRAN, state_name: "RAJASTHAN" });
    await restoreBackup(backup, api);
    expect(firmPosts()).toEqual(["KIRAN GOLD HOUSE", "KIRAN GOLD HOUSE BRANCH"]);
  });
});
