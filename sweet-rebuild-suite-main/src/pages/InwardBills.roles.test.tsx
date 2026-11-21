/**
 * Inward Bills offers no write the server refuses the role (C-32, A-41): a viewer saw Capture, Add Inward Bill, each
 * capture's Fill in, and "Tap Add Inward Bill to record one", and the server refused each (a POST). An editor records
 * purchases and captures. The register, its totals and the captures' photos read, and stay.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, phone } = vi.hoisted(() => ({ who: { role: "viewer" }, phone: { on: false } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => ({ items: [] }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/useInwardBills", () => ({
  listCaptures: async () => ({ results: [
    { id: 2, image_url: "/media/inward_captures/bill.jpg?sig=y", supplier_hint: "SURAT GOLD", note: "", business_name: "KIRAN",
      created_at: "2026-10-20T10:00:00Z" },
  ] }),
  deleteCapture: vi.fn(),
  useInwardBills: () => ({ items: [], count: 0, hasNext: false, hasPrevious: false, loading: false, error: null }),
}));

import InwardBills from "./InwardBills";

afterEach(() => { who.role = "viewer"; phone.on = false; });

async function open(role: string, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  render(<MemoryRouter><Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
    <Route path="*" element={<InwardBills />} />
  </Route></Routes></MemoryRouter>);
  await screen.findByText("SURAT GOLD");
}
const button = (name: RegExp) => screen.queryByRole("button", { name });

describe("Inward Bills for a viewer (C-32, A-41)", () => {
  it("offers no Capture, Add Inward Bill or Fill in; the capture's photo stays", async () => {
    await open("viewer");
    expect(button(/Capture/)).toBeNull();
    expect(button(/Add Inward Bill/)).toBeNull();
    expect(button(/Fill in/)).toBeNull();
    expect(screen.getByRole("img", { name: "Captured bill" })).toBeInTheDocument();
  });

  it("says the register is empty, not to click Add Inward Bill", async () => {
    await open("viewer");
    expect(screen.getByText(/No inward bills yet/)).toHaveTextContent(/^No inward bills yet\.$/);
  });

  it("says it on a phone too, not to tap Add Inward Bill", async () => {
    await open("viewer", true);
    expect(screen.getByText(/No inward bills yet/)).toHaveTextContent(/^No inward bills yet\.$/);
  });
});

describe("Inward Bills for an editor (C-32)", () => {
  it("offers Capture, Add Inward Bill and Fill in", async () => {
    await open("editor");
    expect(button(/Capture/)).toBeInTheDocument();
    expect(button(/Add Inward Bill/)).toBeInTheDocument();
    expect(button(/Fill in/)).toBeInTheDocument();
  });

  it("says how to record one", async () => {
    await open("editor");
    expect(screen.getByText(/No inward bills yet/)).toHaveTextContent("No inward bills yet. Click Add Inward Bill to record one.");
  });

  it("says to tap it on a phone", async () => {
    await open("editor", true);
    expect(screen.getByText(/No inward bills yet/)).toHaveTextContent("No inward bills yet. Tap Add Inward Bill to record one.");
  });
});
