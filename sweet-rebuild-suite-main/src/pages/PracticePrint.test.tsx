/**
 * A practice bill's print (brief A §4): the Tally print in its practice kind, from this device's store, with Print and
 * Download PDF only (no WhatsApp or Share: it goes to no customer), saved as "PRACTICE-3.pdf".
 */
import type { ReactElement } from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PracticePrint from "./PracticePrint";
import { renderAt } from "@/test/renderRoutes";
import { savePracticeBill, type PracticeBill } from "@/utils/practiceStore";

// Rendering a real PDF is slow: each document becomes a blob that remembers the kind it was made in.
const { kindOf, phone, api } = vi.hoisted(() => ({
  kindOf: new WeakMap<Blob, unknown>(),
  phone: { on: false },
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  pdf: (doc: ReactElement<{ kind?: string }>) => ({
    toBlob: () => {
      const blob = new Blob(["%PDF"], { type: "application/pdf" });
      kindOf.set(blob, doc.props.kind);
      return Promise.resolve(blob);
    },
  }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/utils/api", () => ({ default: api }));

const urls = new Map<string, unknown>();
let saved: string[] = [];
beforeEach(() => {
  urls.clear();
  saved = [];
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:${urls.size + 1}`;
    urls.set(url, kindOf.get(blob));
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  phone.on = false;
});

const keep = (number: number) => savePracticeBill({
  number,
  form: { businessId: "1", customerId: "-5", invoiceNumber: `PRACTICE-${number}`, date: "2026-11-20", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
  items: [],
  invoice: {
    id: `practice-${number}`, invoiceNumber: `PRACTICE-${number}`, invoice_date: "2026-11-20", type: "OUTWARD", businessId: "1",
    customerId: "-5", items: [], subtotal: 33300, totalCGST: 499.5, totalSGST: 499.5, totalIGST: 0, totalTax: 999, total: 34299,
  } as unknown as PracticeBill["invoice"],
  business: { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" } as PracticeBill["business"],
  customer: { id: "-5", name: "Walk-in (practice)" },
});
const renderPrint = (number: number) => renderAt("/billing/practice/:number/print", <PracticePrint />, `/billing/practice/${number}/print`);

describe("a practice bill's print", () => {
  it("is made in the practice kind, with Print and PDF only", async () => {
    keep(3);
    renderPrint(3);
    await waitFor(() => expect(screen.getByRole("button", { name: /PDF/ })).toBeEnabled());
    expect([...urls.values()]).toContain("practice");
    expect(screen.getByRole("button", { name: /Print/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /WhatsApp/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Share/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Back/ })).toHaveAttribute("href", "/billing/practice");
  });

  it("downloads as PRACTICE-3.pdf", async () => {
    keep(3);
    renderPrint(3);
    await waitFor(() => expect(screen.getByRole("button", { name: /PDF/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    expect(saved).toEqual(["PRACTICE-3.pdf"]);
  });

  it("has no WhatsApp or Share on a phone either, and asks the server for nothing", async () => {
    phone.on = true;
    keep(3);
    renderPrint(3);
    await waitFor(() => expect(screen.getByRole("button", { name: /PDF/ })).toBeEnabled());
    expect(screen.queryByRole("button", { name: /WhatsApp|Share/ })).toBeNull();
    expect(screen.getAllByText(/PRACTICE BILL: NOT A TAX INVOICE/i).length).toBeGreaterThan(0);
    expect(Object.values(api).map((call) => call.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
  });

  it("says so when the bill isn't on this device", async () => {
    renderPrint(9);
    expect(await screen.findByText(/This practice bill isn't on this device/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to practice" })).toHaveAttribute("href", "/billing/practice");
  });
});
