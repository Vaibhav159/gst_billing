/**
 * A sign-in that ends at Save (W-10, the breaker walkthrough): Confirm & Save went straight to "Welcome back · Sign
 * in" with no word that the bill wasn't saved, and signing in didn't go back to the bill. Now the sign-in page is told
 * the page the person was on, to go back to it after, and whether work there wasn't saved: a save the end of the
 * session stopped, or a form with changes on it.
 */
import axios, { type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import api from "./api";

type Asked = InternalAxiosRequestConfig & { _retry?: boolean };
const refused = () => Object.assign(new Error("Request failed with status code 401"), { response: { status: 401, data: { code: "token_not_valid" } } });
const at = (pathname: string, search = "") =>
  Object.defineProperty(window, "location", { value: { href: pathname + search, pathname, search }, writable: true, configurable: true });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem("gst_access_token", "a-A");
  localStorage.setItem("gst_refresh_token", "r-A");
  // Every request is refused as expired, and so is the renewal: the session has ended.
  api.defaults.adapter = (config: Asked) => Promise.reject(Object.assign(new Error("401"), { config, response: { status: 401 } }));
  vi.spyOn(axios, "post").mockRejectedValue(refused());
});
afterEach(() => { localStorage.clear(); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.useRealTimers(); });

/** Where the page went once the renewal was refused and the other tabs' moment had passed. */
async function signedOut(...requests: Promise<unknown>[]) {
  const settled = Promise.allSettled(requests);
  await vi.advanceTimersByTimeAsync(1500);
  await settled;
  return window.location.href;
}

describe("the end of a session (W-10)", () => {
  it("at Save: to sign-in, which says the bill wasn't saved and comes back to the bill", async () => {
    at("/billing/invoice/add");
    expect(await signedOut(api.post("invoices/", {}))).toBe("/login?next=%2Fbilling%2Finvoice%2Fadd&unsaved=1");
  });

  it("a save waiting on the renewal another request began says so all the same", async () => {
    at("/billing/invoice/edit/9");
    expect(await signedOut(api.get("filed-periods/"), api.post("invoices/9/update_line_items/", {})))
      .toBe("/login?next=%2Fbilling%2Finvoice%2Fedit%2F9&unsaved=1");
  });

  it("while a form holds changes, though what failed was a read", async () => {
    at("/billing/customer/new");
    document.body.innerHTML = '<form data-unsaved="true"></form>';
    expect(await signedOut(api.get("customers/"))).toBe("/login?next=%2Fbilling%2Fcustomer%2Fnew&unsaved=1");
  });

  it("on a page with nothing typed: back to it after, filters and all, with no word", async () => {
    at("/billing/reports", "?tab=b2b");
    expect(await signedOut(api.get("reports/"))).toBe("/login?next=%2Fbilling%2Freports%3Ftab%3Db2b");
  });

  it("with no refresh token left: the same way", async () => {
    localStorage.removeItem("gst_refresh_token");
    at("/billing/invoice/add");
    expect(await signedOut(api.post("invoices/", {}))).toBe("/login?next=%2Fbilling%2Finvoice%2Fadd&unsaved=1");
  });
});
