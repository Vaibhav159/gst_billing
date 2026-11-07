/**
 * The Backup page's Excel names every buyer, past the first 1,000 too (review of G6): a buyer past them lost the PAN a
 * CA looks for on large cash sales.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { excel } = vi.hoisted(() => ({ excel: { customers: [] as unknown[], titles: [] as Array<{ firm?: string | null; period?: string }> } }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "14", name: "KIRAN GOLD HOUSE" }], totalCount: 1 }),
  // The first 1,000 loaded, and more on the server.
  useCustomers: () => ({ items: [{ id: "1", name: "FIRST BUYER" }], totalCount: 1011, hasMore: true }),
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: vi.fn(async (url: string) => (url.startsWith("customers/")
    ? [{ id: "1", name: "FIRST BUYER" }, { id: "1001", name: "LATE BUYER", pan_number: "ABCDE1234F" }]
    : [])),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(async () => ({ data: { count: 0, next: null, results: [] } })), post: vi.fn(async () => ({ data: {} })) } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (data: { customers: unknown[]; firm?: string | null; period?: string }) => {
    excel.customers = data.customers;
    excel.titles.push({ firm: data.firm, period: data.period });
  },
}));

import Backup from "./Backup";

describe("the Backup page's Excel", () => {
  it("names every buyer, past the first 1,000 too", async () => {
    render(<MemoryRouter><Backup /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /Excel Report/ }));
    await waitFor(() => expect(excel.customers).toEqual(expect.arrayContaining([expect.objectContaining({ id: "1001", pan_number: "ABCDE1234F" })])));
  });
});

// C-39: the Excel's Summary is titled with the firm and the period picked; it said "ALL FIRMS" and no period.
describe("the Backup page's Excel title", () => {
  it("names the firm picked and the year", async () => {
    excel.titles = [];
    render(<MemoryRouter><Backup /></MemoryRouter>);
    const firmPicker = screen.getAllByRole("combobox").find((select) => within(select).queryByText("KIRAN GOLD HOUSE"));
    fireEvent.change(firmPicker as HTMLElement, { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: /Excel Report/ }));
    await waitFor(() => expect(excel.titles).toHaveLength(1));
    expect(excel.titles[0]).toEqual({ firm: "KIRAN GOLD HOUSE", period: expect.stringMatching(/^FY 20\d\d-\d\d$/) });
  });
});
