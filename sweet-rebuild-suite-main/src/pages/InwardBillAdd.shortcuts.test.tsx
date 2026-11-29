/**
 * Purchase entry has no <form> and no unsaved flag, so a letter shortcut used to leave it: click "Add line", press
 * "d", and the bill being typed was gone (review of D-20). The page switches the letter shortcuts off.
 */
import { fireEvent, screen } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";
import KeyboardShortcuts from "@/components/KeyboardShortcuts";
import { renderRoutes } from "@/test/renderRoutes";

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

const Shell = () => <><KeyboardShortcuts /><Outlet /></>;

describe("purchase entry and the letter shortcuts", () => {
  it("stays on the page when a letter is pressed with the focus on one of its links or buttons", () => {
    renderRoutes([{ element: <Shell />, children: [
      { path: "/billing/inward-bills/add", element: <InwardBillAdd /> },
      { path: "/", element: <p>The dashboard</p> },
    ] }], ["/billing/inward-bills/add"]);
    const crumb = screen.getByRole("link", { name: "Inward Bills" });
    crumb.focus();
    fireEvent.keyDown(crumb, { key: "d" });
    expect(screen.queryByText("The dashboard")).toBeNull();
    expect(screen.getByRole("heading", { name: "Add Inward Bill" })).toBeInTheDocument();
  });
});
