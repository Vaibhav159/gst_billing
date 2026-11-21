/**
 * The firm page's Edit is for those the server lets edit a firm (D-14): an editor, its admin fields locked (D-16), and an admin. A viewer saw it
 * on the desktop and in the phone bar, which held nothing else for one.
 */
import { screen } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BusinessDetail from "./BusinessDetail";
import { renderRoutes } from "@/test/renderRoutes";

const { who, phone, get } = vi.hoisted(() => {
  const answers: Record<string, unknown> = {
    "businesses/7/": { id: 9, name: "KIRAN GOLD HOUSE", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN", address: "Udaipur", customer_count: 3 },
  };
  return {
    who: { role: "viewer" },
    phone: { on: false },
    get: vi.fn((url: string) => (url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(new Error(`no answer for ${url}`)))),
  };
});

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/utils/api", () => ({ default: { get } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
// jsdom draws no chart, and has no ResizeObserver for one.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

beforeEach(() => { localStorage.setItem("gst_access_token", "t"); });
afterEach(() => { who.role = "viewer"; phone.on = false; });

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
async function edits(role: string, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  renderRoutes([{ element: <Layout />, children: [{ path: "/billing/business/:id", element: <BusinessDetail /> }] }], ["/billing/business/7"]);
  await screen.findByRole("heading", { name: "KIRAN GOLD HOUSE" });
  return document.querySelectorAll('a[href="/billing/business/edit/7"]').length;
}

describe("the firm page's Edit (D-14)", () => {
  it("isn't offered to a viewer on a desktop", async () => {
    expect(await edits("viewer")).toBe(0);
  });
  it("isn't in a viewer's phone bar, and the empty bar goes", async () => {
    expect(await edits("viewer", true)).toBe(0);
    expect(document.querySelector(".fixed.bottom-16")).toBeNull();
  });
  it("is offered to an editor on a desktop", async () => {
    expect(await edits("editor")).toBe(1);
  });
  it("is in an editor's phone bar", async () => {
    expect(await edits("editor", true)).toBe(1);
    expect(document.querySelector(".fixed.bottom-16")).not.toBeNull();
  });
});
