/**
 * Reading a supplier's bill on Inward Bills (P2-G4): every failure, a busy reader or an unreadable photo alike, said
 * "Couldn't auto-read this file" (A-29); and every line read was put in grams (A-15).
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";

const { created, extract, extractCapture, getCapture, toast } = vi.hoisted(() => ({
  created: { form: null as FormData | null },
  extract: vi.fn(),
  extractCapture: vi.fn(),
  getCapture: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: extractCapture, getCapture,
  createInwardBill: vi.fn(async (fd: FormData) => { created.form = fd; return { id: 9, invoice_number: "J-7" }; }),
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

const read = (over: object = {}) => ({
  supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1ZT", address: "", pan: "", mobile: "" },
  invoice_number: "J-7", invoice_date: "2026-09-02", tax_type: "cgst_sgst",
  line_items: [{ product_name: "Cut & Polished Diamonds", hsn_code: "710239", quantity: 1.5, rate: 50000,
                 gst_tax_rate: 0.0025, amount: 75187.5, unit: "ct" }],
  warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
  ...over,
});

function upload() {
  const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
}

beforeEach(() => {
  extract.mockReset();
  extractCapture.mockReset();
  getCapture.mockReset();
  toast.mockClear();
  created.form = null;
});

/** The one message every failed read gives (board 5), and its "Read again" pressed. */
async function readAgainFrom(description: string) {
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill", description })));
  // Nothing in the words the board retires.
  expect(toast.mock.calls.map(([t]) => t.title)).not.toContain("Extraction failed");
  expect(toast.mock.calls.map(([t]) => t.title)).not.toContain("Couldn't auto-read the photo");
  const { action } = toast.mock.calls.find(([t]) => t.title === "Couldn't read this bill")![0];
  render(action);
  fireEvent.click(screen.getByRole("button", { name: "Read again" }));
}

describe("reading a supplier's bill on Inward Bills", () => {
  it("says why a read failed, and reads it again when asked (A-29)", async () => {
    extract.mockResolvedValueOnce(read({ warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
                                         reason: "The bill reader is busy. Try again in a minute.", line_items: [] }))
      .mockResolvedValueOnce(read());
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Couldn't read this bill",
      description: "The bill reader is busy. Try again in a minute. Fill the details in by hand, or read it again." })));
    const { action } = toast.mock.calls.find(([t]) => t.title === "Couldn't read this bill")![0];
    render(action);
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(2));
    expect(await screen.findByDisplayValue("J-7")).toBeInTheDocument();
  });

  it("a reason that already says to fill it in by hand isn't followed by the same words again (review of P2-G4, S-5)", async () => {
    // It read "The bill couldn't be read. Try again, or fill it in by hand. Fill the details in by hand, or read it again."
    extract.mockResolvedValueOnce(read({ warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
                                         reason: "The bill couldn't be read. Try again, or fill it in by hand.", line_items: [] }));
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
      description: "The bill couldn't be read. Try again, or fill it in by hand." })));
    // The server didn't say a retry can't help: "Read again" is offered, as before.
    expect(toast.mock.calls.at(-1)![0].action).toBeTruthy();
  });

  it("a read the server says can't be helped by trying again offers no 'Read again' (review of P2-G4, S-5)", async () => {
    extract.mockResolvedValueOnce(read({ warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
                                         reason: "Today's free bill reads are used up. More in about 3 hours.", retry: false,
                                         line_items: [] }));
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
      description: "Today's free bill reads are used up. More in about 3 hours. Fill the details in by hand." })));
    expect(toast.mock.calls.at(-1)![0].action).toBeUndefined();
  });

  it("a refused upload says why in the same words; the same file would be refused again, so no 'Read again'", async () => {
    // A 400 said "Extraction failed" and the server's error, in red (A-29).
    extract.mockRejectedValueOnce({ response: { status: 400, data: {
      error: "This kind of file can't be read. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF." } } });
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
      description: "This kind of file can't be read. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF. Fill the details in by hand." })));
    expect(toast.mock.calls.at(-1)![0].action).toBeUndefined();
  });

  it("a server error says the bill couldn't be read, and reads the same file again when asked", async () => {
    extract.mockRejectedValueOnce({ response: { status: 500, data: "<!DOCTYPE html><title>Server Error</title>" } })
      .mockResolvedValueOnce(read());
    upload();
    await readAgainFrom("The bill couldn't be read. Fill the details in by hand, or read it again.");
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(2));
    expect(extract.mock.calls[1][0]).toBe(extract.mock.calls[0][0]);
    expect(await screen.findByDisplayValue("J-7")).toBeInTheDocument();
  });

  it("a viewer's refusal says so in plain words, with nothing to try again (review of P2-G4, S-6)", async () => {
    // It said "Upload a PDF, JPEG, PNG, or HEIC." to a viewer, as the server's "You do not have permission…" would.
    extract.mockRejectedValueOnce({ response: { status: 403, data: { detail: "You do not have permission to perform this action." } } });
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
      description: "You can view bills but not import them." })));
    expect(toast.mock.calls.at(-1)![0].action).toBeUndefined();
  });

  it("no answer at all says the bill reader couldn't be reached, and reads it again when asked (review of P2-G4, S-6)", async () => {
    extract.mockRejectedValueOnce(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" })).mockResolvedValueOnce(read());
    upload();
    await readAgainFrom("The bill reader couldn't be reached: check the internet connection. Fill the details in by hand, "
      + "or read it again.");
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(2));
  });

  it("the app giving up waiting says the bill reader didn't answer in time (review of P2-G4, S-6)", async () => {
    extract.mockRejectedValueOnce(Object.assign(new Error("timeout of 60000ms exceeded"), { code: "ECONNABORTED" }));
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
      description: "The bill reader didn't answer in time. Try again in a minute. Fill the details in by hand, or read it again." })));
    expect(toast.mock.calls.at(-1)![0].action).toBeTruthy();
  });

  it("a 502 or 504 from the server in front says the bill reader didn't answer in time (review of P2-G4, S-7)", async () => {
    // nginx answers 504 at 95 s, before the app's own time-out: it read as "The bill couldn't be read."
    for (const status of [504, 502]) {
      toast.mockClear();
      extract.mockRejectedValueOnce({ response: { status, data: `<html><head><title>${status} Gateway</title></head></html>` } });
      cleanup();
      upload();
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
        description: "The bill reader didn't answer in time. Try again in a minute. Fill the details in by hand, or read it again." })));
      expect(toast.mock.calls.at(-1)![0].action).toBeTruthy();
    }
  });

  it("a capture that can't be read says why in the same words, and reads it again when asked", async () => {
    getCapture.mockResolvedValue({ id: 5, status: "new", business: 1, business_name: "KIRAN GOLD HOUSE", supplier_hint: "",
      note: "", image_url: "/media/captures/5.jpg", invoice: null, created_at: "2026-10-02T10:00:00Z" });
    // A 500's page, no words of the server's: the server's own fallback.
    extractCapture.mockRejectedValueOnce({ response: { status: 500, data: "<!DOCTYPE html><title>Server Error</title>" } })
      .mockResolvedValueOnce(read());
    render(<MemoryRouter initialEntries={["/billing/inward-bills/add?capture=5"]}><InwardBillAdd /></MemoryRouter>);
    await readAgainFrom("The bill couldn't be read. Fill the details in by hand, or read it again.");
    // The form is open for typing all the same, its photo still to be attached.
    expect(screen.getByText("Supplier name")).toBeInTheDocument();
    await waitFor(() => expect(extractCapture).toHaveBeenCalledTimes(2));
    expect(extractCapture.mock.calls[1]).toEqual(["5", "1"]);
    expect(await screen.findByDisplayValue("J-7")).toBeInTheDocument();
  });

  it("the same file picked twice reads twice (review of P2-G4, I-2)", async () => {
    // A browser's file box sends no change when it still holds the file picked: emptied after each pick, as AI import's
    // is (A-35), the same photo picked again after "busy" is read again.
    extract.mockResolvedValue(read({ warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
                                     reason: "The bill reader is busy. Try again in a minute.", line_items: [] }));
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
    const box = container.querySelector('input[type="file"]') as HTMLInputElement;
    let holds = "";
    Object.defineProperty(box, "value", { configurable: true, get: () => holds, set: (v: string) => { holds = v; } });
    const pick = (file: File) => {
      if (holds === file.name) return; // no change event: the box holds it already
      holds = file.name;
      fireEvent.change(box, { target: { files: [file] } });
    };
    const photo = new File(["jpeg"], "bill.jpg", { type: "image/jpeg" });
    pick(photo);
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(1));
    pick(photo);
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(2));
    expect(holds).toBe("");
  });

  it("keeps a line's unit as read, not grams (A-15)", async () => {
    extract.mockResolvedValueOnce(read());
    upload();
    await screen.findByDisplayValue("J-7");
    fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));
    await waitFor(() => expect(created.form).not.toBeNull());
    expect(JSON.parse(String(created.form!.get("lines")))[0].unit).toBe("ct");
  });
});

describe("a capture's read and the file box (review of P2-G4, M-8: W20, W23)", () => {
  it("reads a capture again from its 'Read again' after a read that failed (A-29)", async () => {
    // Its twin, the upload's, is tested above; a capture has no file box to pick it from again.
    const hooks = await import("@/hooks/useInwardBills");
    vi.mocked(hooks.getCapture).mockResolvedValue({ id: 5, status: "new", business: 1, business_name: "KIRAN GOLD HOUSE",
      supplier_hint: "", note: "", image_url: "/media/captures/5.jpg", invoice: null, created_at: "2026-10-02T10:00:00Z" });
    const failed = read({ warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
                          reason: "The bill reader is busy. Try again in a minute.", line_items: [] });
    vi.mocked(hooks.extractInwardCapture)
      .mockResolvedValueOnce(failed as Awaited<ReturnType<typeof hooks.extractInwardCapture>>)
      .mockResolvedValueOnce(read() as Awaited<ReturnType<typeof hooks.extractInwardCapture>>);
    render(<MemoryRouter initialEntries={["/billing/inward-bills/add?capture=5"]}><InwardBillAdd /></MemoryRouter>);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill" })));
    const { action } = toast.mock.calls.find(([t]) => t.title === "Couldn't read this bill")![0];
    render(action);
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(hooks.extractInwardCapture).toHaveBeenCalledTimes(2));
    expect(await screen.findByDisplayValue("J-7")).toBeInTheDocument();
  });

  it("reads a photo once when it is picked again while it is being read: the box is off meanwhile (R2-M3)", async () => {
    extract.mockImplementation(() => new Promise(() => {}));
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
    const box = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(box, { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(1));
    expect(box).toBeDisabled();
  });

  it("refuses a file over 20 MB before uploading it, in the words it gives the server's front's 413 (R2-S5)", async () => {
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
    const big = new File(["pdf"], "scan.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [big] } });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
      description: "This file is too big: the most is 20 MB. Fill the details in by hand." })));
    expect(extract).not.toHaveBeenCalled();
    expect(toast.mock.calls.at(-1)![0].action).toBeUndefined();
    // Nor kept to be sent on Save.
    expect(screen.getByText("Choose a file…")).toBeInTheDocument();
  });

  it("says nginx's 413 for a file too big in those words, not that the bill couldn't be read (R2-S5)", async () => {
    extract.mockRejectedValueOnce({ response: { status: 413, data: "<html><h1>413 Request Entity Too Large</h1></html>" } });
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill",
      description: "This file is too big: the most is 20 MB. Fill the details in by hand." })));
    expect(toast.mock.calls.at(-1)![0].action).toBeUndefined();
  });

  it("fills Payment with the mode read off the bill, as AI import books it (R2-I2, A-30's twin)", async () => {
    // A bill with "Cash" circled was saved "Not recorded" here and booked cash through AI import.
    const payment = () => screen.getByRole("option", { name: "— Not recorded" }).closest("select") as HTMLSelectElement;
    for (const mode of ["cash", "bank", "credit", "mixed"]) {
      extract.mockResolvedValueOnce(read({ payment_mode: mode }));
      upload();
      await screen.findByDisplayValue("J-7");
      expect(payment().value).toBe(mode);
      cleanup();
    }
  });

  it("leaves Payment as it is when the read gives no mode, or one it doesn't offer (R2-I2)", async () => {
    const payment = () => screen.getByRole("option", { name: "— Not recorded" }).closest("select") as HTMLSelectElement;
    extract.mockResolvedValueOnce(read({ payment_mode: "" })).mockResolvedValueOnce(read({ payment_mode: "upi" }))
      .mockResolvedValueOnce(read()).mockResolvedValueOnce(read({ payment_mode: "cash" }));
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
    fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
    fireEvent.change(payment(), { target: { value: "credit" } });
    // Picked by hand, it stays through any read, one marking another mode too (re-check RC2-3).
    for (const name of ["none.jpg", "upi.jpg", "unsaid.jpg", "cash.jpg"]) {
      fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(["jpeg"], name, { type: "image/jpeg" })] } });
      await waitFor(() => expect(extract.mock.calls.map(([f]) => f.name)).toContain(name));
      await screen.findByDisplayValue("J-7");
      expect(payment().value).toBe("credit");
    }
  });

  it("a second photo read replaces the first read's mode, blank when its bill marks none (re-check RC2-3)", async () => {
    // The wrong photo first, OTHER TRADERS' cash bill; then the right one, JAIPUR BULLION's B-7, a credit purchase
    // marking no mode: everything else was B-7's, Payment still the first bill's "Cash", and B-7 saved as a cash
    // purchase.
    const payment = () => screen.getByRole("option", { name: "— Not recorded" }).closest("select") as HTMLSelectElement;
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
    const pick = (name: string) => fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], name, { type: "image/jpeg" })] } });
    extract.mockResolvedValueOnce(read({ invoice_number: "A-1", payment_mode: "cash",
      supplier: { name: "OTHER TRADERS", gstin: "08AAACO1111A1Z5", address: "", pan: "", mobile: "" } }));
    pick("wrong.jpg");
    await screen.findByDisplayValue("A-1");
    expect(payment().value).toBe("cash");
    extract.mockResolvedValueOnce(read({ invoice_number: "B-7", payment_mode: "bank" }));
    pick("bank.jpg");
    await screen.findByDisplayValue("B-7");
    expect(payment().value).toBe("bank");
    extract.mockResolvedValueOnce(read({ invoice_number: "B-7", payment_mode: "" }));
    pick("right.jpg");
    await waitFor(() => expect(payment().value).toBe(""));
    fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));
    await waitFor(() => expect(created.form).not.toBeNull());
    expect([created.form!.get("invoice_number"), created.form!.get("payment_mode")]).toEqual(["B-7", ""]);
  });

  it("a failed read after a read's mode leaves Payment blank, as it leaves the rest of the form (re-check RC2-3)", async () => {
    const payment = () => screen.getByRole("option", { name: "— Not recorded" }).closest("select") as HTMLSelectElement;
    extract.mockResolvedValueOnce(read({ payment_mode: "bank" }));
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
    const input = container.querySelector('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["jpeg"], "a.jpg", { type: "image/jpeg" })] } });
    await screen.findByDisplayValue("J-7");
    expect(payment().value).toBe("bank");
    extract.mockResolvedValueOnce(read({ invoice_number: "", line_items: [], payment_mode: undefined,
      supplier: { name: "", gstin: "", address: "", pan: "", mobile: "" }, reason: "The bill reader is busy. Try again in a minute.",
      warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true } }));
    fireEvent.change(input, { target: { files: [new File(["jpeg"], "b.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill" })));
    expect(screen.queryByDisplayValue("J-7")).toBeNull();
    expect(payment().value).toBe("");
  });

  it("offers WebP photos in its file box, as the server reads them (A-33)", () => {
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    expect(container.querySelector('input[type="file"]')!.getAttribute("accept")).toContain("image/webp");
  });
});
