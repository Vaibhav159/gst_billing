/**
 * The preferences mirror is the person's own: a reply that lands after someone else signed in from another tab isn't
 * kept as theirs (review of G7, round 2).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get, patch: vi.fn() } }));

afterEach(() => { localStorage.clear(); vi.resetModules(); });

describe("fetchPreferences' mirror", () => {
  it("keeps the reply for the person who asked", async () => {
    localStorage.setItem("gst_last_user", "7");
    get.mockResolvedValue({ data: { data: { defaultBusiness: "14" } } });
    const { fetchPreferences } = await import("./usePreferences");
    await fetchPreferences();
    expect(JSON.parse(localStorage.getItem("gst_app_settings") ?? "{}")).toEqual({ defaultBusiness: "14" });
  });

  it("keeps nothing when someone else signed in while it was out", async () => {
    localStorage.setItem("gst_last_user", "7");
    get.mockImplementation(async () => {
      localStorage.setItem("gst_last_user", "9");
      return { data: { data: { defaultBusiness: "14" } } };
    });
    const { fetchPreferences } = await import("./usePreferences");
    await fetchPreferences();
    expect(localStorage.getItem("gst_app_settings")).toBeNull();
  });

  // An offline save keeps its settings here, marked unsent: the server's copy put over them was what Settings then
  // opened with (review "wave", W6).
  it("keeps a save that didn't reach the server over the server's copy", async () => {
    localStorage.setItem("gst_last_user", "7");
    localStorage.setItem("gst_app_settings", JSON.stringify({ defaultBusinessId: "2" }));
    localStorage.setItem("gst_app_settings_unsent", "1");
    get.mockResolvedValue({ data: { data: { defaultBusinessId: "1" } } });
    const { fetchPreferences } = await import("./usePreferences");
    expect(await fetchPreferences()).toEqual({ defaultBusinessId: "1" });
    expect(JSON.parse(localStorage.getItem("gst_app_settings") ?? "{}")).toEqual({ defaultBusinessId: "2" });
  });
});
