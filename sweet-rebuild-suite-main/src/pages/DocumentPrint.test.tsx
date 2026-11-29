/**
 * A challan's and a credit note's print (board 7): the document, its firm and party mapped to what TallyInvoicePDF
 * takes, in the kind's words; the kind's copies to pick; and Print, PDF, WhatsApp and Share, as a bill has.
 */
import type { ReactElement } from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import DocumentPrint from "./DocumentPrint";

type PdfProps = { kind?: string; meta?: unknown; copies?: string[]; invoice: Record<string, unknown>; customer: Record<string, unknown> };
// pdf() stands in, as in InvoicePrintTally's test: each blob remembers the props of the document it was made from.
const { propsOf, made } = vi.hoisted(() => ({ propsOf: new WeakMap<Blob, PdfProps>(), made: [] as PdfProps[] }));
vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  pdf: (doc: ReactElement<PdfProps>) => ({
    toBlob: () => {
      const blob = new Blob(["%PDF"], { type: "application/pdf" });
      propsOf.set(blob, doc.props);
      made.push(doc.props);
      return Promise.resolve(blob);
    },
  }),
}));

const line = { id: 9, product_name: "Gold necklace 22K", hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "18.400",
  rate: "7400.000", cgst: "0.000", sgst: "0.000", igst: "4084.800", amount: "140244.800", taxable: "136160.00", position: 0 };
const party = { party_name: "Sona Ornaments", party_address: "Manek Chowk, Ahmedabad", party_gstin: "24AACFS5512M1Z8", party_state: "Gujarat", place_of_supply: "24" };
const NOTE = {
  id: 3, business: 1, business_name: "KIRAN JEWELLERS", customer: 8, invoice: 208, invoice_number: "208", invoice_date: "2026-11-12",
  note_number: "CN/2026-27/3", note_date: "2026-11-20", reason: "returned", ...party, round_off: "0.200", total_amount: "140245.00",
  taxable: "136160.00", cgst: "0.000", sgst: "0.000", igst: "4084.800", lines: [{ ...line, source_line_id: 501 }], created_by_name: "", created_at: "",
};
const CHALLAN = {
  id: 14, business: 1, business_name: "KIRAN JEWELLERS", customer: 8, ...party, challan_number: "DC/2026-27/14", challan_date: "2026-11-18",
  note: "courier · AWB 7741 2208", lines: [{ ...line, state: "with_buyer", invoice: null, invoice_number: "", invoice_date: null, returned_on: null }],
  pieces: 1, with_buyer: 1, value: "136160.00", value_with_buyer: "136160.00", status: "open", due_date: "2027-05-18",
  created_by_name: "", created_at: "", updated_at: "",
};

const { net, phone } = vi.hoisted(() => ({ net: { refuse: null as unknown }, phone: { on: false } }));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => (net.refuse ? Promise.reject(net.refuse)
      : Promise.resolve({ data: url === "credit-notes/3/" ? NOTE : url === "delivery-challans/14/" ? CHALLAN : {} })),
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
const { firms, record } = vi.hoisted(() => ({
  firms: { items: [{ id: "1", name: "KIRAN JEWELLERS", gst_number: "08AAAPK1234L1Z5", address: "Bapu Bazaar, Udaipur" }], isLoading: false },
  record: { item: { id: "8", name: "SONA ORNAMENTS (record)", mobile_number: "9829012345" }, isLoading: false },
}));
vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => firms, useCustomer: () => record }));

const urls = new Map<string, PdfProps | undefined>();
let printed: Array<PdfProps | undefined> = [];
let saved: Array<{ name: string; props?: PdfProps }> = [];
let opened: string[] = [];

beforeEach(() => {
  urls.clear();
  printed = [];
  saved = [];
  opened = [];
  made.length = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => { const url = `blob:${urls.size + 1}`; urls.set(url, propsOf.get(blob)); return url; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(window, "open").mockImplementation((url?: string | URL) => {
    opened.push(String(url));
    if (String(url).startsWith("blob:")) printed.push(urls.get(String(url)));
    return { addEventListener: vi.fn() } as unknown as Window;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, props: urls.get(this.href) });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  net.refuse = null;
  phone.on = false;
});

function renderPrint(kind: "challan" | "credit_note") {
  const path = kind === "challan" ? "/billing/challan/:id/print" : "/billing/credit-note/:id/print";
  renderRoutes([{ path, element: <DocumentPrint kind={kind} /> }], [kind === "challan" ? "/billing/challan/14/print" : "/billing/credit-note/3/print"]);
  return screen.findByTitle(kind === "challan" ? "Delivery challan PDF Preview" : "Credit note PDF Preview");
}
const options = () => [...(screen.getByRole("combobox") as HTMLSelectElement).options].map((o) => o.textContent);

describe("a credit note's print", () => {
  it("passes the note as a bill, with the bill it is against and the reason", async () => {
    await renderPrint("credit_note");
    const props = made[0];
    expect(props.kind).toBe("credit_note");
    expect(props.meta).toEqual({ againstNumber: "208", againstDate: "2026-11-12", reason: "Goods returned" });
    expect(props.copies).toEqual(["original"]);
    expect(props.invoice).toEqual(expect.objectContaining({
      invoiceNumber: "CN/2026-27/3", invoice_date: "2026-11-20", total: 140245, roundedOff: 0.2, subtotal: 136160, totalIGST: 4084.8, placeOfSupply: "24",
    }));
    // The party as on the note, with the record's mobile to send to.
    expect(props.customer).toEqual(expect.objectContaining({ name: "Sona Ornaments", gst_number: "24AACFS5512M1Z8", mobile_number: "9829012345" }));
  });

  it("offers a credit note's two copies, and has Print, PDF, WhatsApp and Share", async () => {
    await renderPrint("credit_note");
    expect(options()).toEqual(["Original for recipient", "Duplicate for supplier", "Both"]);
    for (const name of [/Print/, /PDF/, /WhatsApp/, /Share/]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /WhatsApp/ }));
    expect(opened.at(-1)).toMatch(/^https:\/\/wa\.me\/919829012345\?text=Credit%20note%20CN%2F2026-27%2F3%20of%2020-11-2026/);
    expect(saved[0].name).toBe("Sona-Ornaments_CN-2026-27-3_KIRAN-JEWELLERS_2026-27.pdf");
  });
});

describe("a delivery challan's print", () => {
  it("passes the challan with its courier note, and offers its three copies", async () => {
    await renderPrint("challan");
    expect(made[0].kind).toBe("challan");
    expect(made[0].meta).toEqual({ note: "courier · AWB 7741 2208" });
    // Its value of goods: the lines' amounts, with no rounding (it is no bill).
    expect(made[0].invoice).toEqual(expect.objectContaining({ invoiceNumber: "DC/2026-27/14", total: 140244.8, roundedOff: 0 }));
    expect(options()).toEqual(["Original for consignee", "Duplicate for transporter", "Triplicate for consigner", "All three"]);
  });

  it("prints the copies picked, and downloads the Original", async () => {
    await renderPrint("challan");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "all" } });
    await waitFor(() => expect(screen.getByRole("button", { name: /Print/ })).toBeEnabled());
    await waitFor(() => expect(made.some((p) => p.copies?.length === 3)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /Print/ }));
    expect(printed.at(-1)?.copies).toEqual(["original", "duplicate", "triplicate"]);
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    expect(saved.at(-1)).toEqual({ name: "Sona-Ornaments_DC-2026-27-14_KIRAN-JEWELLERS_2026-27.pdf", props: expect.objectContaining({ copies: ["original"] }) });
  });
});

// R2-F16: any failed load said "not found", with no way on; the phone's preview of a note left out its bill.
describe("a print that doesn't load", () => {
  const renderAt = (kind: "challan" | "credit_note") => renderRoutes(
    [{ path: kind === "challan" ? "/billing/challan/:id/print" : "/billing/credit-note/:id/print", element: <DocumentPrint kind={kind} /> }],
    [kind === "challan" ? "/billing/challan/14/print" : "/billing/credit-note/3/print"]);

  it("says it couldn't load, in the server's words, with Back and Try again", async () => {
    net.refuse = { message: "Network Error" };
    renderAt("credit_note");
    const card = await screen.findByRole("alert");
    expect(card).toHaveTextContent("Couldn't load the credit note");
    expect(card).toHaveTextContent("Network Error");
    expect(card).not.toHaveTextContent(/not found/i);
    expect(screen.getByRole("link", { name: /Back/ })).toHaveAttribute("href", "/billing/credit-note/3");
    net.refuse = null;
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByTitle("Credit note PDF Preview")).toBeInTheDocument();
  });

  it("says not found when the server says so", async () => {
    net.refuse = { response: { status: 404, data: { detail: "No DeliveryChallan matches the given query." } } };
    renderAt("challan");
    expect(await screen.findByRole("alert")).toHaveTextContent("Delivery challan not found");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
  });
});

describe("a credit note on a phone", () => {
  it("shows the bill it is against in the preview", async () => {
    phone.on = true;
    renderRoutes([{ path: "/billing/credit-note/:id/print", element: <DocumentPrint kind="credit_note" /> }], ["/billing/credit-note/3/print"]);
    expect(await screen.findByText("Against invoice")).toBeInTheDocument();
    expect(screen.getByText("Against invoice").nextElementSibling).toHaveTextContent("208 dated 12 Nov 2026");
  });
});
