/**
 * The day's ITC-aging scan is the person's own: one that comes back after someone else signed in from another tab
 * doesn't mark the day done for them (review of G7, round 2).
 */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get } }));

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("@/hooks/useNotifications", () => ({ pushNotification: push }));

import { scanChallans, useComplianceScanner } from "./useComplianceScanner";

afterEach(() => { localStorage.clear(); get.mockReset(); push.mockReset(); });

describe("useComplianceScanner", () => {
  it("marks the day done for the person it ran for", async () => {
    localStorage.setItem("gst_access_token", "x");
    localStorage.setItem("gst_last_user", "7");
    get.mockResolvedValue({ data: { itc_aging: { buckets: {} } } });
    renderHook(() => useComplianceScanner());
    await waitFor(() => expect(localStorage.getItem("gst_compliance_scan_date")).not.toBeNull());
  });

  it("not for someone who signed in while it ran", async () => {
    localStorage.setItem("gst_access_token", "x");
    localStorage.setItem("gst_last_user", "7");
    get.mockImplementation(async () => {
      localStorage.setItem("gst_last_user", "9");
      return { data: { itc_aging: { buckets: {} } } };
    });
    renderHook(() => useComplianceScanner());
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(localStorage.getItem("gst_compliance_scan_date")).toBeNull();
  });


  // R2-F18: the challan reminders ran only after the ITC scan, and only when it succeeded.
  it("runs the challan reminders though the ITC scan fails, and leaves the day to be tried again", async () => {
    localStorage.setItem("gst_access_token", "x");
    localStorage.setItem("gst_last_user", "7");
    get.mockImplementation(async (url: string) => {
      if (url.startsWith("invoices/gst_summary/")) throw new Error("Network Error");
      return { data: { results: [{ challan_date: "2020-01-01", due_date: "2020-07-01", status: "open" }] } };
    });
    renderHook(() => useComplianceScanner());
    await waitFor(() => expect(push).toHaveBeenCalledWith(expect.objectContaining({ title: "1 challan with a buyer over a week" })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(localStorage.getItem("gst_compliance_scan_date")).toBeNull();
  });

  it("leaves the day to be tried again when the challan scan fails", async () => {
    localStorage.setItem("gst_access_token", "x");
    localStorage.setItem("gst_last_user", "7");
    get.mockImplementation(async (url: string) => {
      if (url.startsWith("delivery-challans/")) throw new Error("Network Error");
      return { data: { itc_aging: { buckets: {} } } };
    });
    renderHook(() => useComplianceScanner());
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(localStorage.getItem("gst_compliance_scan_date")).toBeNull();
  });

  it("says how many open challans are over a week, and past six months", async () => {
    const challan = (challan_date: string, due_date: string) => ({ challan_date, due_date, status: "open" });
    get.mockResolvedValue({ data: { results: [
      challan("2026-11-18", "2027-05-18"),
      challan("2026-11-09", "2027-05-09"),
      challan("2026-05-10", "2026-11-10"),
    ] } });
    await scanChallans("2026-11-20");
    expect(get).toHaveBeenCalledWith("delivery-challans/?status=open&page_size=500");
    const said = push.mock.calls.map(([n]) => [n.stableId, n.title]);
    expect(said).toEqual([
      ["challans-late-2026-11-20", "2 challans with a buyer over a week"],
      ["challans-due-2026-11-20", "1 challan past six months"],
    ]);
  });

  it("says nothing when every open challan is fresh", async () => {
    get.mockResolvedValue({ data: { results: [{ challan_date: "2026-11-18", due_date: "2027-05-18", status: "open" }] } });
    await scanChallans("2026-11-20");
    expect(push).not.toHaveBeenCalled();
  });
});
