/**
 * The breadcrumb trail on a narrow phone (PR 3's last part, the sticky bars). A customer's statement reads
 * "Dashboard › Customers › AARAV JEWELLERS (SANDBOX) › Statement"; at 320 px that ran 4 px past the screen. The page
 * used to slide sideways to show it; now that html and body clip, the end was cut off. The crumbs give way with "…"
 * instead: the linked ones first, the page's own last, Dashboard and the arrows never. jsdom lays nothing out, so this
 * checks the classes; notes/pr3/sticky/measure.js measures every page at 320 px.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import Breadcrumbs from "./Breadcrumbs";

describe("the breadcrumb trail", () => {
  it("shortens its crumbs with an ellipsis rather than running past the screen", () => {
    render(<MemoryRouter><Breadcrumbs items={[
      { label: "Customers", href: "/billing/customer/list" },
      { label: "AARAV JEWELLERS (SANDBOX)", href: "/billing/customer/5" },
      { label: "Statement" },
    ]} /></MemoryRouter>);
    const trail = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(trail).toHaveClass("flex", "min-w-0");
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveClass("shrink-0");
    for (const name of ["Customers", "AARAV JEWELLERS (SANDBOX)"]) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveClass("truncate");
      expect(link.parentElement).toHaveClass("min-w-0");
      expect(link.parentElement).not.toHaveClass("shrink-[0.2]");
    }
    const here = screen.getByText("Statement");
    expect(here).toHaveClass("truncate");
    expect(here.parentElement).toHaveClass("min-w-0", "shrink-[0.2]");
    for (const arrow of trail.querySelectorAll("svg.lucide-chevron-right")) expect(arrow).toHaveClass("shrink-0");
  });
});
