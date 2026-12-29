/**
 * A password change ends every session the person has, this device's tokens included; the server's answer carries a
 * fresh pair for the device that made it (D-24), kept only while the same person is still signed in here.
 */
import { afterEach, describe, expect, it } from "vitest";
import { keepTokens } from "./api";

const jwt = (userId: number, tag: string) =>
  `e30.${btoa(JSON.stringify({ user_id: String(userId), jti: tag })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.sig`;
const tokens = () => [localStorage.getItem("gst_access_token"), localStorage.getItem("gst_refresh_token")];

afterEach(() => localStorage.clear());

describe("the pair a password change hands back (D-24)", () => {
  it("is kept for the person signed in here", () => {
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    localStorage.setItem("gst_refresh_token", "r-A");
    keepTokens(jwt(7, "A2"), "r-A2");
    expect(tokens()).toEqual([jwt(7, "A2"), "r-A2"]);
  });

  it("isn't, once someone else signed in here meanwhile, or the person signed out", () => {
    localStorage.setItem("gst_access_token", jwt(8, "B"));
    localStorage.setItem("gst_refresh_token", "r-B");
    keepTokens(jwt(7, "A2"), "r-A2");
    expect(tokens()).toEqual([jwt(8, "B"), "r-B"]);
    localStorage.clear();
    keepTokens(jwt(7, "A2"), "r-A2");
    expect(tokens()).toEqual([null, null]);
  });
});
