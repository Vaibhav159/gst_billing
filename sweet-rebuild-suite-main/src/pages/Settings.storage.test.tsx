/**
 * The settings kept on this browser when the server can't be reached are their person's own: a save that fails after
 * someone else signed in from another tab keeps nothing for them (D-17, review of G7, round 3).
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { patchPreferences, businesses, mobile, toast, server } = vi.hoisted(() => ({
  patchPreferences: vi.fn(),
  // The server's copy as fetchPreferences gives it: {} as when it can't be reached and the mirror is empty.
  server: { copy: {} as Record<string, unknown> },
  toast: vi.fn(),
  businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE" }, { id: "2", name: "SHREE JEWELLERS" }] },
  mobile: { mobileMode: "expert", setMobileMode: () => {} },
}));
vi.mock("@/hooks/usePreferences", () => ({
  fetchPreferences: () => Promise.resolve(server.copy), patchPreferences, SETTINGS_STORAGE_KEY: "gst_app_settings",
}));
vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => businesses }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => mobile }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

import Settings from "./Settings";

afterEach(() => { localStorage.clear(); patchPreferences.mockReset(); toast.mockReset(); server.copy = {}; });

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

  // Offline, it said "Saved locally — will apply on this device", and the bar "All changes saved", under the banner's
  // "Nothing can be saved until you reconnect" (review of D-13 and D-19, S-6).
  it("are said not saved, as the offline banner says, and Save stays to try again", async () => {
    localStorage.setItem("gst_last_user", "7");
    patchPreferences.mockRejectedValue(new Error("offline"));
    await saveOffline();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Settings not saved",
      description: expect.stringContaining("Nothing can be saved until you reconnect"),
    }));
    expect(screen.getByRole("button", { name: /Save Settings/ })).toBeEnabled();
    expect(screen.queryByText("All changes saved")).toBeNull();
  });
});

// The settings it kept are the ones that page showed, and opened again offline it said "All changes saved", no Save,
// while the server never had them, and new bills took that firm (review "wave", W6). They're marked unsent beside
// the mirror until a save gets through.
describe("an offline save, the page opened again", () => {
  const reopen = () => { cleanup(); render(<MemoryRouter><Settings /></MemoryRouter>); };
  const NOT_SAVED = "Not saved yet: save again once you're online.";

  it("opens with the change unsaved, Save offered and the line saying so", async () => {
    localStorage.setItem("gst_last_user", "7");
    patchPreferences.mockRejectedValue(new Error("offline"));
    await saveOffline();
    reopen();
    expect(screen.getByDisplayValue("SHREE JEWELLERS")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save Settings/ })).toBeEnabled();
    expect(screen.queryByText("All changes saved")).toBeNull();
    expect(screen.getByText(NOT_SAVED)).toHaveClass("text-warning");
  });

  it("is saved by the next save that gets through, and then opens saved", async () => {
    localStorage.setItem("gst_last_user", "7");
    patchPreferences.mockRejectedValue(new Error("offline"));
    await saveOffline();
    reopen();
    patchPreferences.mockReset();
    patchPreferences.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
    await waitFor(() => expect(screen.getByText("All changes saved")).toBeInTheDocument());
    expect(patchPreferences).toHaveBeenCalledWith(expect.objectContaining({ defaultBusinessId: "2" }));
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
    reopen();
    expect(screen.getByText("All changes saved")).toBeInTheDocument();
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
  });

  it("keeps the change over the server's copy, opened again online", async () => {
    localStorage.setItem("gst_last_user", "7");
    patchPreferences.mockRejectedValue(new Error("offline"));
    await saveOffline();
    server.copy = { defaultBusinessId: "1", kept: "as it came" };
    reopen();
    await waitFor(() => expect(screen.getByText(NOT_SAVED)).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByDisplayValue("SHREE JEWELLERS")).toBeInTheDocument();
    patchPreferences.mockReset();
    patchPreferences.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
    await waitFor(() => expect(patchPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ defaultBusinessId: "2", kept: "as it came" })));
  });
});
