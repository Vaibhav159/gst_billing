/**
 * The bottom save bars of Settings, Profile and Import Review on a phone (PR 3's last part, the sticky bars). Written
 * `sticky bottom-0`, they never stuck until the window became the page's scroller; then they stuck at the screen's
 * bottom edge, behind the 66 px tab bar, and still showed only at the end of the page. On a phone they stick just
 * above the tab bar (`above-tab-bar`); on a laptop, at the bottom as before. jsdom lays nothing out, so this checks
 * the classes; notes/pr3/sticky/measure.js measures the bars in a browser.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { device, store } = vi.hoisted(() => ({
  device: { phone: false },
  store: {
    businesses: { items: [{ id: "1", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }] },
    customers: { items: [{ id: "5", name: "ANIL GUPTA" }], refetch: () => {} },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => device.phone }));
vi.mock("@/hooks/usePreferences", () => ({
  fetchPreferences: () => Promise.resolve({}), patchPreferences: vi.fn(), SETTINGS_STORAGE_KEY: "gst_app_settings",
}));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => store.businesses,
  useCustomers: () => store.customers,
  fetchAllInvoices: vi.fn(async () => []),
}));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: "expert", setMobileMode: () => {} }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "7", username: "asha", role: "editor" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock("@/utils/api", () => ({
  default: { get: vi.fn(() => Promise.resolve({ data: {} })), patch: vi.fn(), post: vi.fn() },
}));
import ImportReview from "./ImportReview";
import Profile from "./Profile";
import Settings from "./Settings";

afterEach(() => { device.phone = false; });

const bill = {
  firmName: "AARAV JEWELLERS", firmGSTIN: "08AARAV1234A1ZM", invoiceNumber: "1", invoice_date: "2025-04-01",
  customerName: "ANIL GUPTA", customerGST: "", type: "OUTWARD" as const,
  items: [{ productName: "Gold", hsn: "711319", gstRate: 3, qty: 1, rate: 10000, unit: "", amount: 10300, cgst: 150, sgst: 150, igst: 0 }],
  subtotal: 10000, totalCGST: 150, totalSGST: 150, totalIGST: 0, total: 10300, totalFromSheet: true,
};
const pages = [
  ["Settings", () => render(<MemoryRouter><Settings /></MemoryRouter>), /Saved|Save Settings/],
  ["Profile", () => render(<MemoryRouter><Profile /></MemoryRouter>), /Saved|Save Profile/],
  ["Import Review", () => render(
    <MemoryRouter initialEntries={[{ pathname: "/billing/import/review", state: { parsedInvoices: [bill] } }]}><ImportReview /></MemoryRouter>,
  ), /Import \d+ Invoices|Checking/],
] as const;

describe("the bottom save bars", () => {
  for (const [name, open, save] of pages) {
    it(`sticks above the tab bar on a phone: ${name}`, async () => {
      device.phone = true;
      open();
      const bar = (await screen.findByRole("button", { name: save })).closest('[class*="sticky"]') as HTMLElement;
      expect(bar).toHaveClass("sticky", "above-tab-bar");
      expect(bar).not.toHaveClass("bottom-0");
    });

    it(`sticks to the bottom on a laptop: ${name}`, async () => {
      open();
      const bar = (await screen.findByRole("button", { name: save })).closest('[class*="sticky"]') as HTMLElement;
      expect(bar).toHaveClass("sticky", "bottom-0");
      expect(bar).not.toHaveClass("above-tab-bar");
    });
  }

  // In one line, Import Review's bar ran 10-50 px past a 320-360 px screen (Cancel, the count, the import button);
  // once the page clipped instead of sliding sideways, the import button's end was cut off.
  it("puts Import Review's count on its own line on a phone, the two buttons under it", async () => {
    device.phone = true;
    pages[2][1]();
    const create = await screen.findByRole("button", { name: /Import \d+ Invoices|Checking/ });
    const bar = create.closest('[class*="sticky"]') as HTMLElement;
    expect(bar).toHaveClass("flex-wrap");
    const count = screen.getByText(/invoices selected/).closest("div") as HTMLElement;
    expect(count.parentElement).toBe(bar);
    expect(count).toHaveClass("basis-full", "order-first");
    expect(create).toHaveClass("flex-1", "justify-center");
  });
});
