/**
 * Filling in a captured bill on a phone (C-26). The firm picker and the capture card shared one implicit grid column,
 * as wide as the card's one-line note, so the form ran up to 150 px off a 390 px screen. jsdom lays nothing out, so
 * this checks the classes that keep each grid to the screen: one column below sm (Tailwind's grid-cols-1 is
 * minmax(0, 1fr), which a long line can't widen), two from sm, and every item allowed narrower than its content.
 * The browser check is notes/pr3/g2/measure.js.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: vi.fn(), createInwardBill: vi.fn(),
  getCapture: vi.fn(async () => ({
    id: 12, business: 1, image_url: "/media/captures/12.jpg",
    supplier_hint: "MEHTA BULLION AND JEWELLERY SUPPLIERS PRIVATE LIMITED",
    note: "September bill from the Jaipur trip, two pages, the second one is the GST summary",
  })),
  // A failed read opens the form for typing in, as on a busy day.
  extractInwardCapture: vi.fn(async () => { throw new Error("busy"); }),
}));

const fitsAPhone = (grid: Element | null) =>
  expect(grid).toHaveClass("grid", "grid-cols-1", "sm:grid-cols-2", "[&>*]:min-w-0");

describe("a captured bill on a phone (C-26)", () => {
  it("keeps the firm picker, the capture card and the bill's fields to the screen", async () => {
    render(<MemoryRouter initialEntries={["/billing/inward-bills/add?capture=12"]}><InwardBillAdd /></MemoryRouter>);
    expect(await screen.findByText("Converting capture #12")).toBeInTheDocument();
    fitsAPhone(screen.getByText("Buying firm").closest(".grid"));
    fitsAPhone((await screen.findByText("Supplier name")).closest(".grid"));
  });
});
