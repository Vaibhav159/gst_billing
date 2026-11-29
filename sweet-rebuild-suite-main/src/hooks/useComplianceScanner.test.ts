/**
 * The day's ITC-aging scan is the person's own: one that comes back after someone else signed in from another tab
 * doesn't mark the day done for them (review of G7, round 2).
 */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get } }));

import { useComplianceScanner } from "./useComplianceScanner";

afterEach(() => { localStorage.clear(); get.mockReset(); });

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
});
