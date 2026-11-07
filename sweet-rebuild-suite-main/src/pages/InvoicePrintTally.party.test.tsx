/**
 * The print page prints the buyer as the bill was made out to them (B-27). Reprinting an old bill printed the buyer's
 * record as it is today: a buyer since moved to Surat got Gujarat on a Rajasthan bill. Sending still goes to them as
 * they are now.
 */
import type { ReactElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoicePrintTally from "./InvoicePrintTally";

const { docs, data, phone } = vi.hoisted(() => ({
  docs: [] as { customer?: Record<string, unknown> }[],
  phone: { on: false },
  data: {
    invoice: {
      item: {
        id: "9", invoiceNumber: "31", invoice_date: "2026-10-12", type: "OUTWARD", businessId: "1", customerId: "5",
        total: 10300, items: [],
        party: { name: "LOCAL BUYER", address: "Old Bazaar, Jaipur", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN" },
      },
      isLoading: false,
    },
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }], isLoading: false },
    customers: {
      items: [{ id: "5", name: "LOCAL BUYER", address: "New Road, Surat", gst_number: "24BBBBB0000B1Z5", state_name: "GUJARAT",
        mobile_number: "9829012345" }],
      isLoading: false,
    },
  },
}));

vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  pdf: (doc: ReactElement<{ customer?: Record<string, unknown> }>) => {
    docs.push(doc.props);
    return { toBlob: () => Promise.resolve(new Blob(["%PDF"], { type: "application/pdf" })) };
  },
}));
vi.mock("qrcode", () => ({ default: { toDataURL: () => new Promise<string>(() => {}) } }));
// The page offers New bill to those who may make bills (B-22).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => data.invoice,
  useBusinesses: () => data.businesses,
  // By the bill's own customer, not from a list of the first 1,000 (B-08).
  useCustomer: (id?: string) => ({ item: data.customers.items.find((c) => c.id === id) ?? null, isLoading: false }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

beforeEach(() => {
  docs.length = 0;
  URL.createObjectURL = vi.fn(() => "blob:1");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { phone.on = false; vi.restoreAllMocks(); });

function renderPrint() {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/9/print"]}>
      <Routes><Route path="/billing/invoice/:id/print" element={<InvoicePrintTally />} /></Routes>
    </MemoryRouter>,
  );
}

describe("InvoicePrintTally's buyer (B-27)", () => {
  it("finds the buyer by the bill's own customer, past the customers a list holds (B-08)", async () => {
    renderPrint();
    await waitFor(() => expect(docs.length).toBeGreaterThan(0));
    expect(docs[0].customer).toMatchObject({ name: "LOCAL BUYER", mobile_number: "9829012345" });
  });

  it("prints the buyer as on the bill, with the record's mobile to send to", async () => {
    renderPrint();
    await waitFor(() => expect(docs.length).toBeGreaterThan(0));
    expect(docs[0].customer).toMatchObject({
      address: "Old Bazaar, Jaipur", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN", mobile_number: "9829012345" });
    // Made once: a new buyer object each render made it again and again.
    await new Promise((r) => setTimeout(r, 300));
    expect(docs).toHaveLength(1);
  });

  it("shows the same on a phone's preview", async () => {
    phone.on = true;
    renderPrint();
    expect(await screen.findByText(/Old Bazaar, Jaipur/)).toBeInTheDocument();
    expect(screen.queryByText(/New Road, Surat/)).toBeNull();
  });
});

// Once a box's own classes applied (D-07), the phone's copy picker shrank to 32 px with 11 px text, under a comfortable
// tap (review of D-07, M1). jsdom has no layout, so this checks its classes.
describe("the copy picker on a phone (D-07)", () => {
  it("keeps a 40 px box with 13 px text", async () => {
    phone.on = true;
    renderPrint();
    const picker = await screen.findByLabelText("Print copy");
    expect(picker).toHaveClass("h-10", "text-[13px]");
    expect(picker).not.toHaveClass("h-8");
    expect(picker).not.toHaveClass("text-[11px]");
  });
});
