/**
 * A person's own keys are written only while they're the one signed in on this browser (review of G7, round 2): a
 * reply or a closing tab that landed after someone else signed in from another tab wrote the last person's draft,
 * notifications or preferences for the next.
 */
import { afterEach, describe, expect, it } from "vitest";
import { LAST_USER_KEY, USER_KEYS, writeUserKey } from "./userStorage";

afterEach(() => localStorage.clear());

describe("writeUserKey", () => {
  it("writes for the person still signed in", () => {
    localStorage.setItem(LAST_USER_KEY, "7");
    writeUserKey(USER_KEYS.notifications, "[1]", "7");
    expect(localStorage.getItem(USER_KEYS.notifications)).toBe("[1]");
  });

  it("writes nothing once someone else signed in, or they signed out", () => {
    localStorage.setItem(LAST_USER_KEY, "9");
    writeUserKey(USER_KEYS.notifications, "[1]", "7");
    localStorage.removeItem(LAST_USER_KEY);
    writeUserKey(USER_KEYS.settings, "{}", "7");
    expect([localStorage.getItem(USER_KEYS.notifications), localStorage.getItem(USER_KEYS.settings)]).toEqual([null, null]);
  });
});
