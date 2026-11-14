/**
 * Settings offers only what does something (D-13): five of its six settings were saved and read by nothing (the
 * Financial Year, Default GST, Auto-detect IGST, Show HSN codes, Amount in words), "Reset" never brought the
 * onboarding wizard back once a firm existed, and the page said it saved to the browser while it saves to the account.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/usePreferences", () => ({
  fetchPreferences: () => Promise.resolve({}), patchPreferences: vi.fn(), SETTINGS_STORAGE_KEY: "gst_app_settings",
}));
const { businesses } = vi.hoisted(() => ({ businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE" }] } }));
vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => businesses }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: "expert", setMobileMode: () => {} }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: { next_invoice_number: "SGJ/2026-27/41" } })) } }));

import Settings from "./Settings";

const open = () => render(<MemoryRouter><Settings /></MemoryRouter>);

describe("what Settings offers (D-13)", () => {
  it("says the preferences are saved to the person's account", () => {
    open();
    expect(screen.getByText("Preferences are saved to your account")).toBeInTheDocument();
    expect(screen.queryByText(/saved locally to your browser/)).toBeNull();
  });

  it("has no Financial Year, no Tax Config and no onboarding Reset: nothing reads them", () => {
    open();
    for (const gone of ["Financial Year", "Tax Config", "Default GST", "Auto-detect IGST", "Show HSN codes", "Amount in words", "Onboarding Wizard"]) {
      expect(screen.queryByText(gone), gone).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /Reset$/ })).toBeNull();
  });

  it("keeps the Default Business, the invoice number and currency, the export, the shortcuts and the Danger Zone", async () => {
    open();
    expect(screen.getByRole("heading", { name: "Business Defaults" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).toBeInTheDocument();
    expect(await screen.findByText("SGJ/2026-27/41")).toBeInTheDocument();
    expect(screen.getByText("₹ INR")).toBeInTheDocument();
    const data = screen.getByRole("heading", { name: "Data Management" }).closest(".elevated-card") as HTMLElement;
    expect(within(data).getByText("Export Settings")).toBeInTheDocument();
    expect(within(data).getByText("Backup & Restore")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Keyboard Shortcuts" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Danger Zone" })).toBeInTheDocument();
  });
});
