/**
 * The Backup page's export panel (UX1).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
const { pages } = vi.hoisted(() => ({ pages: [] as string[] }));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  fetchAllPages: (url: string) => {
    pages.push(url);
    // IGST stored on a bill the party now calls local.
    if (url.startsWith("customers/")) return Promise.resolve([{ id: 3, name: '=HYPERLINK("https://x.example","Open")', state_name: "RAJASTHAN" }]);
    return Promise.resolve(url.startsWith("invoices/") ? [{
      // Rs 10,000.39 + 300.01 of lines, billed Rs 10,300.
      id: 9, invoice_number: "31", invoice_date: "2026-07-15", type_of_invoice: "outward", total_amount: "10300.00", round_off: "-0.400",
      is_igst_applicable: false, line_items: [{ id: 1, product_name: "Silver", quantity: "1", rate: "10000.39", amount: "10300.40", cgst: "0", sgst: "0", igst: "300.01", gst_tax_rate: "0.03" }],
    }] : []);
  },
}));

import DataExportPanel from "./DataExportPanel";

const props = {
  onFile: { businesses: 3, customers: 35, products: 10, invoices: 435, inwardBills: 110 },
  invoiceScope: { query: "page_size=200&start_date=2026-04-01&end_date=2027-03-31", label: "FY 2026-27", count: 149 },
};

describe("DataExportPanel (UX1)", () => {
  it("names each export's scope and count", () => {
    render(<DataExportPanel {...props} onFullBackup={vi.fn()} />);
    expect(screen.getByRole("button", { name: "All Data · all years (483)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invoices · FY 2026-27 (149)" })).toBeInTheDocument();
  });

  it("gives a long scope its own line, in a button that grows (M4)", () => {
    const long = { query: "", label: "KIRAN GOLD HOUSE (SANDBOX) · 01 Apr 2026 – 30 Jun 2026 · purchases", count: 1234 };
    render(<DataExportPanel {...props} invoiceScope={long} onFullBackup={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Invoices ·/ }));
    const button = screen.getByRole("button", { name: /^Export Invoices/ });
    expect(button).toHaveClass("!h-auto");
    expect(within(button).getByText(`${long.label} · 1,234`)).toBeInTheDocument();
  });

  it("says Exported only when the full backup was saved", async () => {
    const onFullBackup = vi.fn().mockResolvedValue(false); // the page toasted "Export Failed"
    render(<DataExportPanel {...props} onFullBackup={onFullBackup} />);
    fireEvent.click(screen.getByRole("button", { name: /^JSON/ }));
    fireEvent.click(screen.getByRole("button", { name: /Download Full Backup/ }));
    await waitFor(() => expect(onFullBackup).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: /Download Full Backup/ })).toBeEnabled());
    expect(screen.queryByText("Exported!")).toBeNull();
  });

  it("starts one backup at a time", async () => {
    let finish: (saved: boolean) => void = () => {};
    const onFullBackup = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    render(<DataExportPanel {...props} onFullBackup={onFullBackup} />);
    fireEvent.click(screen.getByRole("button", { name: /^JSON/ }));
    const download = screen.getByRole("button", { name: /Download Full Backup/ });
    fireEvent.click(download);
    fireEvent.click(screen.getByRole("button", { name: /Exporting|Download Full Backup/ }));
    expect(onFullBackup).toHaveBeenCalledTimes(1);
    finish(true);
    expect(await screen.findByText("Exported!")).toBeInTheDocument();
  });
});

describe("DataExportPanel's invoices (B-39)", () => {
  it("say the GST type each bill stores", async () => {
    const saved: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return "blob:1"; }) as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<DataExportPanel {...props} onFullBackup={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Invoices ·/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Export Invoices/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(pages[0]).toContain("include_items=true");
    const csv = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(saved[0]);
    });
    expect(csv.split("\n")[1]).toContain("IGST");
    expect(csv.split("\n")[1]).not.toContain("CGST/SGST");
    // A total is its subtotal, tax and round-off: without the round-off no row added up (review of G8, M3).
    expect(csv.split("\n")[0]).toContain("Subtotal,Total Tax,Round Off,Total");
    expect(csv.split("\n")[1]).toContain("10000.39,300.01,-0.4,10300");
  });
});

describe("DataExportPanel's all-data export (B-39)", () => {
  it("asks for the bills with their lines", async () => {
    URL.createObjectURL = vi.fn(() => "blob:1") as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    pages.length = 0;
    render(<DataExportPanel {...props} onFullBackup={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Export All Data/ }));
    await waitFor(() => expect(pages.some((url) => url.startsWith("invoices/"))).toBe(true));
    expect(pages.find((url) => url.startsWith("invoices/"))).toContain("include_items=true");
  });
});

describe("DataExportPanel's CSV (B-43, review of G7)", () => {
  it("runs no formula in a spreadsheet, and is marked UTF-8", async () => {
    const saved: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return "blob:1"; }) as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<DataExportPanel {...props} onFullBackup={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Customers/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Export customers/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const bytes = new Uint8Array(await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(saved[0]);
    }));
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toContain(`"'=HYPERLINK(""https://x.example"",""Open"")"`);
  });
});
