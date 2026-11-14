/**
 * The settings kept on this browser when the server can't be reached are their person's own: a save that fails after
 * someone else signed in from another tab keeps nothing for them (D-17, review of G7, round 3).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { patchPreferences, businesses, mobile } = vi.hoisted(() => ({
  patchPreferences: vi.fn(),
  businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE" }, { id: "2", name: "SHREE JEWELLERS" }] },
  mobile: { mobileMode: "expert", setMobileMode: () => {} },
}));
vi.mock("@/hooks/usePreferences", () => ({
  fetchPreferences: () => Promise.resolve({}), patchPreferences, SETTINGS_STORAGE_KEY: "gst_app_settings",
}));
vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => businesses }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => mobile }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

import Settings from "./Settings";

afterEach(() => { localStorage.clear(); patchPreferences.mockReset(); });

const saveOffline = async () => {
  render(<MemoryRouter><Settings /></MemoryRouter>);
  // A change to save: the Default Business (Show HSN codes, used here before, went with D-13).
  fireEvent.change(screen.getByDisplayValue("KIRAN GOLD HOUSE"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
  await waitFor(() => expect(patchPreferences).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("the settings kept on this browser, offline", () => {
  it("are kept for the person who saved them", async () => {
    localStorage.setItem("gst_last_user", "7");
    patchPreferences.mockRejectedValue(new Error("offline"));
    await saveOffline();
    expect(localStorage.getItem("gst_app_settings")).not.toBeNull();
  });

  it("aren't, once someone else signed in while the save was out", async () => {
    localStorage.setItem("gst_last_user", "7");
    patchPreferences.mockImplementation(async () => { localStorage.setItem("gst_last_user", "9"); throw new Error("offline"); });
    await saveOffline();
    expect(localStorage.getItem("gst_app_settings")).toBeNull();
  });
});
