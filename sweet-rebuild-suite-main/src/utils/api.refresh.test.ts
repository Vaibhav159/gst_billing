/**
 * A token refresh that comes back after this browser changed hands keeps nothing (review of G7, round 2): someone
 * else signed in from another tab while A's refresh was out, and A's tokens were stored over theirs; A signed out,
 * and A's tokens came back.
 *
 * Requests that fail together share one refresh (D-09): rotation is on, so a page whose four requests each refreshed
 * spent the same token four times, and the first refusal signed the person out about every 12 hours.
 */
import axios, { type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import api from "./api";
import { LAST_USER_KEY } from "./userStorage";

// A request as the interceptor marks it once it has been sent again.
type Asked = InternalAxiosRequestConfig & { _retry?: boolean };
const unauthorised = (config: Asked) => Promise.reject(Object.assign(new Error("401"), { config, response: { status: 401 } }));
// What the server says to a refresh token it has rotated out already.
const refused = () => Object.assign(new Error("Request failed with status code 401"), { response: { status: 401, data: { code: "token_not_valid" } } });
const tokens = () => [localStorage.getItem("gst_access_token"), localStorage.getItem("gst_refresh_token")];
// An access token as SimpleJWT signs one, as far as the app reads it (jwt-decode, no signature check): whose it is.
const jwt = (userId: number, tag: string) =>
  `e30.${btoa(JSON.stringify({ user_id: String(userId), jti: tag })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.sig`;
// The token each retry went out with.
const retriedWith = () => {
  const sent: string[] = [];
  api.defaults.adapter = (config: Asked) => {
    if (!config._retry) return unauthorised(config);
    sent.push(String(config.headers.Authorization));
    return Promise.resolve({ data: "ok", status: 200, statusText: "OK", headers: {}, config });
  };
  return sent;
};

beforeEach(() => {
  Object.defineProperty(window, "location", { value: { href: "/", pathname: "/" }, writable: true, configurable: true });
  localStorage.setItem("gst_access_token", "a-A");
  localStorage.setItem("gst_refresh_token", "r-A");
  // Every first ask is refused as expired; the retry is answered.
  api.defaults.adapter = (config: Asked) => (config._retry ? Promise.resolve({ data: "ok", status: 200, statusText: "OK", headers: {}, config }) : unauthorised(config));
});
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers(); });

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

describe("requests that fail together (D-09)", () => {
  it("share one refresh, and each goes again with the new token", async () => {
    const sent = retriedWith();
    // The first refresh is answered after a moment; a second one, with the same token, would be refused.
    const post = vi.spyOn(axios, "post")
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ data: { access: "a-A2", refresh: "r-A2" } }), 10)))
      .mockRejectedValueOnce(refused());
    const answers = await Promise.all([api.get("invoices/"), api.get("customers/")]);
    expect(answers.map((a) => a.data)).toEqual(["ok", "ok"]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(["Bearer a-A2", "Bearer a-A2"]);
    expect(tokens()).toEqual(["a-A2", "r-A2"]);
    expect(window.location.href).toBe("/");
  });

  it("go on with the new token another tab of the same person stored, when its refresh got there first", async () => {
    // The same person: the tokens' own account (review of D-09), whatever gst_last_user says.
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const sent = retriedWith();
    vi.spyOn(axios, "post").mockImplementation(async () => {
      // The other tab refreshed with the same token first: it stored the new pair, and this one is refused.
      localStorage.setItem("gst_access_token", jwt(7, "A2"));
      localStorage.setItem("gst_refresh_token", "r-A2");
      throw refused();
    });
    await expect(api.get("profile/")).resolves.toMatchObject({ data: "ok" });
    expect(sent).toEqual([`Bearer ${jwt(7, "A2")}`]);
    expect(tokens()).toEqual([jwt(7, "A2"), "r-A2"]);
    expect(window.location.href).toBe("/");
  });

  it("go on with the tokens another tab stored meanwhile, keeping nothing from a late answer", async () => {
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const sent = retriedWith();
    vi.spyOn(axios, "post").mockImplementation(async () => {
      localStorage.setItem("gst_access_token", jwt(7, "A3"));
      localStorage.setItem("gst_refresh_token", "r-A3");
      return { data: { access: jwt(7, "A2"), refresh: "r-A2" } };
    });
    await expect(api.get("profile/")).resolves.toMatchObject({ data: "ok" });
    expect(sent).toEqual([`Bearer ${jwt(7, "A3")}`]);
    expect(tokens()).toEqual([jwt(7, "A3"), "r-A3"]);
  });

  it("don't go on as someone else who signed in from another tab meanwhile", async () => {
    localStorage.setItem(LAST_USER_KEY, "7");
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const sent = retriedWith();
    vi.spyOn(axios, "post").mockImplementation(async () => {
      localStorage.setItem("gst_access_token", jwt(8, "B"));
      localStorage.setItem("gst_refresh_token", "r-B");
      localStorage.setItem(LAST_USER_KEY, "8");
      throw refused();
    });
    await expect(api.get("profile/")).rejects.toThrow();
    expect(sent).toEqual([]);
    expect(tokens()).toEqual([jwt(8, "B"), "r-B"]);
    expect(window.location.href).toBe("/");
  });

  it("don't go on as someone else caught between their sign-in's writes, before gst_last_user is theirs", async () => {
    // AuthContext.login stores the tokens first and gst_last_user after: whose a token is, the token says (review).
    localStorage.setItem(LAST_USER_KEY, "7");
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const sent = retriedWith();
    vi.spyOn(axios, "post").mockImplementation(async () => {
      localStorage.setItem("gst_access_token", jwt(8, "B"));
      localStorage.setItem("gst_refresh_token", "r-B");
      throw refused();
    });
    await expect(api.get("profile/")).rejects.toThrow("401");
    expect(sent).toEqual([]);
    expect(tokens()).toEqual([jwt(8, "B"), "r-B"]);
  });

  it("sign out once when the shared refresh is refused", async () => {
    const post = vi.spyOn(axios, "post").mockRejectedValue(refused());
    const answers = await Promise.allSettled([api.get("invoices/"), api.get("customers/")]);
    expect(answers.map((a) => a.status)).toEqual(["rejected", "rejected"]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(tokens()).toEqual([null, null]);
    expect(window.location.href).toBe("/login");
  });
});

describe("a renewal that gets no answer, the throttle or a server error keeps you signed in (review of D-09)", () => {
  const noAnswer = () => [
    Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }),
    Object.assign(new Error("timeout of 20000ms exceeded"), { code: "ECONNABORTED" }),
  ];
  const answered = (status: number) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } });

  it("asks with a 20-second limit, so a renewal that hangs doesn't hold the page's requests for ever", async () => {
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: { access: "a-A2", refresh: "r-A2" } });
    await api.get("profile/");
    expect(post).toHaveBeenCalledWith("/api/token/refresh/", { refresh: "r-A" }, { timeout: 20000 });
  });

  it("no answer (a dropped connection, the time limit): the request fails, both tokens stay, no /login", async () => {
    for (const failure of noAnswer()) {
      vi.spyOn(axios, "post").mockRejectedValueOnce(failure);
      await expect(api.get("profile/")).rejects.toThrow("401");
      expect(tokens()).toEqual(["a-A", "r-A"]);
      expect(window.location.href).toBe("/");
    }
  });

  it("any answer but the server's no (a proxy's 408, 403, 404, the throttle's 429, a 5xx): the same", async () => {
    // The refresh view itself refuses only with a 400 or a 401 (review of D-09): a 408 is a proxy timing out.
    for (const status of [403, 404, 408, 409, 429, 500, 502, 503]) {
      vi.spyOn(axios, "post").mockRejectedValueOnce(answered(status));
      await expect(api.get("profile/")).rejects.toThrow("401");
      expect(tokens()).toEqual(["a-A", "r-A"]);
      expect(window.location.href).toBe("/");
    }
  });

  it("the next request after a renewal that got no answer renews again and goes on", async () => {
    const sent = retriedWith();
    vi.spyOn(axios, "post")
      .mockRejectedValueOnce(noAnswer()[0])
      .mockResolvedValueOnce({ data: { access: "a-A2", refresh: "r-A2" } });
    await expect(api.get("one/")).rejects.toThrow("401");
    await expect(api.get("two/")).resolves.toMatchObject({ data: "ok" });
    expect(sent).toEqual(["Bearer a-A2"]);
    expect(tokens()).toEqual(["a-A2", "r-A2"]);
  });

  it("the server's no to the token (a 400 or a 401) still ends the session", async () => {
    vi.useFakeTimers();
    for (const status of [400, 401]) {
      localStorage.setItem("gst_access_token", "a-A");
      localStorage.setItem("gst_refresh_token", "r-A");
      window.location.href = "/";
      vi.spyOn(axios, "post").mockRejectedValueOnce(answered(status));
      const settled = Promise.allSettled([api.get("profile/")]);
      await vi.advanceTimersByTimeAsync(2000);
      expect((await settled)[0].status).toBe("rejected");
      expect(tokens()).toEqual([null, null]);
      expect(window.location.href).toBe("/login");
    }
  });
});

describe("a refused renewal gives another tab's new pair a moment to land (review of D-09)", () => {
  it("goes on with the pair another tab of the same person stores just after the refusal", async () => {
    vi.useFakeTimers();
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const sent = retriedWith();
    vi.spyOn(axios, "post").mockImplementation(async () => {
      // The other tab's renewal with the same token won at the server; it stores its pair 200 ms after this refusal.
      setTimeout(() => {
        localStorage.setItem("gst_access_token", jwt(7, "A2"));
        localStorage.setItem("gst_refresh_token", "r-A2");
      }, 200);
      throw refused();
    });
    // allSettled: an outcome that comes while the clock runs never goes unhandled.
    const settled = Promise.allSettled([api.get("profile/")]);
    await vi.advanceTimersByTimeAsync(1500);
    expect((await settled)[0]).toMatchObject({ status: "fulfilled", value: { data: "ok" } });
    expect(sent).toEqual([`Bearer ${jwt(7, "A2")}`]);
    expect(tokens()).toEqual([jwt(7, "A2"), "r-A2"]);
    expect(window.location.href).toBe("/");
  });

  it("doesn't wait when the other tab's pair is already stored (review of D-09)", async () => {
    vi.useFakeTimers();
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const sent = retriedWith();
    vi.spyOn(axios, "post").mockImplementation(async () => {
      localStorage.setItem("gst_access_token", jwt(7, "A2"));
      localStorage.setItem("gst_refresh_token", "r-A2");
      throw refused();
    });
    const settled = Promise.allSettled([api.get("profile/")]);
    // No clock run at all: it goes on at once.
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([`Bearer ${jwt(7, "A2")}`]);
    expect((await settled)[0].status).toBe("fulfilled");
  });

  it("a refusal nothing answers signs out after about 1.5 seconds, not before", async () => {
    vi.useFakeTimers();
    vi.spyOn(axios, "post").mockRejectedValue(refused());
    const settled = Promise.allSettled([api.get("profile/")]);
    await vi.advanceTimersByTimeAsync(1499);
    expect(tokens()).toEqual(["a-A", "r-A"]);
    expect(window.location.href).toBe("/");
    await vi.advanceTimersByTimeAsync(1);
    expect((await settled)[0].status).toBe("rejected");
    expect(tokens()).toEqual([null, null]);
    expect(window.location.href).toBe("/login");
  });
});

describe("a 401 that comes back after the renewal finished (review of D-09)", () => {
  const ok = (config: Asked) => Promise.resolve({ data: "ok", status: 200, statusText: "OK", headers: {}, config });
  const later = <T>(ms: number, value: () => T) => new Promise<T>((resolve) => setTimeout(() => resolve(value()), ms));

  it("goes again with the new token, without renewing a second time", async () => {
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const retries: string[] = [];
    // "slow/" went out with A's first token too, but its 401 comes back after the renewal stored the new one.
    api.defaults.adapter = (config: Asked) => {
      if (config._retry) { retries.push(String(config.headers.Authorization)); return ok(config); }
      return config.url === "slow/" ? later(30, () => null).then(() => unauthorised(config)) : unauthorised(config);
    };
    const post = vi.spyOn(axios, "post")
      .mockImplementationOnce(() => later(5, () => ({ data: { access: jwt(7, "A2"), refresh: "r-A2" } })))
      .mockImplementationOnce(() => later(5, () => ({ data: { access: jwt(7, "A3"), refresh: "r-A3" } })));
    const answers = await Promise.all([api.get("fast/"), api.get("slow/")]);
    expect(answers.map((a) => a.data)).toEqual(["ok", "ok"]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(retries).toEqual([`Bearer ${jwt(7, "A2")}`, `Bearer ${jwt(7, "A2")}`]);
    expect(tokens()).toEqual([jwt(7, "A2"), "r-A2"]);
  });

  it("fails, renewing nothing, when the newer token is someone else's who signed in from another tab", async () => {
    localStorage.setItem("gst_access_token", jwt(7, "A"));
    const retries: string[] = [];
    api.defaults.adapter = (config: Asked) => {
      if (config._retry) { retries.push(String(config.headers.Authorization)); return ok(config); }
      // While A's request was out, B signed in from another tab.
      localStorage.setItem("gst_access_token", jwt(8, "B"));
      localStorage.setItem("gst_refresh_token", "r-B");
      return unauthorised(config);
    };
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: { access: jwt(8, "B2"), refresh: "r-B2" } });
    await expect(api.get("profile/")).rejects.toThrow("401");
    expect(post).not.toHaveBeenCalled();
    expect(retries).toEqual([]);
    expect(tokens()).toEqual([jwt(8, "B"), "r-B"]);
  });
});

describe("the interceptor's own guards (review of D-09)", () => {
  it("a request refused again after it went again is not renewed again: no loop", async () => {
    let asks = 0;
    // Refused every time, until past a few asks: a loop would end, and show itself.
    api.defaults.adapter = (config: Asked) =>
      ++asks > 3 ? Promise.resolve({ data: "ok", status: 200, statusText: "OK", headers: {}, config }) : unauthorised(config);
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: { access: "a-A2", refresh: "r-A2" } });
    await expect(api.get("profile/")).rejects.toThrow("401");
    expect(asks).toBe(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("a 401 on the sign-in call itself (a wrong password) is not renewed", async () => {
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: { access: "a-A2", refresh: "r-A2" } });
    await expect(api.post("token/", { username: "lakshya", password: "wrong" })).rejects.toThrow("401");
    expect(post).not.toHaveBeenCalled();
    expect(tokens()).toEqual(["a-A", "r-A"]);
  });
});
