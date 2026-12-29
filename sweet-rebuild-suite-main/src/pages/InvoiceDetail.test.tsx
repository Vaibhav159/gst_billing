/**
 * The invoice page itself.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { phone, perm, remove, toast, invoice, lookup } = vi.hoisted(() => ({
  lookup: { found: true },
  phone: { on: false },
  // create: may make bills (an editor's or an admin's right).
  perm: { admin: true, create: false },
  remove: vi.fn(),
  toast: vi.fn(),
  invoice: {
    id: "1734", invoiceNumber: "30", invoice_date: "2026-04-01", customerId: "7", customerName: "Kavita Joshi",
    businessId: "14", businessName: "KIRAN GOLD HOUSE (SANDBOX)", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Gold Chain", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms",
      amount: 61800, cgst: 900, sgst: 900, igst: 0 }],
    subtotal: 60000, totalCGST: 900, totalSGST: 900, totalIGST: 0, totalTax: 1800, total: 61800,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: lookup.found ? invoice : null, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE (SANDBOX)" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
// Edits, as an editor and an admin do (D-14 shows Edit and E-way to them alone): every case here is one of the two.
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: perm.admin, canCreate: perm.create, canEdit: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import InvoiceDetail from "./InvoiceDetail";

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
      <Routes>
        <Route path="/billing/invoice/list" element={<p>INVOICE LIST</p>} />
        <Route path="/billing/invoice/:id" element={<InvoiceDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => { phone.on = false; lookup.found = true; });

describe("An invoice that can't be found (UX8)", () => {
  it("on the firm/FY/number address, says which number, firm and year it looked for", () => {
    lookup.found = false;
    render(
      <MemoryRouter initialEntries={["/billing/invoice/kiran-gold-house-sandbox/2026-27/1"]}>
        <Routes><Route path="/billing/invoice/:bizSlug/:fy/:slug" element={<InvoiceDetail />} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText(/No invoice numbered/)).toHaveTextContent("No invoice numbered 1 for kiran-gold-house-sandbox in FY 2026-27");
    // "1" there is the invoice number, not a database id.
    expect(screen.queryByText(/Internal id/)).toBeNull();
  });

  it("on the id address, says the id doesn't exist", () => {
    lookup.found = false;
    renderDetail();
    expect(screen.getByText(/Internal id/)).toHaveTextContent("Internal id 1734 doesn't exist");
  });
});

describe("InvoiceDetail on a phone (UX4)", () => {
  it("puts its Edit / Print bar outside the page, which animates in with a transform", () => {
    phone.on = true;
    const { container } = renderDetail();
    const edit = screen.getByRole("link", { name: /Edit/ });
    expect(container.contains(edit)).toBe(false);
    expect(document.body.contains(edit)).toBe(true);
  });
});

describe.each([["the desktop header", false], ["the phone bar", true]])("Deleting an invoice from %s (UX5)", (_where, onPhone) => {
  beforeEach(() => {
    phone.on = onPhone;
    perm.admin = true;
    remove.mockReset();
    toast.mockReset();
  });

  // Radix opens a menu from the keyboard as well as the pointer; jsdom has no pointer events.
  const deleteItem = () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    return screen.findByRole("menuitem", { name: /Delete invoice/ });
  };

  it("an admin finds Delete under ⋯, and the dialog names the invoice beyond doubt", async () => {
    renderDetail();
    fireEvent.click(await deleteItem());
    const dialog = await screen.findByRole("alertdialog");
    // "30" alone exists in all three firms.
    for (const part of ["KIRAN GOLD HOUSE (SANDBOX)", "30", "01 Apr 2026", "Kavita Joshi", "₹61,800.00"]) {
      expect(dialog).toHaveTextContent(part);
    }
    expect(dialog).toHaveTextContent(/restore it from the Audit log/i);
    expect(dialog).not.toHaveTextContent(/cannot be undone/i);
  });

  it("a viewer has no Delete", () => {
    perm.admin = false;
    renderDetail();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByText(/Delete invoice/)).toBeNull();
  });

  it("deleting goes back to the list with a toast", async () => {
    remove.mockResolvedValue(undefined);
    renderDetail();
    fireEvent.click(await deleteItem());
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getByText("INVOICE LIST")).toBeInTheDocument());
    expect(remove).toHaveBeenCalledWith("1734");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Invoice Deleted" }));
  });

  it("on the firm/FY/number address, acts on the record shown, not the record whose id is the number", async () => {
    remove.mockResolvedValue(undefined);
    render(
      <MemoryRouter initialEntries={["/billing/invoice/kiran-gold-house-sandbox/2026-27/30"]}>
        <Routes>
          <Route path="/billing/invoice/list" element={<p>INVOICE LIST</p>} />
          <Route path="/billing/invoice/:bizSlug/:fy/:slug" element={<InvoiceDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("link", { name: /Edit/ })[0]).toHaveAttribute("href", "/billing/invoice/edit/1734");
    fireEvent.click(await deleteItem());
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("1734"));
  });

  it("a refusal (a filed month) shows the server's reason and stays on the invoice", async () => {
    remove.mockRejectedValue({ response: { status: 400, data: { detail: "04/2026 is filed and locked for KIRAN GOLD HOUSE (SANDBOX)." } } });
    renderDetail();
    fireEvent.click(await deleteItem());
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining("filed and locked"), variant: "destructive",
    })));
    expect(screen.queryByText("INVOICE LIST")).toBeNull();
  });
});

describe("InvoiceDetail's place of supply (B-05)", () => {
  afterEach(() => {
    delete (invoice as { placeOfSupply?: string }).placeOfSupply;
    invoice.type = "OUTWARD";
  });

  it("names the place the sale records", () => {
    Object.assign(invoice, { placeOfSupply: "08" });
    renderDetail();
    expect(screen.getByText("Place of supply").nextSibling).toHaveTextContent("Rajasthan (08)");
  });

  it("names none on a bill from before it was recorded", () => {
    renderDetail();
    expect(screen.queryByText("Place of supply")).toBeNull();
  });

  it("names none on a purchase", () => {
    Object.assign(invoice, { placeOfSupply: "08", type: "INWARD" });
    renderDetail();
    expect(screen.queryByText("Place of supply")).toBeNull();
  });
});

describe("the bill page's ⋯ on a phone (B-22)", () => {
  // The next bill was 3-4 taps away (dismiss the share sheet → Back → Invoices → +), and a copy of a bill couldn't be
  // made on a phone at all.
  beforeEach(() => {
    phone.on = true;
    perm.admin = true;
    perm.create = true;
    toast.mockReset();
  });
  afterEach(() => { perm.create = false; });

  function NewBill() {
    const from = (useLocation().state as { duplicateFrom?: { invoiceNumber: string } } | null)?.duplicateFrom;
    return <p>NEW BILL{from ? ` copying ${from.invoiceNumber}` : ""}</p>;
  }
  const renderWithNewBill = () => render(
    <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
      <Routes>
        <Route path="/billing/invoice/add" element={<NewBill />} />
        <Route path="/billing/invoice/:id" element={<InvoiceDetail />} />
      </Routes>
    </MemoryRouter>,
  );
  const openMenu = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    await screen.findByRole("menu");
    return screen.getAllByRole("menuitem");
  };

  // And a sale's Credit note (board 4), beside Duplicate.
  it("holds New bill and Duplicate above Delete", async () => {
    renderWithNewBill();
    expect((await openMenu()).map((item) => item.textContent?.trim())).toEqual(["New bill", "Duplicate", "Credit note", "Delete invoice"]);
  });

  it("holds New bill and Duplicate for one who can't delete", async () => {
    perm.admin = false;
    renderWithNewBill();
    expect((await openMenu()).map((item) => item.textContent?.trim())).toEqual(["New bill", "Duplicate", "Credit note"]);
  });

  it("opens a new bill from New bill", async () => {
    renderWithNewBill();
    fireEvent.click((await openMenu())[0]);
    expect(await screen.findByText("NEW BILL")).toBeInTheDocument();
  });

  it("copies this bill from Duplicate, as the desktop's Duplicate does", async () => {
    renderWithNewBill();
    fireEvent.click((await openMenu())[1]);
    expect(await screen.findByText("NEW BILL copying 30")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Duplicating", description: "Creating copy of 30" }));
  });

  it("keeps the bar to Edit, Print, E-way, WhatsApp and ⋯", () => {
    renderWithNewBill();
    const bar = screen.getByRole("link", { name: /Edit/ }).parentElement!;
    expect([...bar.children].map((el) => el.textContent?.trim() || el.getAttribute("title") || el.getAttribute("aria-label")))
      .toEqual(["Edit", "Print", "E-way Bill", "WhatsApp", "More actions"]);
  });

  it("leaves the desktop's ⋯ to Delete: its header has New and Duplicate as buttons", async () => {
    phone.on = false;
    renderWithNewBill();
    expect((await openMenu()).map((item) => item.textContent?.trim())).toEqual(["Delete invoice"]);
  });
});

describe("Sending a bill on WhatsApp from its page (B-16)", () => {
  // It sent a line of text ("Amount: ₹1,50,652 / Date: 2026-05-14") and no PDF. The print page makes the PDF: its
  // WhatsApp downloads it and opens the buyer's chat, and on a phone ?share=1 opens the share sheet with it.
  const Where = () => { const at = useLocation(); return <p data-testid="where">{at.pathname + at.search}</p>; };
  const renderWithPrint = () => render(
    <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
      <Routes>
        <Route path="/billing/invoice/:id/print" element={<Where />} />
        <Route path="/billing/invoice/:id" element={<InvoiceDetail />} />
      </Routes>
    </MemoryRouter>,
  );
  const spyOnOpen = () => vi.spyOn(window, "open").mockImplementation(() => null);
  let open: ReturnType<typeof spyOnOpen>;
  beforeEach(() => { open = spyOnOpen(); });
  afterEach(() => open.mockRestore());

  it("on a desktop, opens the print page, whose WhatsApp sends the PDF", async () => {
    renderWithPrint();
    fireEvent.click(screen.getByRole("button", { name: /WhatsApp/ }));
    expect(await screen.findByTestId("where")).toHaveTextContent(/^\/billing\/invoice\/1734\/print$/);
    expect(open).not.toHaveBeenCalled();
  });

  it("on a phone, opens the print page's share sheet with the PDF", async () => {
    phone.on = true;
    renderWithPrint();
    fireEvent.click(screen.getByRole("button", { name: "WhatsApp" }));
    expect(await screen.findByTestId("where")).toHaveTextContent(/^\/billing\/invoice\/1734\/print\?share=1$/);
    expect(open).not.toHaveBeenCalled();
  });
});

describe("The bill page's e-way bill prompt (B-31)", () => {
  // Jewellery (Chapter 71) moves without an e-way bill, Rule 138(14), except 7117, imitation jewellery. The prompt
  // asked for one on every bill over Rs 50,000, and kept asking after one was saved.
  const prompt = () => screen.queryByText(/E-way bill may be required/);
  afterEach(() => {
    invoice.type = "OUTWARD";
    invoice.items[0].hsn = "711319";
    delete (invoice as { eway_bill_number?: string }).eway_bill_number;
  });

  it("isn't shown on a gold bill of Rs 61,800", () => {
    renderDetail();
    expect(prompt()).toBeNull();
  });

  it("is shown on a sale of imitation jewellery over Rs 50,000", () => {
    invoice.items[0].hsn = "711719";
    renderDetail();
    expect(prompt()).not.toBeNull();
  });

  it("stops once the bill's e-way number is saved", () => {
    invoice.items[0].hsn = "711719";
    Object.assign(invoice, { eway_bill_number: "331009876543" });
    renderDetail();
    expect(prompt()).toBeNull();
  });

  it("isn't shown on a purchase: the supplier makes it", () => {
    Object.assign(invoice, { type: "INWARD" });
    invoice.items[0].hsn = "9101";
    renderDetail();
    expect(prompt()).toBeNull();
  });

  it("keeps the E-way Bill button on every bill", () => {
    renderDetail();
    expect(screen.getByRole("button", { name: /E-way Bill/ })).toBeInTheDocument();
  });
});
