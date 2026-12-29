/**
 * The Backup page's CA Excel takes the period's credit notes, for the same firm and dates as its bills (C-30); a
 * purchases-only file takes none.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentFY } from "@/utils/mockData";

const { excel, get, toast } = vi.hoisted(() => ({
  excel: { notes: [] as unknown[][] },
  toast: vi.fn(),
  get: vi.fn(async (url: string) => ({
    data: url.startsWith("credit-notes/")
      ? { count: 1, next: null, results: [{ id: 31, note_number: "CN/2026-27/1" }] }
      : { count: 0, next: null, results: [] },
  })),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "14", name: "KIRAN GOLD HOUSE" }], totalCount: 1 }),
  useCustomers: () => ({ items: [{ id: "1", name: "FIRST BUYER" }], totalCount: 1, hasMore: false }),
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: vi.fn(async () => [{ id: "1", invoiceNumber: "1", invoice_date: "2026-07-10", type: "OUTWARD" }]),
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(async () => ({ data: {} })) } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (data: { creditNotes?: unknown[] }) => { excel.notes.push(data.creditNotes ?? []); },
}));

import Backup from "./Backup";

afterEach(() => { excel.notes = []; get.mockClear(); toast.mockClear(); });

const fy = Number(currentFY.split("-")[0]);
const noteAsks = () => get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("credit-notes/"))
  .map((url) => Object.fromEntries(new URL(url, "http://testserver/api/").searchParams));
const pick = (option: string, value: string) => {
  const select = screen.getAllByRole("combobox").find((s) => within(s).queryByText(option));
  fireEvent.change(select as HTMLElement, { target: { value } });
};

describe("the Backup page's Excel and the period's credit notes (C-30)", () => {
  it("takes the firm's notes for the year picked, and says so", async () => {
    render(<MemoryRouter><Backup /></MemoryRouter>);
    pick("KIRAN GOLD HOUSE", "14");
    fireEvent.click(screen.getByRole("button", { name: /Excel Report/ }));
    await waitFor(() => expect(excel.notes).toHaveLength(1));
    expect(excel.notes[0]).toEqual([{ id: 31, note_number: "CN/2026-27/1" }]);
    expect(noteAsks()).toEqual([{ business: "14", date_from: `${fy}-04-01`, date_to: `${fy + 1}-03-31`, page_size: "200", page: "1" }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Excel Downloaded", description: expect.stringContaining("1 invoices, 1 credit note exported") }));
  });

  it("takes none in a purchases-only file", async () => {
    render(<MemoryRouter><Backup /></MemoryRouter>);
    pick("Inward (Purchases)", "INWARD");
    fireEvent.click(screen.getByRole("button", { name: /Excel Report/ }));
    await waitFor(() => expect(excel.notes).toHaveLength(1));
    expect(excel.notes[0]).toEqual([]);
    expect(noteAsks()).toEqual([]);
  });
});
