/**
 * The AI import card's create bar on a phone (stage A's twin; review of PR 3's stages, "Elsewhere"). Once the window
 * became the page's scroller it really stuck, 4 rem (64 px) up: 2 px into the 66 px tab bar, which covered the bar's
 * bottom edge. It sticks just above the tab bar now, at the value of `.above-tab-bar`, which the other phone save bars
 * use; written as a `max-md:` value because that class can't take a variant, and the bar sticks below md alone. jsdom
 * lays nothing out, so this checks the class against the rule.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AIInvoiceImport from "./AIInvoiceImport";

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] }),
  useCustomers: () => ({ items: [], refetch: () => {}, error: null }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { post: () => Promise.resolve({ data: {
  data: {
    buyer_gst_number: "08AAGPL3375F1ZO", buyer_name: "KIRAN GOLD HOUSE", seller_gst_number: "08BBBBB0000B1ZT",
    seller_name: "JAIPUR BULLION", invoice_number: "J-28", invoice_date: "2026-09-14", invoice_date_as_read: "",
    customer_name: "JAIPUR BULLION", customer_address: "Johari Bazaar, Jaipur", customer_gst_number: "08BBBBB0000B1ZT",
    customer_pan_number: "", customer_mobile_number: "", customer_state_name: "RAJASTHAN", payment_mode: "bank",
    line_items: [{ product_name: "Gold Ornaments 22K", quantity: 29.197, rate: 8026.06, hsn_code: "711319",
      gst_tax_rate: 0.03, amount: 234336.87, unit: "gms" }],
    total_amount: 241366.98, cgst_total: 3515.06, sgst_total: 3515.05, igst_total: 0,
  },
  matched_business: { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
  detected_type: "inward", key_index: 2, key_total: 4, already_on_file: null, preview: null,
} }) } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

const css = readFileSync(join(__dirname, "..", "index.css"), "utf8");
const aboveTabBar = /\.above-tab-bar\s*\{\s*bottom:\s*([^;]+);/.exec(css)?.[1].replace(/\s+/g, "");

describe("the AI import card's create bar on a phone", () => {
  it("sticks just above the tab bar, as the other phone save bars do", async () => {
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg", lastModified: 1 })] } });
    const create = await screen.findByRole("button", { name: /^Create (purchase|sale|bill)/ });
    const bar = create.closest('[class*="max-md:sticky"]') as HTMLElement;
    expect(aboveTabBar).toBe("calc(66px+env(safe-area-inset-bottom,0px))");
    expect(bar).toHaveClass("max-md:sticky", `max-md:bottom-[${aboveTabBar}]`);
    expect(bar.className).not.toMatch(/(^|\s)max-md:bottom-\[calc\(4rem/);
  });
});
