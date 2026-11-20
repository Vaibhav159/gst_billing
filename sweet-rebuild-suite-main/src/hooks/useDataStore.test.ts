import { describe, it, expect } from "vitest";
import { buildInvoiceParams, mapDjangoInvoice } from "./useDataStore";
import { round2 } from "@/utils/money";

describe("mapDjangoInvoice — the server's total, to the paisa (A15)", () => {
  const base: any = { id: 1, invoice_number: "7", invoice_date: "2026-04-01", customer_name: "A BUYER", line_items: [], total_tax: "0" };

  it("does not round 566.05 to 566 and invent a round-off", () => {
    const inv = mapDjangoInvoice({ ...base, total_amount: "566.05" });
    expect(inv.total).toBe(566.05);
    // Only the server's round-off (B-42), and this bill has none.
    expect(inv.roundedOff).toBe(0);
  });

  it("does not round 566.50 up to 567", () => {
    expect(mapDjangoInvoice({ ...base, total_amount: "566.50" }).total).toBe(566.5);
  });

  it("a statement of 100 invoices sums to what the books hold", () => {
    // 50p per invoice: the old mapping drifted a hundred-invoice statement by Rs 50.
    const totals = Array.from({ length: 100 }, (_, i) => 100 + i + 0.5);
    const sum = totals.reduce((s, t) => s + mapDjangoInvoice({ ...base, total_amount: String(t) }).total, 0);
    expect(sum).toBeCloseTo(totals.reduce((s, t) => s + t, 0), 2);
  });
});

describe("mapDjangoInvoice — the AI-import scan (M8)", () => {
  const base: any = { id: 1, invoice_number: "7", invoice_date: "2026-04-01", total_amount: "100", line_items: [] };

  it("links the signed URLs the API sends, which production serves", () => {
    const inv = mapDjangoInvoice({
      ...base,
      source_file_url: "/api/media/invoice_sources/2026/10/bill.heic?s=abc",
      source_preview_url: "/api/media/invoice_sources/2026/10/previews/bill.jpg?s=def",
    });
    expect(inv.sourceFile).toBe("/api/media/invoice_sources/2026/10/bill.heic?s=abc");
    expect(inv.sourcePreview).toBe("/api/media/invoice_sources/2026/10/previews/bill.jpg?s=def");
  });

  it("shows no scan when the invoice has none", () => {
    const inv = mapDjangoInvoice({ ...base, source_file_url: null, source_preview_url: null });
    expect([inv.sourceFile, inv.sourcePreview]).toEqual([null, null]);
  });
});

describe("buildInvoiceParams — one query builder for the list and the exports (A16)", () => {
  it("ignores 'all' and empty filters", () => {
    const p = buildInvoiceParams({ businessId: "all", customerId: "all", search: "" } as any);
    expect(p.has("business_id")).toBe(false);
    expect(p.has("customer_id")).toBe(false);
    expect(p.has("search")).toBe(false);
  });

  it("maps the filters the list uses", () => {
    const p = buildInvoiceParams({ search: "ram", businessId: "3", customerId: "9", typeFilter: "Outward" } as any);
    expect(p.get("search")).toBe("ram");
    expect(p.get("business_id")).toBe("3");
    expect(p.get("customer_id")).toBe("9");
    expect(p.get("type_of_invoice")).toBe("outward");
  });

  // The GST page's drill-down opens the list with ?start_date&end_date and sets FY and month to "all". The summary
  // cards asked for those dates; the list and its exports dropped them and showed every period's invoices.
  it("asks for a drill-down's dates, which win over FY and month", () => {
    const p = buildInvoiceParams({
      fyFilter: "all", monthFilter: "all", gstRate: "3", startDate: "2026-09-01", endDate: "2026-09-30",
    });
    expect(p.get("start_date")).toBe("2026-09-01");
    expect(p.get("end_date")).toBe("2026-09-30");
    expect(p.get("gst_rate")).toBe("3");
  });

  it("asks for the drill-down's dates even when FY and month are set", () => {
    const p = buildInvoiceParams({ fyFilter: "2025-26", monthFilter: "4", startDate: "2026-09-01", endDate: "2026-09-30" });
    expect(p.get("start_date")).toBe("2026-09-01");
    expect(p.get("end_date")).toBe("2026-09-30");
  });

  it("keeps the FY and month range when there's no drill-down", () => {
    const p = buildInvoiceParams({ fyFilter: "2026-27", monthFilter: "9" });
    expect(p.get("start_date")).toBe("2026-09-01");
    expect(p.get("end_date")).toBe("2026-09-30");
  });

  it("ignores half a drill-down range, as the summary cards do", () => {
    const p = buildInvoiceParams({ fyFilter: "all", monthFilter: "all", startDate: "2026-09-01" });
    expect(p.has("start_date")).toBe(false);
    expect(p.has("end_date")).toBe(false);
  });
});

describe("mapDjangoInvoice — a sale's place of supply (B-05)", () => {
  const base = { id: 1, invoice_number: "7", invoice_date: "2026-04-01", total_amount: "100", line_items: [] } as unknown as
    Parameters<typeof mapDjangoInvoice>[0];

  it("reads the place the bill records", () => {
    expect(mapDjangoInvoice({ ...base, place_of_supply: "08" }).placeOfSupply).toBe("08");
  });

  it("is blank for a bill from before it was recorded", () => {
    expect(mapDjangoInvoice(base).placeOfSupply).toBe("");
  });
});

describe("buildInvoiceParams' data-quality drill-downs", () => {
  it("asks for the bills with an HSN that isn't 4, 6 or 8 digits (C-19)", () => {
    expect(buildInvoiceParams({ badHsn: true }).get("bad_hsn")).toBe("1");
    expect(buildInvoiceParams({}).has("bad_hsn")).toBe(false);
  });
});

describe("mapDjangoInvoice — the e-way bill (B-31)", () => {
  it("carries its number, so the bill page stops asking for one once it is saved", () => {
    const inv = mapDjangoInvoice({ id: 1, invoice_number: "7", invoice_date: "2026-04-01", total_amount: "61800", line_items: [],
      eway_bill_number: "331009876543" } as never);
    expect(inv.eway_bill_number).toBe("331009876543");
  });

  // An e-way bill saved "pending", with no number yet: a viewer's bill page opens it read-only from these (review R-3).
  it("carries the details saved without a number: transporter, its GSTIN, vehicle and distance", () => {
    const inv = mapDjangoInvoice({ id: 1, invoice_number: "7", invoice_date: "2026-04-01", total_amount: "61800", line_items: [],
      eway_bill_number: "", transporter_name: "RAJ ROADWAYS", transporter_gstin: "08AAACR1234A1Z5",
      vehicle_number: "RJ14AB1234", distance_km: 240 } as never);
    expect(inv).toMatchObject({ eway_bill_number: "", transporter_name: "RAJ ROADWAYS",
      transporter_gstin: "08AAACR1234A1Z5", vehicle_number: "RJ14AB1234", distance_km: 240 });
  });

  it("leaves them blank on a bill with none, as the server's defaults hold them", () => {
    const inv = mapDjangoInvoice({ id: 1, invoice_number: "7", invoice_date: "2026-04-01", total_amount: "100", line_items: [],
      eway_bill_number: "", transporter_name: "", transporter_gstin: "", vehicle_number: "", distance_km: null } as never);
    expect(inv).toMatchObject({ transporter_name: "", transporter_gstin: "", vehicle_number: "" });
    expect(inv.distance_km).toBeUndefined();
  });
});

describe("buildInvoiceParams' sort (B-14)", () => {
  it("asks the server for the list's order, which sorts every bill, not the 50 loaded", () => {
    expect(buildInvoiceParams({ ordering: "-total_amount" }).get("ordering")).toBe("-total_amount");
  });

  it("asks for none when there is none: newest first is the server's own order", () => {
    expect(buildInvoiceParams({}).has("ordering")).toBe(false);
  });
});

describe("mapDjangoInvoice — the party as on the bill (B-27)", () => {
  const base = { id: 9, invoice_number: "9", invoice_date: "2026-07-15", type_of_invoice: "outward", total_amount: "10300.00", line_items: [] };

  it("reads the bill's copy of its party", () => {
    const inv = mapDjangoInvoice({ ...base, party_name: "LOCAL BUYER", party_address: "Old Bazaar, Jaipur", party_gstin: "", party_state: "RAJASTHAN" } as never);
    expect(inv.party).toEqual({ name: "LOCAL BUYER", address: "Old Bazaar, Jaipur", gst_number: "", state_name: "RAJASTHAN" });
  });

  it("has none from a server without it", () => {
    expect(mapDjangoInvoice(base as never).party).toBeUndefined();
  });
});

describe("mapDjangoInvoice — each line's taxable as stored (B-28)", () => {
  const line = (amount: string, heads: { cgst?: string; sgst?: string; igst?: string } = {}, qty = "1", rate = amount) => ({
    product_name: "Gold Chain", hsn_code: "711319", gst_tax_rate: "0.03", quantity: qty, rate, unit: "gms", amount,
    cgst: heads.cgst ?? "0", sgst: heads.sgst ?? "0", igst: heads.igst ?? "0",
  });
  const bill = (line_items: unknown[], total_amount: string, total_tax = "0") =>
    mapDjangoInvoice({ id: 1, invoice_number: "7", invoice_date: "2026-07-15", customer_name: "A BUYER", line_items, total_amount, total_tax } as never);

  it("reads a line's taxable as its amount less its tax, not weight × rate again", () => {
    // A supplier's bill read with a 4-decimal weight keeps the bill's taxable (B-12): weight × rate is 62,298.03.
    const inv = bill([line("64163.810", { igst: "1868.850" }, "10.124", "6153.500")], "64163.810");
    expect(inv.subtotal).toBe(62294.96);
    expect(inv.subtotal + inv.totalTax).toBe(inv.total);
  });

  it("sums to the paisa, with no float noise for a CSV to carry", () => {
    const inv = bill([line("10500.27"), line("20999.54")], "31499.81");
    expect(String(inv.subtotal)).toBe("31499.81");
    const taxed = bill([line("64173.32", { cgst: "934.57", sgst: "934.56" }, "10.125", "6153.5"), line("103.10", { cgst: "1.55", sgst: "1.55" })], "64276.42");
    expect([taxed.subtotal, taxed.totalCGST, taxed.totalSGST, taxed.totalTax].map(String)).toEqual(["62404.19", "936.12", "936.11", "1872.23"]);
  });

  it("leaves no float noise in a sum: 10.10 + 20.20 is 30.299999999999997 as JavaScript adds it", () => {
    const inv = bill([line("10.50", { cgst: "0.10", sgst: "0.30" }), line("20.70", { cgst: "0.20", sgst: "0.30" })], "31.20");
    expect([inv.subtotal, inv.totalCGST, inv.totalSGST, inv.totalTax].map(String)).toEqual(["30.3", "0.3", "0.6", "0.9"]);
  });

  it("splits a tax known only in total into paise halves that add up", () => {
    const inv = bill([], "1016.49", "16.49");
    expect([inv.totalCGST, inv.totalSGST, inv.subtotal]).toEqual([8.25, 8.24, 1000]);
  });
});

describe("a bill's round-off, as the server stores it (B-42)", () => {
  // 10.125 g at Rs 6,153.50 and 3%: Rs 64,173.32 of lines, billed Rs 64,173.
  const sale: any = {
    id: 9, invoice_number: "RO-1", invoice_date: "2026-07-15", customer: 5, business: 1, type_of_invoice: "outward",
    total_amount: "64173.000",
    round_off: "-0.320",
    line_items: [{ id: 1, product_name: "Gold Chain", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.125",
                   rate: "6153.500", amount: "64173.320", cgst: "934.570", sgst: "934.560", igst: "0.000", unit: "gms" }],
  };

  it("carries it, so the bill adds up to its total", () => {
    const inv = mapDjangoInvoice(sale);
    expect([inv.subtotal, inv.totalTax, inv.roundedOff, inv.total]).toEqual([62304.19, 1869.13, -0.32, 64173]);
    expect(round2(inv.subtotal + inv.totalTax + (inv.roundedOff || 0))).toBe(inv.total);
  });

  it("works a bill kept without its lines out of the total less the round-off", () => {
    const inv = mapDjangoInvoice({ ...sale, line_items: undefined, total_tax: "1869.130" });
    expect(inv.subtotal).toBe(62304.19);
  });

  it("has none on a bill from before round-off", () => {
    expect(mapDjangoInvoice({ ...sale, round_off: undefined, total_amount: "64173.320" }).roundedOff).toBe(0);
  });
});

describe("mapDjangoInvoice — what is filed against a bill (C1, I1)", () => {
  const base = { id: 304, invoice_number: "304", invoice_date: "2026-11-12", customer: 8, business: 1, type_of_invoice: "outward",
    total_amount: "91845.00" } as Parameters<typeof mapDjangoInvoice>[0];

  it("carries the bill's credit notes and challans, which lock it", () => {
    const documents = { credit_notes: [{ id: 1, note_number: "CN/2026-27/1" }], challans: [{ id: 14, challan_number: "DC/2026-27/14" }] };
    expect(mapDjangoInvoice({ ...base, documents }).documents).toEqual(documents);
  });

  it("has none on a list row, which doesn't send them", () => {
    expect(mapDjangoInvoice(base).documents).toBeUndefined();
  });
});
