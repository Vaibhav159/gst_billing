/**
 * Notifications are the person's own: one added after someone else signed in from another tab isn't saved as theirs
 * (review of G7, round 2).
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useNotifications } from "./useNotifications";

afterEach(() => localStorage.clear());

describe("useNotifications", () => {
  it("saves for the person signed in when the page opened", () => {
    localStorage.setItem("gst_last_user", "7");
    const { result } = renderHook(() => useNotifications());
    act(() => result.current.add({ type: "info", title: "Mine", message: "" }));
    expect(JSON.parse(localStorage.getItem("gst_notifications") ?? "[]")).toHaveLength(1);
  });

  it("saves nothing once someone else signed in", () => {
    localStorage.setItem("gst_last_user", "7");
    const { result } = renderHook(() => useNotifications());
    localStorage.setItem("gst_last_user", "9");
    act(() => result.current.add({ type: "info", title: "Asha's", message: "" }));
    expect(localStorage.getItem("gst_notifications")).toBeNull();
  });
});
