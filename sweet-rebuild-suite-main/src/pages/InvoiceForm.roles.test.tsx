/**
 * The bill form's writes of this branch, for each role (PR 3's D-14). Save draft is a POST to bill-drafts/, which
 * DraftPermission takes from editors and admins only: a viewer who opens the form by its address (not guarded, as PR 3
 * rules) gets no Save draft. Practice writes nothing to the server and stays for every role, a viewer included (ruling
 * of 21 Nov): in practice nothing that writes shows, for anyone: no Save draft, no new product, no Save & next bill, and
 * Quick Add keeps the party with the practice bill. Saving one sends the server nothing.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";

const { who, phone, api, create } = vi.hoisted(() => ({
  who: { role: "viewer" },
  phone: { on: false },
  create: vi.fn(),
  api: {
    get: vi.fn((url: string) => {
      const path = url.split("?")[0];
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/22" } });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
    post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(),
  },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({ default: api }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));

import InvoiceForm from "./InvoiceForm";

afterEach(() => { cleanup(); who.role = "viewer"; phone.on = false; localStorage.clear(); vi.clearAllMocks(); });

const newBill = async (role: string, onPhone = false) => {
  who.role = role;
  phone.on = onPhone;
  renderAt("/billing/invoice/add", <InvoiceForm mode="create" />);
  await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("KGH/2026-27/22"));
};
const practice = async (role: string, onPhone = false) => {
  who.role = role;
  phone.on = onPhone;
  localStorage.setItem("gst_last_user", "7");
  renderAt("/billing/practice", <InvoiceForm mode="create" kind="practice" />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument());
};
const writesSent = () => [api.post, api.put, api.patch, api.delete, create].reduce((n, f) => n + f.mock.calls.length, 0);

describe("Save draft on a new bill (D-14)", () => {
  for (const onPhone of [false, true]) {
    const where = onPhone ? "a phone" : "a desktop";
    it(`isn't offered to a viewer on ${where}`, async () => {
      await newBill("viewer", onPhone);
      expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
    });

    it(`is offered to an editor on ${where}`, async () => {
      await newBill("editor", onPhone);
      expect(screen.getByRole("button", { name: "Save draft" })).toBeInTheDocument();
    });
  }
});

describe.each(["viewer", "editor", "admin"])("practice, for the %s", (role) => {
  for (const onPhone of [false, true]) {
    it(`is open and shows nothing that writes to the server on ${onPhone ? "a phone" : "a desktop"}`, async () => {
      await practice(role, onPhone);
      expect(screen.getByRole("heading", { name: "Practice bill" })).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: /Save practice bill/ }).length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Product$/ })).toBeNull();
    });
  }

  it("keeps a Quick Add party with the practice bill, has no Save & next bill, and saves to the device alone", async () => {
    await practice(role);
    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    fireEvent.change(await screen.findByPlaceholderText("Customer name"), { target: { value: "Walk-in (practice)" } });
    expect(screen.queryByRole("button", { name: /Create Customer/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Add to practice bill/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Customer: Walk-in (practice)" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(screen.getByText("Gold Ornaments 22K"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "4.5" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "7400" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Save practice bill/ })[0]);
    const confirm = await screen.findByRole("button", { name: /Confirm & Save/ });
    expect(screen.queryByRole("button", { name: "Save & next bill" })).toBeNull();
    fireEvent.click(confirm);
    expect(await screen.findByText("Landed on /billing/practice/1/print")).toBeInTheDocument();
    expect(writesSent()).toBe(0);
  });
});
