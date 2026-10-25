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
});
