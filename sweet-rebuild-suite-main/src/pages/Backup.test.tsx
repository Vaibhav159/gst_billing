/**
 * The Backup page's counts (M6).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { get, saveFull } = vi.hoisted(() => ({ get: vi.fn(), saveFull: vi.fn() }));

vi.mock("@/utils/fullBackup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/fullBackup")>()),
  saveFullBackup: saveFull,
}));

// No useProducts: the page has no business downloading every product to count them.
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "14", name: "KIRAN GOLD HOUSE (SANDBOX)" }], totalCount: 1 }),
  useCustomers: () => ({ items: [], totalCount: 0 }),
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: vi.fn(async () => []),
}));
vi.mock("@/utils/api", () => ({ default: { get: (url: string) => get(url), post: vi.fn(async () => ({ data: {} })) } }));
// An admin; isAdmin false is an editor, who imports too; canImport false as well is a viewer.
const { perm } = vi.hoisted(() => ({ perm: { isAdmin: true, canImport: true } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));

import Backup from "./Backup";

const COUNTS: Record<string, number> = { "businesses/": 3, "customers/": 35, "products/": 10, "invoices/": 435 };

function answer(url: string) {
  const u = new URL(url, "http://x/api/");
  const path = u.pathname.replace(/^\/api\//, "");
  const count = path === "invoices/" && u.searchParams.get("type_of_invoice") === "inward" ? 110
    : path === "invoices/" && u.searchParams.has("start_date") ? 149
    : COUNTS[path] ?? 0;
  return { data: { count, next: null, results: [] } };
}

const renderPage = () => render(<MemoryRouter><Backup /></MemoryRouter>);
const tile = (label: string) => screen.getByText(label, { selector: "p" }).closest(".stat-card") as HTMLElement;

beforeEach(() => {
  get.mockReset();
  localStorage.clear();
});

describe("Backup page counts (M6)", () => {
  it("counts every kind of record with one-row requests", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    renderPage();
    await waitFor(() => expect(within(tile("Products")).getByText("10")).toBeInTheDocument());
    expect(within(tile("Businesses")).getByText("3")).toBeInTheDocument();
    expect(within(tile("Customers")).getByText("35")).toBeInTheDocument();
    expect(within(tile("Invoices")).getByText("435")).toBeInTheDocument();
    expect(within(tile("Total")).getByText("483")).toBeInTheDocument();
    for (const path of ["businesses/", "customers/", "products/"]) {
      const asked = get.mock.calls.map(([u]) => new URL(u as string, "http://x/api/"))
        .filter((u) => u.pathname === `/api/${path}`);
      expect(asked.length, `${path} asked once`).toBe(1);
      expect(asked[0].searchParams.get("page_size")).toBe("1");
    }
  });

  it("shows … rather than 0 until the counts arrive", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    get.mockImplementation(async (url: string) => { await gate; return answer(url); });
    renderPage();
    for (const label of ["Businesses", "Customers", "Products", "Invoices", "Total"]) {
      expect(within(tile(label)).getByText("…")).toBeInTheDocument();
    }
    expect(screen.getByText(/For the Excel report/)).toHaveTextContent("… invoices");
    release();
    await waitFor(() => expect(within(tile("Total")).getByText("483")).toBeInTheDocument());
    expect(screen.getByText(/For the Excel report/)).toHaveTextContent("149 invoices");
  });
});

describe("One full backup at a time (M3)", () => {
  it("whichever button starts it, the other waits", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    let finish: () => void = () => {};
    saveFull.mockReset();
    saveFull.mockImplementation(() => new Promise((resolve) => {
      finish = () => resolve({ backup: { totalRecords: 483, warnings: [], counts: { businesses: 3, customers: 35, products: 10, invoices: 435, inwardBills: 110 } }, bytes: 2048 });
    }));
    renderPage();
    await waitFor(() => expect(within(tile("Total")).getByText("483")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /JSON Backup/ }));
    fireEvent.click(screen.getByRole("button", { name: /^JSON Full backup format/ }));
    const panelBackup = screen.getByRole("button", { name: /Download Full Backup/ });
    expect(panelBackup).toBeDisabled();
    fireEvent.click(panelBackup);
    fireEvent.click(screen.getByRole("button", { name: /JSON Backup/ }));
    expect(saveFull).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(screen.getByRole("button", { name: /Download Full Backup/ })).toBeEnabled());
  });
});


describe("Backup's imports (D-16, review of G7)", () => {
  it("offer a firm import to an admin only", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    perm.isAdmin = false;
    try {
      renderPage();
      expect(await screen.findByText("customers")).toBeInTheDocument();
      expect(screen.queryByText("businesses")).toBeNull();
    } finally {
      perm.isAdmin = true;
    }
  });
});

describe("Backup's restore question (the scoped re-check's RR-7)", () => {
  it("names each firm it will add, with its GSTIN and its bills", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      renderPage();
      const backup = {
        businesses: [{ id: 1, name: "KIRAN GOLD HOUSE (SANDBOX)", gst_number: "" }, { id: 2, name: "MUMBAI GEMS", gst_number: "27AAACM1234A1Z5" }],
        customers: [], products: [],
        invoices: [{ id: 1, invoice_number: "M-1", business: 2 }, { id: 2, invoice_number: "K-1", business: 1 }],
      };
      const file = Object.assign(new File([JSON.stringify(backup)], "b.json", { type: "application/json" }),
        { text: async () => JSON.stringify(backup) });
      fireEvent.change(document.getElementById("backup-input")!, { target: { files: [file] } });
      fireEvent.click(screen.getByRole("button", { name: /Restore Backup/ }));
      await waitFor(() => expect(asked).toHaveBeenCalled());
      expect(asked.mock.calls[0][0]).toContain("Firms to add: MUMBAI GEMS (27AAACM1234A1Z5), 1 bill. If one of them");
    } finally {
      asked.mockRestore();
    }
  });
});

// A viewer's imports and restore were each refused by the server, row by row (D-14): the panel is for those who import.
describe("Backup's imports and restore by role (D-14)", () => {
  it("aren't offered to a viewer; the exports and the full backup stay", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    Object.assign(perm, { isAdmin: false, canImport: false });
    try {
      renderPage();
      expect(await screen.findByRole("heading", { name: "Export Data" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /JSON Backup/ })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Import Data" })).toBeNull();
      expect(screen.queryByText("customers")).toBeNull();
      expect(screen.queryByRole("button", { name: /Restore Backup/ })).toBeNull();
      expect(document.getElementById("backup-input")).toBeNull();
    } finally {
      Object.assign(perm, { isAdmin: true, canImport: true });
    }
  });

  it("are offered to an editor, a firm's import apart", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    perm.isAdmin = false;
    try {
      renderPage();
      expect(await screen.findByRole("heading", { name: "Import Data" })).toBeInTheDocument();
      expect(screen.getByText("products")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Restore Backup/ })).toBeInTheDocument();
    } finally {
      perm.isAdmin = true;
    }
  });
});

// With their 11 px text (D-07) the dates fit from 1280 px, but at 1024 the 16 px padding cut "11/07/2026" to
// "11/07/202" (review of D-08, M5). jsdom has no layout, so this checks the boxes' padding.
describe("Backup's date range (D-08)", () => {
  it("pads both date boxes 8 px", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    renderPage();
    const dates = [...document.querySelectorAll<HTMLInputElement>('input[type="date"]')];
    expect(dates).toHaveLength(2);
    for (const box of dates) expect(box).toHaveClass("px-2", "text-[11px]");
  });

  // Padded 8 px, each date still needed 122 px and got 100 at 1024: "09/30/202…" (audit rerun, D-08). From 1024 to
  // 1279 px the Date Range column takes 1.4 shares of the filter row, the three pickers one each: 130 px a date.
  // From 1280 px the four columns are equal again, as before.
  it("gives the date range a wider column from 1024 px, and equal columns again from 1280", async () => {
    get.mockImplementation(async (url: string) => answer(url));
    renderPage();
    const grid = document.querySelector('input[type="date"]')!.closest(".grid")!;
    expect(grid).toHaveClass("grid-cols-2", "lg:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.4fr)]", "xl:grid-cols-4");
    expect(grid).not.toHaveClass("lg:grid-cols-4");
    expect(within(grid as HTMLElement).getByText("Date Range (optional)").closest(".grid > *")).toBe(grid.lastElementChild);
  });
});
