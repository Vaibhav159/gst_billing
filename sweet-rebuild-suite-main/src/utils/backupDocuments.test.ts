/**
 * Delivery challans and credit notes in the full backup (C-30). The backup saves each in a list of its own, every
 * page, checked against the server's count. A restore brings the credit notes back after the bills, each against its
 * own bill and lines, and keeps the challans in the file. Neither ever reaches the bulk import, which books any row not
 * marked inward as a sale.
 */
import type { AxiosInstance } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("@/utils/api", () => ({ default: { get: (url: string) => get(url), post: vi.fn(async () => ({ data: {} })) } }));

import { buildFullBackup, describeCounts, restorePrompt } from "./fullBackup";
import { restoreBackup, restoreSummary } from "./restoreBackup";

// ── The backup ──
const challan = (id: number) => ({ id, business: 1, challan_number: `DC/2026-27/${id}`, challan_date: "2026-11-10", lines: [{ id: id * 10, quantity: "4.200" }] });
const creditNote = (id: number) => ({ id, business: 1, invoice: 70, note_number: `CN/2026-27/${id}`, note_date: "2026-11-20", lines: [{ source_line_id: 702, quantity: "5.200" }] });
const pages: Record<string, Record<string, { results: unknown[]; next: string | null }>> = {
  "businesses/": { "1": { results: [{ id: 1, name: "LODHA JEWELLERS" }], next: null } },
  "customers/": { "1": { results: [], next: null } },
  "products/": { "1": { results: [], next: null } },
  "invoices/": { "1": { results: [{ id: 70, invoice_number: "208", type_of_invoice: "outward", line_items: [] }], next: null } },
  "delivery-challans/": {
    "1": { results: [challan(1)], next: "http://testserver/api/delivery-challans/?page=2&page_size=200" },
    "2": { results: [challan(2)], next: null },
  },
  "credit-notes/": { "1": { results: [creditNote(1)], next: null } },
};
const serverCounts: Record<string, number> = { "businesses/": 1, "customers/": 0, "products/": 0, "invoices/": 1, "delivery-challans/": 2, "credit-notes/": 1 };

beforeEach(() => {
  get.mockReset();
  get.mockImplementation((url: string) => {
    const u = new URL(url, "http://testserver/api/");
    const path = u.pathname.replace(/^\/api\//, "");
    const page = pages[path]?.[u.searchParams.get("page") || "1"];
    return page ? Promise.resolve({ data: { count: serverCounts[path], ...page } }) : Promise.reject(new Error(`unexpected ${url}`));
  });
});

describe("the full backup's challans and credit notes (C-30)", () => {
  it("saves each in its own list, every page, never among the invoices", async () => {
    const backup = await buildFullBackup();
    expect(backup.challans.map((c) => c.challan_number)).toEqual(["DC/2026-27/1", "DC/2026-27/2"]);
    expect(backup.creditNotes.map((n) => n.note_number)).toEqual(["CN/2026-27/1"]);
    expect(backup.invoices.map((i) => i.invoice_number)).toEqual(["208"]);
    expect(backup.version).toBe("4.2");
    const asked = get.mock.calls.map(([url]) => String(url));
    expect(asked).toEqual(expect.arrayContaining(["delivery-challans/?page_size=200", "credit-notes/?page_size=200"]));
  });

  it("counts them, in the file and in what it says", async () => {
    const backup = await buildFullBackup();
    expect(backup.counts).toMatchObject({ invoices: 1, challans: 2, creditNotes: 1 });
    expect(backup.totalRecords).toBe(1 + 1 + 2 + 1);
    expect(backup.warnings).toEqual([]);
    expect(describeCounts(backup.counts)).toBe("1 business, 0 customers, 0 products, 1 invoice, 2 delivery challans, 1 credit note");
  });

  it("checks each against the server's count", async () => {
    serverCounts["credit-notes/"] = 3;
    try {
      expect((await buildFullBackup()).warnings).toEqual([
        "credit notes: 1 saved, but the server counted 3. Records changed while the backup ran; take another.",
      ]);
    } finally {
      serverCounts["credit-notes/"] = 1;
    }
  });

  it("says before a restore what happens to them", () => {
    const text = restorePrompt("gst-backup.json",
      { businesses: 1, customers: 0, products: 0, invoices: 1, inwardBills: 0, challans: 2, creditNotes: 1 }, null);
    expect(text).toContain("This backup holds: 1 business, 0 customers, 0 products, 1 invoice, 2 delivery challans, 1 credit note.");
    expect(text).toContain("Credit notes come back after their bills, each against its own bill.");
    expect(text).toContain("Delivery challans stay in the file: they are not restored.");
  });
});

// ── The restore ──
const billLine = (id: number, name: string) => ({ id, product_name: name, hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.000",
  rate: "6000.00", amount: "61800.00", cgst: "900.00", sgst: "900.00", igst: "0.00", unit: "gms" });
const saved = {
  businesses: [{ id: 9, name: "LODHA JEWELLERS", gst_number: "08ABCDE1234A1Z5" }],
  customers: [{ id: 7, name: "SONA ORNAMENTS", gst_number: "24AACFS5512M1Z8" }],
  products: [],
  invoices: [
    { id: 70, invoice_number: "208", invoice_date: "2026-11-12", type_of_invoice: "outward", business: 9, business_name: "LODHA JEWELLERS",
      customer: 7, customer_name: "SONA ORNAMENTS", total_amount: "123600.00", line_items: [billLine(701, "Necklace"), billLine(702, "Ring")] },
    { id: 71, invoice_number: "209", invoice_date: "2026-11-13", type_of_invoice: "outward", business: 9, business_name: "LODHA JEWELLERS",
      customer: 7, customer_name: "SONA ORNAMENTS", total_amount: "61800.00", line_items: [billLine(711, "Bangle")] },
  ],
  challans: [challan(1), challan(2)],
  creditNotes: [
    { id: 3, business: 9, business_name: "LODHA JEWELLERS", invoice: 70, invoice_number: "208", invoice_date: "2026-11-12",
      note_number: "CN/2026-27/2", note_date: "2026-11-20", lines: [{ source_line_id: 702, quantity: "5.200" }] },
    // Its bill was never backed up nor is on file.
    { id: 4, business: 9, business_name: "LODHA JEWELLERS", invoice: 99, invoice_number: "999", invoice_date: "2026-11-13",
      note_number: "CN/2026-27/3", note_date: "2026-11-21", lines: [{ source_line_id: 991, quantity: "1.000" }] },
    // On file already.
    { id: 2, business: 9, business_name: "LODHA JEWELLERS", invoice: 71, invoice_number: "209", invoice_date: "2026-11-13",
      note_number: "CN/2026-27/1", note_date: "2026-11-14", lines: [{ source_line_id: 711, quantity: "1.000" }] },
  ],
};

/** Bill 208 on file, its party as the bill keeps it (B-27), as invoices/ lists it. */
const sona = { party_name: "SONA ORNAMENTS", party_gstin: "24AACFS5512M1Z8", customer_name: "SONA ORNAMENTS" };

type NoteOnFile = { invoice?: unknown; note_number?: unknown; lines?: { source_line_id?: unknown; quantity?: unknown }[] };

/** A note's bill and pieces, as the server's two-tab check (W-3) compares them: the set of (bill line, quantity). */
const piecesOf = (note: NoteOnFile) =>
  `${note.invoice}|${(note.lines || []).map((l) => `${l.source_line_id}:${Number(l.quantity)}`).sort().join(",")}`;

/** The server after the bulk import: the firm as id 1, bill 208 restored as id 555 with new line rows (902 is the ring). */
function server(over: { firms?: unknown[]; bills?: unknown[]; notesOnFile?: unknown[]; refuse?: unknown; bulk?: object } = {}) {
  type Body = { invoices?: { invoiceNumber: string; type: string }[] } & Record<string, unknown>;
  const posts: { url: string; body: Body }[] = [];
  const asked: string[] = [];
  const notesOnFile = over.notesOnFile ?? [{ id: 40, business: 1, note_number: "CN/2026-27/1", note_date: "2026-11-14" }];
  // What the notes on file credit, as the server's check reads them: the same pieces of a bill again are its 409
  // duplicate_credit_note, unless the post records it anyway.
  const credited = new Map((notesOnFile as NoteOnFile[]).filter((n) => n.invoice != null)
    .map((n): [string, unknown] => [piecesOf(n), n.note_number]));
  const api = {
    get: vi.fn(async (url: string) => {
      asked.push(url);
      const path = url.split("?")[0];
      const q = new URLSearchParams(url.split("?")[1] || "");
      const rows = path === "businesses/" ? over.firms ?? [{ id: 1, name: "LODHA JEWELLERS" }]
        : path === "credit-notes/" ? notesOnFile
        : path === "invoices/" ? ((over.bills ?? [
          { id: 555, business: 1, invoice_number: "208", invoice_date: "2026-11-12", ...sona, line_items: [{ id: 902 }, { id: 901 }] },
        ]) as { invoice_number: string }[]).filter((b) => b.invoice_number === q.get("invoice_number"))
        : [];
      return { data: { results: rows, next: null } };
    }),
    post: vi.fn(async (url: string, body: Body) => {
      posts.push({ url, body });
      if (url === "credit-notes/" && over.refuse) throw over.refuse;
      if (url === "credit-notes/") {
        const twin = credited.get(piecesOf(body as NoteOnFile));
        if (twin && body.override_warnings !== true) {
          throw { response: { status: 409, data: { error: "duplicate_credit_note", detail: `Credit note ${twin} already credits`
            + " these pieces of bill 208. If this is another return of the same pieces, record it anyway." } } };
        }
        credited.set(piecesOf(body as NoteOnFile), body.note_number);
      }
      return { data: url.includes("bulk-import") ? over.bulk ?? { created: 2, skipped: 0, errors: [] } : { id: posts.length } };
    }),
  };
  return { api: api as unknown as AxiosInstance, posts, asked };
}

describe("restoring a backup's credit notes and challans (C-30)", () => {
  it("posts each note after the bills, against its bill found by firm, number and date, its lines by place", async () => {
    const { api, posts, asked } = server();
    const report = await restoreBackup(saved, api);
    const urls = posts.map((p) => p.url);
    expect(urls.indexOf("credit-notes/")).toBeGreaterThan(urls.indexOf("invoices/bulk-import/"));
    expect(posts.filter((p) => p.url === "credit-notes/").map((p) => p.body)).toEqual([
      // The ring was the bill's second line, and is the restored bill's second row: 902. No equal return before it in the
      // backup, so not recorded anyway (RW-1).
      { invoice: 555, note_date: "2026-11-20", note_number: "CN/2026-27/2", lines: [{ source_line_id: 902, quantity: "5.200" }] },
    ]);
    const lookup = asked.find((url) => url.startsWith("invoices/") && url.includes("invoice_number=208"))!;
    expect(Object.fromEntries(new URLSearchParams(lookup.split("?")[1]))).toMatchObject({
      business_id: "1", invoice_number: "208", start_date: "2026-11-12", end_date: "2026-11-12", type_of_invoice: "outward" });
    expect(report.creditNotes).toEqual({ created: 1, alreadyOnFile: 1, errors: [
      "Credit note CN/2026-27/3 (bill 999 of 2026-11-13): its bill isn't on file, so it wasn't restored."] });
  });

  it("sends neither challans nor notes to the bulk import, and keeps the challans in the file", async () => {
    const { api, posts } = server();
    const report = await restoreBackup(saved, api);
    const imported = posts.filter((p) => p.url === "invoices/bulk-import/").flatMap((p) => p.body.invoices ?? []);
    expect(imported.map((r) => [r.invoiceNumber, r.type])).toEqual([["208", "OUTWARD"], ["209", "OUTWARD"]]);
    expect(JSON.stringify(imported)).not.toMatch(/DC\/2026-27|CN\/2026-27/);
    expect(posts.some((p) => p.url.startsWith("delivery-challans"))).toBe(false);
    expect(report.challansKept).toBe(2);
  });

  it("says what came back, what was kept, and which note couldn't be", async () => {
    const { api } = server();
    const summary = restoreSummary(await restoreBackup(saved, api));
    expect(summary).toEqual({ failed: 1, title: "Restore finished with errors",
      description: "Created 0 businesses, 0 products, 1 customers · 2 invoices imported, 0 already on file"
        + " · 1 credit notes restored, 1 already on file"
        + " · 2 delivery challans are in the file and kept there, not restored"
        + " · 1 failed: Credit note CN/2026-27/3 (bill 999 of 2026-11-13): its bill isn't on file, so it wasn't restored." });
  });

  it("doesn't guess between two bills that match", async () => {
    const twin = { id: 556, business: 1, invoice_number: "208", invoice_date: "2026-11-12", ...sona, line_items: [{ id: 903 }, { id: 904 }] };
    const { api, posts } = server({ bills: [
      { id: 555, business: 1, invoice_number: "208", invoice_date: "2026-11-12", ...sona, line_items: [{ id: 901 }, { id: 902 }] }, twin] });
    const report = await restoreBackup({ ...saved, creditNotes: [saved.creditNotes[0]] }, api);
    expect(posts.some((p) => p.url === "credit-notes/")).toBe(false);
    expect(report.creditNotes?.errors).toEqual([
      "Credit note CN/2026-27/2 (bill 208 of 2026-11-12): more than one bill matches it, so it wasn't restored."]);
  });

  it("doesn't guess a line when the bill on file has other lines than the backup's copy", async () => {
    const { api, posts } = server({ bills: [{ id: 555, business: 1, invoice_number: "208", invoice_date: "2026-11-12", ...sona, line_items: [{ id: 901 }] }] });
    const report = await restoreBackup({ ...saved, creditNotes: [saved.creditNotes[0]] }, api);
    expect(posts.some((p) => p.url === "credit-notes/")).toBe(false);
    expect(report.creditNotes?.errors).toEqual([
      "Credit note CN/2026-27/2 (bill 208 of 2026-11-12): its bill on file doesn't have the lines the backup's copy has, so it wasn't restored."]);
  });

  it("says why the server refused a note, and goes on", async () => {
    const refuse = { response: { status: 400, data: { note_date: ["Filed month: unlock it first."] } } };
    const { api } = server({ refuse });
    const report = await restoreBackup({ ...saved, creditNotes: [saved.creditNotes[0]] }, api);
    expect(report.creditNotes?.created).toBe(0);
    expect(report.creditNotes?.errors).toHaveLength(1);
    expect(report.creditNotes?.errors[0]).toMatch(/^Credit note CN\/2026-27\/2 \(bill 208 of 2026-11-12\): .*Filed month: unlock it first\./);
  });

  // A ring of bill 208 back: a backup's note as the API saved it.
  const ring = (id: number, note_number: string, note_date: string, quantity = "1.000") => ({ id, business: 9,
    business_name: "LODHA JEWELLERS", invoice: 70, invoice_number: "208", invoice_date: "2026-11-12", note_number, note_date,
    lines: [{ source_line_id: 702, quantity }] });
  const ringBody = (note_number: string, note_date: string, anyway: boolean) => ({ invoice: 555, note_date, note_number,
    lines: [{ source_line_id: 902, quantity: "1.000" }], ...(anyway ? { override_warnings: true } : {}) });

  it("brings back both of two equal returns of one bill, the second recorded anyway (the scoped review's RW-1)", async () => {
    // A ring back on the 20th, another on the 27th: the second was recorded with "Record it anyway" (W-3). Listed out of
    // order, the second's quantity written another way: the backup's earlier equal return is found by date, then id.
    const backup = { ...saved, creditNotes: [ring(6, "CN/2026-27/5", "2026-11-27", "1"), ring(5, "CN/2026-27/4", "2026-11-20")] };
    const second = { ...ringBody("CN/2026-27/5", "2026-11-27", true), lines: [{ source_line_id: 902, quantity: "1" }] };

    // Onto a book without them: both come back, only the second recorded anyway.
    let { api, posts } = server({ notesOnFile: [] });
    expect((await restoreBackup(backup, api)).creditNotes).toEqual({ created: 2, alreadyOnFile: 0, errors: [] });
    expect(posts.filter((p) => p.url === "credit-notes/").map((p) => p.body)).toEqual([
      ringBody("CN/2026-27/4", "2026-11-20", false), second]);

    // With the first on file: it is left alone, and the second is posted, recorded anyway.
    ({ api, posts } = server({ notesOnFile: [{ id: 41, business: 1, invoice: 555, note_number: "CN/2026-27/4", note_date: "2026-11-20",
      lines: [{ source_line_id: 902, quantity: "1.000" }] }] }));
    expect((await restoreBackup(backup, api)).creditNotes).toEqual({ created: 1, alreadyOnFile: 1, errors: [] });
    expect(posts.filter((p) => p.url === "credit-notes/").map((p) => p.body)).toEqual([second]);
  });

  it("doesn't record anyway a note whose equal return is on file only in the live book, made again since (RW-1)", async () => {
    // CN/2026-27/4 was deleted after the backup and made again as CN/2026-27/9: posted as itself, the server names it a
    // second return of the same pieces, and it is reported, not credited twice.
    const { api, posts } = server({ notesOnFile: [{ id: 49, business: 1, invoice: 555, note_number: "CN/2026-27/9",
      note_date: "2026-11-22", lines: [{ source_line_id: 902, quantity: "1.000" }] }] });
    const report = await restoreBackup({ ...saved, creditNotes: [ring(5, "CN/2026-27/4", "2026-11-20")] }, api);
    expect(posts.filter((p) => p.url === "credit-notes/").map((p) => p.body)).toEqual([ringBody("CN/2026-27/4", "2026-11-20", false)]);
    expect(report.creditNotes).toEqual({ created: 0, alreadyOnFile: 0, errors: [
      "Credit note CN/2026-27/4 (bill 208 of 2026-11-12): Credit note CN/2026-27/9 already credits these pieces of bill 208."
      + " If this is another return of the same pieces, record it anyway."] });
  });

  it("records anyway only a return equal to an earlier one of the same bill", async () => {
    // Other pieces, or the same pieces of another bill, are no twin: each goes as itself.
    const other = { ...ring(7, "CN/2026-27/6", "2026-11-28"), lines: [{ source_line_id: 702, quantity: "2.000" }] };
    const bangle = { ...ring(8, "CN/2026-27/7", "2026-11-29"), invoice: 71, invoice_number: "209", invoice_date: "2026-11-13",
      lines: [{ source_line_id: 711, quantity: "1.000" }] };
    const { api, posts } = server({ notesOnFile: [], bills: [
      { id: 555, business: 1, invoice_number: "208", invoice_date: "2026-11-12", ...sona, line_items: [{ id: 902 }, { id: 901 }] },
      { id: 556, business: 1, invoice_number: "209", invoice_date: "2026-11-13", ...sona, line_items: [{ id: 911 }] }] });
    await restoreBackup({ ...saved, creditNotes: [ring(5, "CN/2026-27/4", "2026-11-20"), other, bangle] }, api);
    expect(posts.filter((p) => p.url === "credit-notes/").map((p) => "override_warnings" in p.body)).toEqual([false, false, false]);
  });

  it("names a note whose firm isn't on file", async () => {
    const { api } = server();
    const report = await restoreBackup({ ...saved, businesses: [], creditNotes: [{ ...saved.creditNotes[0], business: 5, business_name: "GONE FIRM" }] }, api);
    expect(report.creditNotes?.errors).toEqual([
      "Credit note CN/2026-27/2 (bill 208 of 2026-11-12): its firm GONE FIRM isn't on file, so it wasn't restored."]);
  });

  it("posts no note against another party's bill of its number and date, the bill the bulk import refused", async () => {
    // PR 2's bulk import finds a sale on file by its party too, and refuses the backup's bill 208 to Sona beside
    // Mehta's 208 of that day. Found by firm, number and date alone, Sona's note went on Mehta's bill, filed as
    // Mehta's CDNR (move to PR 3's head, step 2).
    const mehta = { id: 556, business: 1, invoice_number: "208", invoice_date: "2026-11-12", party_name: "MEHTA JEWELS",
      party_gstin: "08AABFM2231K1ZC", customer_name: "MEHTA JEWELS", line_items: [{ id: 903 }, { id: 904 }] };
    const { api, posts } = server({ bills: [mehta], bulk: { created: 1, skipped: 1, error_count: 1, errors: [
      "Invoice 208 of 12-11-2026: LODHA JEWELLERS has another bill 208 of that date on file, to MEHTA JEWELS. Renumber it in the sheet."] } });
    const report = await restoreBackup({ ...saved, creditNotes: [saved.creditNotes[0]] }, api);
    expect(posts.some((p) => p.url === "credit-notes/")).toBe(false);
    expect(report.creditNotes?.errors).toEqual([
      "Credit note CN/2026-27/2 (bill 208 of 2026-11-12): bill 208 of that date on file is MEHTA JEWELS's, not SONA ORNAMENTS's, so it wasn't restored."]);
  });

  it("finds a firm renamed since the backup by its GSTIN, as bulk import finds its bills (review of the move, RV-1)", async () => {
    // Renamed with its GSTIN kept: bulk import finds bill 208 on file; the note on file is counted, the one deleted since
    // is posted again against that bill. By the name, both were "its firm isn't on file".
    const { api, posts } = server({ firms: [{ id: 1, name: "LODHA JEWELLERS PVT LTD", gst_number: "08ABCDE1234A1Z5" }] });
    const report = await restoreBackup({ ...saved, creditNotes: [saved.creditNotes[0], saved.creditNotes[2]] }, api);
    expect(report.creditNotes).toMatchObject({ created: 1, alreadyOnFile: 1, errors: [] });
    expect(posts.filter((p) => p.url === "credit-notes/").map((p) => p.body.invoice)).toEqual([555]);
  });

  it("goes by the firm's name when two firms on file share its GSTIN", async () => {
    const { api, posts } = server({ firms: [{ id: 3, name: "LODHA JEWELLERS PVT LTD", gst_number: "08ABCDE1234A1Z5" },
                                            { id: 1, name: "LODHA JEWELLERS", gst_number: "08ABCDE1234A1Z5" }] });
    const report = await restoreBackup({ ...saved, creditNotes: [saved.creditNotes[0], saved.creditNotes[2]] }, api);
    expect(report.creditNotes).toMatchObject({ created: 1, alreadyOnFile: 1, errors: [] });
    expect(posts.filter((p) => p.url === "credit-notes/").map((p) => p.body.invoice)).toEqual([555]);
  });

  it("finds its bill by the party as bulk import does: the GSTIN, else the name written another way", async () => {
    for (const party of [{ party_name: "Sona Ornaments Pvt Ltd", party_gstin: "24AACFS5512M1Z8" },
                         { party_name: "  sona  ornaments ", party_gstin: "" }]) {
      const { api, posts } = server({ bills: [{ id: 555, business: 1, invoice_number: "208", invoice_date: "2026-11-12", ...party,
        customer_name: "SONA ORNAMENTS", line_items: [{ id: 902 }, { id: 901 }] }] });
      await restoreBackup({ ...saved, creditNotes: [saved.creditNotes[0]] }, api);
      expect(posts.filter((p) => p.url === "credit-notes/").map((p) => p.body.invoice)).toEqual([555]);
    }
  });

  it("counts a refused bill and its note once each, with PR 2's notes after the failures", async () => {
    const { api } = server({ bills: [], bulk: { created: 1, skipped: 1, error_count: 1, note_count: 1,
      errors: ["Invoice 208: its firm's GSTIN 27AAACA1234A1Z5 (LODHA JEWELLERS MUMBAI) is none of ours. Add the firm, then import it again."],
      notes: ["Invoice 209 of 13-11-2026: its total 61900.00 is Rs 100.00 from its lines (61800.00). Booked at its lines, rounded to the rupee."] } });
    const summary = restoreSummary(await restoreBackup(saved, api));
    expect(summary).toEqual({ failed: 3, title: "Restore finished with errors",
      description: "Created 0 businesses, 0 products, 1 customers · 1 invoices imported, 0 already on file"
        + " · 0 credit notes restored, 1 already on file"
        + " · 2 delivery challans are in the file and kept there, not restored"
        + " · 3 failed: Invoice 208: its firm's GSTIN 27AAACA1234A1Z5 (LODHA JEWELLERS MUMBAI) is none of ours. Add the firm, then import it again."
        + " | Credit note CN/2026-27/2 (bill 208 of 2026-11-12): its bill isn't on file, so it wasn't restored."
        + " | Credit note CN/2026-27/3 (bill 999 of 2026-11-13): its bill isn't on file, so it wasn't restored."
        + " · Notes: Invoice 209 of 13-11-2026: its total 61900.00 is Rs 100.00 from its lines (61800.00). Booked at its lines, rounded to the rupee." });
  });

  it("asks nothing about notes for a backup that has none", async () => {
    const { api, asked } = server();
    const report = await restoreBackup({ ...saved, creditNotes: [], challans: [] }, api);
    expect(asked.some((url) => url.startsWith("credit-notes/") || url.startsWith("invoices/"))).toBe(false);
    expect(report.creditNotes).toBeUndefined();
    expect(report.challansKept).toBeUndefined();
  });
});
