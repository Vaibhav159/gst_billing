/**
 * The dashboard's data-quality banner links each count to the bills behind it. HSN codes that aren't 4, 6 or 8
 * digits weren't counted at all (C-19).
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DataQualityBanner from "./DataQualityBanner";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get } }));

const quality = (over: Record<string, number>) => ({
  invoices_no_line_items: 0, line_items_missing_hsn: 0, line_items_bad_hsn: 0, duplicate_invoice_groups: 0, has_issues: true, ...over,
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("gst_access_token", "token");
});

function renderBanner() {
  render(<MemoryRouter><DataQualityBanner /></MemoryRouter>);
}

describe("DataQualityBanner", () => {
  it("links the items whose HSN isn't 4, 6 or 8 digits to their bills (C-19)", async () => {
    get.mockResolvedValue({ data: quality({ line_items_bad_hsn: 3 }) });
    renderBanner();
    const link = await screen.findByRole("link", { name: /3\s*line items whose HSN isn't 4, 6 or 8 digits/ });
    expect(link).toHaveAttribute("href", "/billing/invoice/list?bad_hsn=1");
  });

  it("speaks of one in the singular", async () => {
    get.mockResolvedValue({ data: quality({ line_items_bad_hsn: 1 }) });
    renderBanner();
    expect(await screen.findByRole("link", { name: /1\s*line item whose HSN isn't 4, 6 or 8 digits/ })).toBeInTheDocument();
  });
});
