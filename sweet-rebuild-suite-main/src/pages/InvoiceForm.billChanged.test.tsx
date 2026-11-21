/**
 * One bill edited in two tabs, or on two devices (W-5, the breaker walkthrough): both saves said "Invoice Updated",
 * and the second took the bill whole, the first change lost. The edit now sends the version it loaded, the bill's
 * updated_at; the server refuses a bill changed since with a 409, and the form says so in the server's words, keeps
 * what was typed, and offers Reload.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { update, get, onFile } = vi.hoisted(() => {
  const line = {
    id: 7, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.000",
    rate: "6500.000", amount: "66950.000", cgst: "975.000", sgst: "975.000", igst: "0.000", unit: "gms",
  };
  // The bill as the server holds it; a test changes it as another tab's save would.
  const onFile = {
    bill: {
      id: 9, business: 1, customer: 5, invoice_number: "W5-1", invoice_date: "2026-11-21", type_of_invoice: "outward",
      payment_mode: "bank", is_igst_applicable: false, customer_name: "LOCAL BUYER", business_name: "KIRAN GOLD HOUSE",
      updated_at: "2026-11-21T15:40:00.000001+05:30", line_items: [line],
    } as Record<string, unknown>,
    line,
  };
  return {
    onFile,
    update: vi.fn(),
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/9/") ? structuredClone(onFile.bill)
      : url.startsWith("invoices/check_duplicate") ? { exists: false } : [] })),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", address: "Udaipur", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));

const WORDS = "This bill was changed since you opened it (by Kiran at 3:42 pm, 21 Nov). Reload it to see the change; "
  + "your edits are still on this form.";
const refused = { response: { status: 409, data: { error: "bill_changed", detail: WORDS } } };

const rateBox = () => screen.getByRole("textbox", { name: "Rate, line 1" });
async function openAndRetype(rate: string) {
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
  await waitFor(() => expect(screen.getByDisplayValue("W5-1")).toBeInTheDocument());
  fireEvent.change(rateBox(), { target: { value: rate } });
}
async function save() {
  fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
}

beforeEach(() => {
  update.mockReset();
  onFile.bill = { ...onFile.bill, updated_at: "2026-11-21T15:40:00.000001+05:30", line_items: [onFile.line] };
});

describe("InvoiceForm, a bill changed since it was opened (W-5)", () => {
  it("sends the version it loaded with the save", async () => {
    update.mockResolvedValue(undefined);
    await openAndRetype("6600");
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).toBe("9");
    expect(update.mock.calls[0][2]).toBe("2026-11-21T15:40:00.000001+05:30");
  });

  it("says the server's words on the form, keeps what was typed, and Reload brings the bill as saved", async () => {
    update.mockRejectedValueOnce(refused);
    await openAndRetype("6600");
    await save();
    // Said on the review, where Confirm was pressed, and on the form after Go back, until Reload.
    const sheet = screen.getByRole("dialog", { name: "Review invoice before saving" });
    expect(await within(sheet).findByRole("alert", { name: "Bill changed since you opened it" })).toHaveTextContent(WORDS);
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Go back" })[0]);
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    const note = screen.getByRole("alert", { name: "Bill changed since you opened it" });
    expect(note).toHaveTextContent(WORDS);
    expect(rateBox()).toHaveValue("6600");

    // Another tab saved 6,700 meanwhile: Reload shows it, with its version.
    onFile.bill = { ...onFile.bill, updated_at: "2026-11-21T15:42:10.500000+05:30", line_items: [{ ...onFile.line, rate: "6700.000" }] };
    fireEvent.click(within(note).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(rateBox()).toHaveValue("6700"));
    expect(screen.queryByRole("alert", { name: "Bill changed since you opened it" })).toBeNull();

    update.mockResolvedValue(undefined);
    fireEvent.change(rateBox(), { target: { value: "6800" } });
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1][2]).toBe("2026-11-21T15:42:10.500000+05:30");
  });
});

describe("InvoiceForm, an edit's save never answered (review R1-4, W-7)", () => {
  // The edit had no time limit and no words for it: "Saving…" stayed for good, with Go back and Escape off, and a
  // refresh lost the change, as an edit keeps no copy on the device.
  const NO_ANSWER = "No answer from the server yet. The change may already be saved.";
  const unheard = { code: "ECONNABORTED", message: "timeout of 45000ms exceeded" };

  for (const [what, err] of [["no answer in the time limit", unheard], ["the server's own failure (502)", { response: { status: 502, data: "" } }]] as const) {
    it(`says the change may be saved after ${what}, with Reload, and keeps what was typed`, async () => {
      update.mockRejectedValueOnce(err);
      await openAndRetype("6600");
      await save();
      const sheet = screen.getByRole("dialog", { name: "Review invoice before saving" });
      const said = await within(sheet).findByRole("alert", { name: "No answer from the server" });
      expect(said).toHaveTextContent(NO_ANSWER);
      expect(within(said).getByRole("button", { name: "Reload" })).toBeInTheDocument();
      // Not "Update Failed": the change may be on file.
      expect(within(sheet).getByRole("button", { name: /Confirm & Save/ })).toBeEnabled();
      // Escape works again, and the words stay on the form, the typing with them.
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull());
      expect(screen.getByRole("alert", { name: "No answer from the server" })).toHaveTextContent(NO_ANSWER);
      expect(rateBox()).toHaveValue("6600");
    });
  }

  it("lets Go back close the review, and a resend goes with the version opened, so a saved change gets W-5's 409", async () => {
    update.mockRejectedValueOnce(unheard);
    await openAndRetype("6600");
    await save();
    const sheet = screen.getByRole("dialog", { name: "Review invoice before saving" });
    await within(sheet).findByRole("alert", { name: "No answer from the server" });
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Go back" })[0]);
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();

    // The first had gone in: the server refuses the resend in its words, which name the change.
    update.mockRejectedValueOnce(refused);
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1][2]).toBe("2026-11-21T15:40:00.000001+05:30");
    const note = await within(screen.getByRole("dialog", { name: "Review invoice before saving" }))
      .findByRole("alert", { name: "Bill changed since you opened it" });
    expect(note).toHaveTextContent(WORDS);
    expect(screen.queryByText(NO_ANSWER)).toBeNull();
  });

  it("drops the words once a resend is answered", async () => {
    update.mockRejectedValueOnce(unheard);
    await openAndRetype("6600");
    await save();
    await within(screen.getByRole("dialog", { name: "Review invoice before saving" })).findByRole("alert", { name: "No answer from the server" });
    // Refused in words of its own, nothing saved: the first send's missing answer is no longer the news.
    update.mockRejectedValueOnce({ response: { status: 400, data: { error: "This month is marked filed." } } });
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: /Confirm & Save/ })).toBeEnabled());
    expect(screen.queryByText(NO_ANSWER)).toBeNull();
    expect(rateBox()).toHaveValue("6600");
  });

  it("brings the bill as saved with Reload", async () => {
    update.mockRejectedValueOnce(unheard);
    await openAndRetype("6600");
    await save();
    const said = await within(screen.getByRole("dialog", { name: "Review invoice before saving" }))
      .findByRole("alert", { name: "No answer from the server" });
    onFile.bill = { ...onFile.bill, updated_at: "2026-11-21T15:41:00.000000+05:30", line_items: [{ ...onFile.line, rate: "6600.000" }] };
    fireEvent.click(within(said).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.queryByRole("alert", { name: "No answer from the server" })).toBeNull());
    await waitFor(() => expect(rateBox()).toHaveValue("6600"));
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
  });
});
