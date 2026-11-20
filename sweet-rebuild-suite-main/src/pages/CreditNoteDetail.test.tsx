/**
 * A credit note's page: its number, date, the bill it is against, the party, lines and totals, Print, and Delete for
 * an admin only.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import CreditNoteDetail from "./CreditNoteDetail";

const { server, perm, toast } = vi.hoisted(() => ({
  server: { deletes: [] as string[] },
  perm: { canDelete: true },
  toast: vi.fn(),
}));

const NOTE = {
  id: 3, business: 1, business_name: "KIRAN JEWELLERS", customer: 8, invoice: 208, invoice_number: "208", invoice_date: "2026-11-12",
  note_number: "CN/2026-27/3", note_date: "2026-11-20", reason: "returned", party_name: "Sona Ornaments",
  party_address: "Manek Chowk, Ahmedabad", party_gstin: "24AACFS5512M1Z8", party_state: "Gujarat", place_of_supply: "24",
  round_off: "0.200", total_amount: "140245.00", taxable: "136160.00", cgst: "0.000", sgst: "0.000", igst: "4084.800",
  lines: [{ id: 9, source_line_id: 501, product_name: "Gold necklace 22K", hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300",
    quantity: "18.400", rate: "7400.000", cgst: "0.000", sgst: "0.000", igst: "4084.800", amount: "140244.800", taxable: "136160.00", position: 0 }],
  created_by_name: "Kiran", created_at: "",
};

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => Promise.resolve({ data: url === "credit-notes/3/" ? NOTE : {} }),
    delete: (url: string) => { server.deletes.push(url); return Promise.resolve({ status: 204 }); },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

beforeEach(() => { server.deletes = []; perm.canDelete = true; });
const renderNote = () => renderRoutes([{ path: "/billing/credit-note/:id", element: <CreditNoteDetail /> }], ["/billing/credit-note/3"]);

describe("a credit note's page", () => {
  it("shows the note, the bill it is against, the party, the lines and the totals, with Print", async () => {
    renderNote();
    expect(await screen.findByRole("heading", { name: "Credit note CN/2026-27/3" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "208, 12 Nov 2026" })).toHaveAttribute("href", "/billing/invoice/208");
    expect(screen.getByText("20 Nov 2026")).toBeInTheDocument();
    expect(screen.getByText("24AACFS5512M1Z8")).toBeInTheDocument();
    expect(screen.getByText("Gold necklace 22K").closest("tr")).toHaveTextContent("18.400 gms₹7,400.00₹1,36,160.00₹4,084.80₹1,40,244.80");
    const credit = screen.getByText("Credited").closest(".elevated-card") as HTMLElement;
    expect(credit).toHaveTextContent("Round off+₹0.20");
    expect(credit).toHaveTextContent("Credited₹1,40,245.00");
    expect(screen.getByRole("link", { name: /Print/ })).toHaveAttribute("href", "/billing/credit-note/3/print");
  });

  it("lets an admin delete it after a confirm, and goes to its bill", async () => {
    const { router } = renderNote();
    fireEvent.click(await screen.findByRole("button", { name: /Delete/ }));
    expect(server.deletes).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(server.deletes).toEqual(["credit-notes/3/"]));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/invoice/208"));
  });

  it("gives an editor no Delete", async () => {
    perm.canDelete = false;
    renderNote();
    await screen.findByRole("heading", { name: "Credit note CN/2026-27/3" });
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });
});
