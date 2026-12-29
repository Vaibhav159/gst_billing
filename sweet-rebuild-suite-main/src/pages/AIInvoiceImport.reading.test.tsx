/**
 * Reading bills on the AI import page (P2-G4): one photo dropped twice was read twice, and a removed one couldn't be
 * picked again (A-35); PDFs and WebP were refused, and a bill on file was found only at Create (A-33); a bill with no
 * date was booked today (A-18); a viewer read "Request failed with status code 403" (A-20).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AIInvoiceImport from "./AIInvoiceImport";

const { data, server, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [], refetch: () => {}, error: null },
    products: { items: [] },
  },
  server: { post: (() => Promise.resolve({})) as (url: string, body?: unknown) => Promise<unknown>, posts: [] as string[] },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => data.businesses, useCustomers: () => data.customers, useProducts: () => data.products,
}));
vi.mock("@/utils/api", () => ({ default: { post: (url: string, body?: unknown) => { server.posts.push(url); return server.post(url, body); } } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
// Many bills are one table on a wider screen (board 3): a test of many cards renders a phone's (board 2).
const phone = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

const reading = (over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
  data: {
    data: {
      buyer_gst_number: "08AAGPL3375F1ZO", buyer_name: "KIRAN GOLD HOUSE", seller_gst_number: "08BBBBB0000B1ZT",
      seller_name: "JAIPUR BULLION", invoice_number: "J-28", invoice_date: "2026-09-14", invoice_date_as_read: "",
      customer_name: "JAIPUR BULLION", customer_address: "", customer_gst_number: "08BBBBB0000B1ZT",
      customer_pan_number: "", customer_mobile_number: "",
      line_items: [{ product_name: "Gold Bar", quantity: 10, rate: 21000, hsn_code: "710813", gst_tax_rate: 0.03, amount: 216300 }],
      total_amount: 216300, cgst_total: 3150, sgst_total: 3150, igst_total: 0, ...over,
    },
    matched_business: { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
    detected_type: "inward", key_index: null, key_total: null, already_on_file: null, ...top,
  },
});

beforeEach(() => {
  toast.mockClear();
  phone.on = false;
  server.posts = [];
  server.post = () => Promise.resolve(reading());
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

function page() {
  const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  return { container, drop: (...files: File[]) => fireEvent.change(input, { target: { files } }), input };
}
const photo = (name = "bill.jpg", type = "image/jpeg") => new File(["jpeg"], name, { type, lastModified: 1 });
const reads = () => server.posts.filter((url) => url === "ai/invoice/process/").length;

describe("reading bills on the AI import page", () => {
  it("reads one photo once, and lets a removed one be picked again (A-35)", async () => {
    const { drop, input } = page();
    // The box is cleared after each pick, or the browser sends no change for the same file again: jsdom always
    // sends one, so the clearing itself is what's checked.
    const cleared = vi.fn();
    Object.defineProperty(input, "value", { configurable: true, get: () => "", set: cleared });
    drop(photo(), photo());
    expect(await screen.findAllByRole("button", { name: /^Create purchase/ })).toHaveLength(1);
    expect(screen.getAllByText("bill.jpg")).toHaveLength(1);
    expect(reads()).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "bill.jpg: already in the list" }));
    expect(cleared).toHaveBeenCalledWith("");
    fireEvent.click(screen.getByTitle("Remove"));
    await waitFor(() => expect(screen.queryByText("bill.jpg")).not.toBeInTheDocument());
    drop(photo());
    expect(await screen.findByText("bill.jpg")).toBeInTheDocument();
  });

  it("takes a PDF and a WebP photo, the PDF's card showing a PDF where the photo would be (A-33)", async () => {
    phone.on = true;
    const { drop, container } = page();
    // By its type with no extension (a share from a phone), and by its extension with no type (Safari).
    drop(photo("scan", "application/pdf"), photo("bill.webp", ""));
    expect(await screen.findByRole("button", { name: /Create All 2/ })).toBeInTheDocument();
    // The PDF's card has no picture to break; the photo's has one.
    expect(screen.getByLabelText("A PDF").closest(".elevated-card")!.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelectorAll("img").length).toBeGreaterThan(0);
  });

  it("says a bill is on file once it is read, linking to it (A-33)", async () => {
    server.post = () => Promise.resolve(reading({}, { already_on_file: { id: 454, message: "Bill J-28 of 14-09-2026 is already on file." } }));
    page().drop(photo());
    expect(await screen.findByText("Bill J-28 of 14-09-2026 is already on file.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View/ })).toHaveAttribute("href", "/billing/invoice/454");
    // Still to review: a misread number on file is another bill, and its own Create decides (review of P2-G5a, I-1).
    expect(screen.getByRole("button", { name: "Review" })).toBeInTheDocument();
    expect(screen.queryByText("Already Exists")).toBeNull();
  });

  it("asks for the bill's date before Create, showing what was read (A-18)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ invoice_date: "", invoice_date_as_read: "15th of Sept" }) : { data: { invoice_id: 77 } });
    page().drop(photo());
    expect(await screen.findByText("Read as: 15th of Sept")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    expect(await screen.findByText("Type the bill's date.")).toBeInTheDocument();
    expect(server.posts.filter((url) => url !== "ai/invoice/process/")).toEqual([]);
  });

  it("tells a viewer plainly that bills can't be imported by them (A-20)", async () => {
    server.post = () => Promise.reject({ response: { status: 403, data: { detail: "You do not have permission to perform this action." } } });
    page().drop(photo());
    expect(await screen.findByText("You can view bills but not import them.")).toBeInTheDocument();
  });
});

describe("what a failed read says on the AI import page", () => {
  const LATE = "The bill reader didn't answer in time. Try again in a minute.";
  const failed = (rejection: unknown) => {
    server.post = () => Promise.reject(rejection);
    page().drop(photo());
  };

  it("reads the server in front giving up at 95 s as the reader not answering in time (review of P2-G4, S-7)", async () => {
    // nginx's own 504 (or a 502), its page HTML: it read "The bill couldn't be read", as if trying again couldn't help.
    for (const status of [504, 502]) {
      failed({ response: { status, data: "<html><body><h1>504 Gateway Time-out</h1></body></html>" } });
      expect(await screen.findByText(LATE)).toBeInTheDocument();
      fireEvent.click(screen.getByTitle("Remove"));
      await waitFor(() => expect(screen.queryByText("bill.jpg")).not.toBeInTheDocument());
    }
  });

  // The rules below were held by no test (review of P2-G4, M-8: W03, W02).
  it("says the server's own words for why (A-20)", async () => {
    failed({ response: { status: 400, data: { error: "Today's free bill reads are used up. More in about 3 hours." } } });
    expect(await screen.findByText("Today's free bill reads are used up. More in about 3 hours.")).toBeInTheDocument();
  });

  it("a read failing with no words of the server's names where to fill the bill in (review R4's S-8)", async () => {
    // "…or fill it in by hand" named no place: the card has no form for a bill not read.
    failed({ response: { status: 500, data: "<html>Server Error</html>" } });
    expect(await screen.findByText("The bill couldn't be read. Try again, or enter it by hand: a purchase on Add Inward Bill, a sale on New Invoice."))
      .toBeInTheDocument();
  });

  it("reads the page giving up after 120 s as the reader not answering in time (A-20)", async () => {
    failed({ code: "ECONNABORTED", message: "timeout of 120000ms exceeded" });
    expect(await screen.findByText(LATE)).toBeInTheDocument();
  });
});

describe("a PDF too big to read is refused before it is uploaded (R2-S5)", () => {
  it("refuses a PDF over 14 MB at the drop, and takes a photo of that size", async () => {
    // Uploaded whole first, the server then refused it: "This PDF is too big to read".
    const sized = (file: File, mb: number) => Object.defineProperty(file, "size", { value: mb * 1024 * 1024 });
    const { drop } = page();
    drop(sized(photo("scan.pdf", "application/pdf"), 15));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 file rejected", description: "scan.pdf: 15.0MB > 14MB cap for a PDF" }));
    expect(screen.queryByText("scan.pdf")).toBeNull();
    drop(sized(photo("big.jpg"), 15));
    await waitFor(() => expect(reads()).toBe(1));
  });
});

describe("one file is added once (A-35; review of P2-G4, M-8: W04, W06)", () => {
  it("skips a file already on a card when it is dropped again", async () => {
    const { drop } = page();
    drop(photo());
    expect(await screen.findByText("bill.jpg")).toBeInTheDocument();
    drop(photo());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "bill.jpg: already in the list" })));
    expect(screen.getAllByText("bill.jpg")).toHaveLength(1);
    expect(reads()).toBe(1);
  });

  it("takes two photos of one name and size taken at different times as two", async () => {
    const later = new File(["jpeg"], "bill.jpg", { type: "image/jpeg", lastModified: 2 });
    page().drop(photo(), later);
    await waitFor(() => expect(screen.getAllByText("bill.jpg")).toHaveLength(2));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ description: "bill.jpg: already in the list" }));
  });
});

describe("the other halves of the page's rules (review of P2-G4, M-8: W09, W12, W17)", () => {
  it("takes a PDF known by its name alone and a WebP photo by its type alone (A-33)", async () => {
    phone.on = true;
    const { drop } = page();
    // A PDF whose browser gave no type, and a phone's WebP share with no extension.
    drop(photo("bill.pdf", ""), photo("IMG_2041", "image/webp"));
    expect(await screen.findByRole("button", { name: /Create All 2/ })).toBeInTheDocument();
    expect(screen.getByLabelText("A PDF")).toBeInTheDocument();
    expect(screen.getByText("IMG_2041")).toBeInTheDocument();
  });

  it("lets a bill read as on file be removed from the list (A-33)", async () => {
    server.post = () => Promise.resolve(reading({}, { already_on_file: { id: 454, message: "Bill J-28 of 14-09-2026 is already on file." } }));
    page().drop(photo());
    expect(await screen.findByText("Bill J-28 of 14-09-2026 is already on file.")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Remove"));
    await waitFor(() => expect(screen.queryByText("bill.jpg")).not.toBeInTheDocument());
  });
});
