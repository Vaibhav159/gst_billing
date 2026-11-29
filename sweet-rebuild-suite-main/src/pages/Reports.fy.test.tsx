/**
 * Reports covers the year picked at the top (C-07): the heading changed while the dates, the figures and the Excel
 * stayed on the year the page opened with.
 */
import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import Reports from "./Reports";

const { seen } = vi.hoisted(() => ({ seen: [] as { startDate?: string; endDate?: string }[] }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: (filters: { startDate?: string; endDate?: string }) => {
    seen.push(filters);
    return { data: { totals: {}, monthly: [], tax_distribution: {}, top_customers: [], top_products: [] }, isLoading: false };
  },
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: () => Promise.resolve([]),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

// The app's layout, whose year picker hands the page its FY.
function Layout() {
  const [fy, setFy] = useState("2026-27");
  return <><button onClick={() => setFy("2025-26")}>FY 2025-26</button><Outlet context={{ selectedFY: fy }} /></>;
}

describe("Reports and the year at the top (C-07)", () => {
  it("covers the year picked", async () => {
    render(
      <MemoryRouter initialEntries={["/billing/reports"]}>
        <Routes><Route element={<Layout />}><Route path="/billing/reports" element={<Reports />} /></Route></Routes>
      </MemoryRouter>,
    );
    expect(seen.at(-1)).toMatchObject({ startDate: "2026-04-01", endDate: "2027-03-31" });
    fireEvent.click(screen.getByRole("button", { name: "FY 2025-26" }));
    await waitFor(() => expect(seen.at(-1)).toMatchObject({ startDate: "2025-04-01", endDate: "2026-03-31" }));
  });
});
