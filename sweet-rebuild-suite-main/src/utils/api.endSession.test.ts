/**
 * Sign out ends the session on the server too (R4, S2): it only cleared the browser, and the refresh token renewed on
 * the server for 30 days, so a copy of it (taken from the counter PC, say) went on after "Sign out".
 */
import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endSession } from "./api";

afterEach(() => vi.restoreAllMocks());

describe("ending the session on the server (R4, S2)", () => {
  it("sends the refresh token to be blacklisted, in a request that outlives the page", () => {
    const post = vi.spyOn(axios, "post").mockReturnValue(new Promise(() => {}));
    expect(endSession("r-A")).toBeUndefined();
    expect(post).toHaveBeenCalledWith(
      "/api/token/blacklist/", { refresh: "r-A" }, { adapter: "fetch", fetchOptions: { keepalive: true } },
    );
  });

  it("sends nothing when there is no token", () => {
    const post = vi.spyOn(axios, "post");
    endSession(null);
    expect(post).not.toHaveBeenCalled();
  });
});
