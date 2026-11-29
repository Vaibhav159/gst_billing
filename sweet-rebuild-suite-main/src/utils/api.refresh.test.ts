/**
 * A token refresh that comes back after this browser changed hands keeps nothing (review of G7, round 2): someone
 * else signed in from another tab while A's refresh was out, and A's tokens were stored over theirs; A signed out,
 * and A's tokens came back.
 */
import axios from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import api from "./api";

const unauthorised = (config: any) => Promise.reject(Object.assign(new Error("401"), { config, response: { status: 401 } }));

beforeEach(() => {
  Object.defineProperty(window, "location", { value: { href: "/", pathname: "/" }, writable: true, configurable: true });
  localStorage.setItem("gst_access_token", "a-A");
  localStorage.setItem("gst_refresh_token", "r-A");
  // Every first ask is refused as expired; the retry is answered.
  api.defaults.adapter = (config: any) => (config._retry ? Promise.resolve({ data: "ok", status: 200, statusText: "OK", headers: {}, config }) : unauthorised(config));
});
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe("the token refresh", () => {
  it("stores the new tokens for the session that asked", async () => {
    vi.spyOn(axios, "post").mockResolvedValue({ data: { access: "a-A2", refresh: "r-A2" } });
    await api.get("profile/");
    expect([localStorage.getItem("gst_access_token"), localStorage.getItem("gst_refresh_token")]).toEqual(["a-A2", "r-A2"]);
  });

  it("keeps nothing when someone else signed in while it was out", async () => {
    vi.spyOn(axios, "post").mockImplementation(async () => {
      localStorage.setItem("gst_access_token", "a-B");
      localStorage.setItem("gst_refresh_token", "r-B");
      return { data: { access: "a-A2", refresh: "r-A2" } };
    });
    await expect(api.get("profile/")).rejects.toThrow();
    expect([localStorage.getItem("gst_access_token"), localStorage.getItem("gst_refresh_token")]).toEqual(["a-B", "r-B"]);
  });

  it("keeps nothing when the person signed out while it was out", async () => {
    vi.spyOn(axios, "post").mockImplementation(async () => {
      localStorage.removeItem("gst_access_token");
      localStorage.removeItem("gst_refresh_token");
      return { data: { access: "a-A2", refresh: "r-A2" } };
    });
    await expect(api.get("profile/")).rejects.toThrow();
    expect([localStorage.getItem("gst_access_token"), localStorage.getItem("gst_refresh_token")]).toEqual([null, null]);
  });

  it("removes only its own tokens when the refresh fails", async () => {
    vi.spyOn(axios, "post").mockImplementation(async () => {
      localStorage.setItem("gst_access_token", "a-B");
      localStorage.setItem("gst_refresh_token", "r-B");
      throw new Error("refresh refused");
    });
    await expect(api.get("profile/")).rejects.toThrow();
    expect([localStorage.getItem("gst_access_token"), localStorage.getItem("gst_refresh_token")]).toEqual(["a-B", "r-B"]);
    expect(window.location.href).toBe("/");
  });
});
