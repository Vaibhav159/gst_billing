/**
 * A challan's page offers each role only what the server lets it do (PR 3's D-14, for this branch's pages). The
 * challans API is RoleBasedPermission: an admin does all, an editor all but DELETE, a viewer only reads. All came back,
 * Came back…, Undo and Make bill are writes too (return_lines/ is a POST, and so is the bill). Print reads, and stays.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, phone, server } = vi.hoisted(() => ({ who: { role: "viewer" }, phone: { on: false }, server: { challan: null as unknown } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({
  default: { get: (url: string) => Promise.resolve({ data: url === "delivery-challans/14/" ? server.challan : {} }), post: vi.fn(), delete: vi.fn() },
}));

import ChallanDetail from "./ChallanDetail";

const line = (id: number, name: string, state = "with_buyer", extra: Record<string, unknown> = {}) => ({
  id, product_name: name, hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "10.000", rate: "7400.000",
  cgst: "1110.000", sgst: "1110.000", igst: "0.000", amount: "76220.000", taxable: "74000.00", position: id, state,
  invoice: null, invoice_number: "", invoice_date: null, returned_on: null, ...extra,
});
const challan = (lines: ReturnType<typeof line>[]) => ({
  id: 14, business: 1, business_name: "KIRAN JEWELLERS", customer: 7, party_name: "Mehta Jewels", party_address: "", party_gstin: "",
  party_state: "Rajasthan", place_of_supply: "08", challan_number: "DC/2026-27/14", challan_date: "2026-11-18", note: "",
  lines, pieces: lines.length, with_buyer: lines.filter((l) => l.state === "with_buyer").length, value: "0", value_with_buyer: "0",
  status: "open", due_date: "2027-05-18", created_by_name: "Kiran", created_at: "", updated_at: "",
});
// Nothing billed or back yet: Edit and Delete are open. Then one piece back: Undo, and Edit says it is locked.
const FRESH = challan([line(101, "Gold necklace 22K"), line(102, "Gold bangles 22K")]);
const ONE_BACK = challan([line(101, "Gold necklace 22K"), line(102, "Gold bangles 22K", "returned", { returned_on: "2026-11-19" })]);

afterEach(() => { who.role = "viewer"; phone.on = false; });

async function open(role: string, data: unknown, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  server.challan = data;
  render(
    <MemoryRouter initialEntries={["/billing/challan/14"]}>
      <Routes><Route path="/billing/challan/:id" element={<ChallanDetail />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findByText("Gold necklace 22K");
}
const writes = () => ({
  allBack: screen.queryAllByRole("button", { name: /All came back/ }).length,
  ticks: screen.queryAllByRole("checkbox").length,
  cameBack: screen.queryAllByRole("button", { name: "Came back…" }).length,
  makeBill: screen.queryAllByRole("button", { name: /^Make bill/ }).length,
  undo: screen.queryAllByRole("button", { name: /^Undo:/ }).length,
  edit: document.querySelectorAll('a[href="/billing/challan/edit/14"]').length + screen.queryAllByText(/Edit \(locked\)/).length,
  delete: screen.queryAllByRole("button", { name: /Delete/ }).length,
});
const NONE = { allBack: 0, ticks: 0, cameBack: 0, makeBill: 0, undo: 0, edit: 0, delete: 0 };

describe("a challan's page for a viewer (D-14)", () => {
  for (const onPhone of [false, true]) {
    const where = onPhone ? "a phone" : "a desktop";
    it(`offers no All came back, tick, Came back…, Make bill, Edit or Delete on ${where}; Print stays`, async () => {
      await open("viewer", FRESH, onPhone);
      expect(writes()).toEqual(NONE);
      expect(screen.getByRole("link", { name: /Print/ })).toHaveAttribute("href", "/billing/challan/14/print");
    });

    it(`offers no Undo on a piece back, nor the locked Edit, on ${where}`, async () => {
      await open("viewer", ONE_BACK, onPhone);
      expect(screen.getByText(/Came back 19 Nov/)).toBeInTheDocument();
      expect(writes()).toEqual(NONE);
    });
  }

  it("gets no phone bar at all", async () => {
    await open("viewer", FRESH, true);
    expect(document.querySelector(".fixed")).toBeNull();
  });
});

describe("a challan's page for an editor (D-14)", () => {
  it("offers every write but Delete on a desktop", async () => {
    await open("editor", FRESH);
    expect(writes()).toEqual({ allBack: 1, ticks: 2, cameBack: 1, makeBill: 1, undo: 0, edit: 1, delete: 0 });
  });

  it("offers Undo on a piece back, and says Edit is locked", async () => {
    await open("editor", ONE_BACK);
    expect(writes()).toEqual({ allBack: 1, ticks: 1, cameBack: 1, makeBill: 1, undo: 1, edit: 1, delete: 0 });
  });

  it("keeps Came back… and Make bill in the phone bar, with no Delete", async () => {
    await open("editor", FRESH, true);
    expect(writes()).toEqual({ allBack: 1, ticks: 2, cameBack: 1, makeBill: 1, undo: 0, edit: 1, delete: 0 });
  });
});

describe("a challan's page for an admin (D-14)", () => {
  for (const onPhone of [false, true]) {
    it(`offers Delete too on ${onPhone ? "a phone" : "a desktop"}`, async () => {
      await open("admin", FRESH, onPhone);
      expect(writes()).toEqual({ allBack: 1, ticks: 2, cameBack: 1, makeBill: 1, undo: 0, edit: 1, delete: 1 });
    });
  }
});
