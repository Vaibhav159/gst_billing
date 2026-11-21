/**
 * The Invoices page's document tabs offer each role only what the server lets it do (PR 3's D-14, for this branch's
 * tabs). Challans are RoleBasedPermission (a viewer reads them); drafts are DraftPermission, editors and admins only, so
 * a viewer gets no Drafts tab at all, and no draft's Open or Delete. Practice writes nothing to the server and is for
 * learning to make bills: it stays for every role, a viewer included (ruling of 21 Nov).
 */
import { screen, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";

const { who, phone, gets } = vi.hoisted(() => ({ who: { role: "viewer" }, phone: { on: false }, gets: [] as string[] }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const CHALLAN = {
  id: 14, business: 1, business_name: "KIRAN JEWELLERS", customer: 7, party_name: "Mehta Jewels", party_address: "", party_gstin: "",
  party_state: "", place_of_supply: "", challan_number: "DC/2026-27/14", challan_date: "2026-11-18", note: "", lines: [], pieces: 2,
  with_buyer: 2, value: "148000.00", value_with_buyer: "148000.00", status: "open", due_date: "2027-05-18", created_by_name: "",
  created_at: "", updated_at: "",
};
const DRAFT = {
  id: 5, business: 1, business_name: "KIRAN JEWELLERS", customer: 11, label: "Anita Sharma", invoice_number: "214",
  invoice_date: "2026-11-16", item_count: 1, total: "77135.00", version: 1, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z",
};
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      gets.push(url);
      const page = (results: unknown[]) => ({ data: { count: results.length, next: null, previous: null, results } });
      if (url.startsWith("delivery-challans/")) return Promise.resolve(page([CHALLAN]));
      if (url.startsWith("credit-notes/")) return Promise.resolve(page([]));
      if (url.startsWith("bill-drafts/")) return Promise.resolve({ data: [DRAFT] });
      return Promise.resolve({ data: {} });
    },
    delete: vi.fn(),
  },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: vi.fn(), isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn(), totalCount: 0,
    error: null, refetch: vi.fn(),
  }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN JEWELLERS" }] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null, refetch: vi.fn() }),
  fetchAllInvoices: vi.fn(),
}));

import InvoiceList from "./InvoiceList";

afterEach(() => { who.role = "viewer"; phone.on = false; gets.length = 0; localStorage.clear(); });

function open(role: string, at: string, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  localStorage.setItem("gst_access_token", "token");
  return renderRoutes([{
    element: <Outlet context={{ selectedFY: "2026-27" }} />,
    children: [{ path: "/billing/invoice/list", element: <InvoiceList /> }],
  }], [at]);
}
const tabNames = () => screen.getAllByRole("tab").map((t) => (t.textContent || "").replace(/\d+ over a week/, "").trim());
const newChallans = () => document.querySelectorAll('a[href="/billing/challan/new"]').length;

describe("the Invoices page's tabs for a viewer (D-14)", () => {
  for (const onPhone of [false, true]) {
    const where = onPhone ? "a phone" : "a desktop";
    it(`has no Drafts tab on ${where}, and an address asking for it opens Bills, asking the server for no draft`, async () => {
      open("viewer", "/billing/invoice/list?tab=drafts", onPhone);
      expect(tabNames()).toEqual(["Bills", "Challans", "Credit notes"]);
      expect(screen.getByRole("tab", { name: "Bills" })).toHaveAttribute("aria-selected", "true");
      expect(screen.queryByRole("link", { name: /^Open draft/ })).toBeNull();
      expect(gets.filter((u) => u.startsWith("bill-drafts/"))).toEqual([]);
    });

    it(`offers no New challan on the Challans tab on ${where}; the challans are listed`, async () => {
      open("viewer", "/billing/invoice/list?tab=challans", onPhone);
      expect((await screen.findAllByText("DC/2026-27/14")).length).toBeGreaterThan(0);
      expect(newChallans()).toBe(0);
    });
  }

  it("tells a viewer of no credit notes without the way to make one (review of the move, RV-2)", async () => {
    open("viewer", "/billing/invoice/list?tab=credit-notes");
    expect(await screen.findByText("No credit notes.")).toBeInTheDocument();
    expect(screen.queryByText(/Make one from a sale's page/)).toBeNull();
  });

  it("keeps Practice beside the list on a desktop, with no New Invoice", () => {
    open("viewer", "/billing/invoice/list");
    expect(screen.getByRole("link", { name: /Practice/ })).toHaveAttribute("href", "/billing/practice");
    expect(document.querySelectorAll('a[href="/billing/invoice/add"]').length).toBe(0);
  });
});

describe.each(["editor", "admin"])("the Invoices page's tabs for an %s (D-14)", (role) => {
  for (const onPhone of [false, true]) {
    const where = onPhone ? "a phone" : "a desktop";
    it(`offers New challan on the Challans tab on ${where}`, async () => {
      open(role, "/billing/invoice/list?tab=challans", onPhone);
      expect((await screen.findAllByText("DC/2026-27/14")).length).toBeGreaterThan(0);
      expect(newChallans()).toBe(1);
    });

    it(`tells of no credit notes on ${where} with the way to make one`, async () => {
      open(role, "/billing/invoice/list?tab=credit-notes", onPhone);
      expect(await screen.findByText("No credit notes. Make one from a sale's page when goods come back.")).toBeInTheDocument();
    });

    it(`has the Drafts tab on ${where}, each draft with Open and Delete`, async () => {
      open(role, "/billing/invoice/list?tab=drafts", onPhone);
      expect(tabNames()).toEqual(["Bills", "Challans", "Credit notes", "Drafts"]);
      const card = (await screen.findByText("Anita Sharma")).closest(".elevated-card") as HTMLElement;
      expect(within(card).getByRole("link", { name: "Open draft: Anita Sharma" })).toHaveAttribute("href", "/billing/invoice/add?draft=5");
      expect(within(card).getByRole("button", { name: "Delete draft: Anita Sharma" })).toBeInTheDocument();
    });
  }
});
