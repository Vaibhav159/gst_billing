/**
 * Saved drafts (brief A §3): a new bill's Save draft keeps the whole form on the server for anyone in the shop, by the
 * button only, never on a timer. Opening one fills the form as a local restore does and says who saved it; saving it
 * again sends the version opened (a 409 when someone else saved meanwhile); Create sends the draft so the server
 * removes it with the bill, and stops when it is gone. Editors and admins only, new bills only.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";
import { deviceCopy } from "@/test/deviceCopies";

const { get, post, patch, create, toast, perm, phone, drafts } = vi.hoisted(() => {
  const drafts: Record<string, unknown> = {};
  return {
    drafts,
    perm: { canCreate: true },
    phone: { on: false },
    toast: vi.fn(),
    create: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    get: vi.fn((url: string) => {
      const path = url.split("?")[0];
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/22" } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      const draft = path.match(/^bill-drafts\/(\d+)\/$/);
      if (draft && !drafts[draft[1]]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      if (draft) return Promise.resolve({ data: drafts[draft[1]] });
      return Promise.resolve({ data: [] });
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch, put: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  get.mockClear();
  post.mockReset();
  patch.mockReset();
  create.mockReset();
  toast.mockClear();
  perm.canCreate = true;
  phone.on = false;
});

const line = {
  _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms",
};
// Kiran's draft, saved at 3:40 pm IST on 18 Nov with the number the form suggested then.
drafts["3"] = {
  id: 3, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "",
  invoice_date: "2026-11-16", total: "61800.00", version: 2, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z",
  data: {
    form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/9", date: "2026-11-16", type: "OUTWARD", paymentMode: "cash", isIGST: false, placeOfSupply: "08" },
    items: [line], numberTyped: false,
  },
};
// Raju's, with the paper bill's number typed.
drafts["4"] = {
  ...(drafts["3"] as object), id: 4, version: 1, updated_by_name: "Raju", invoice_number: "214",
  data: { form: { businessId: "1", customerId: "5", invoiceNumber: "214", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" }, items: [line], numberTyped: true },
};

const renderNew = (entry = "/billing/invoice/add") => renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, entry);
const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const saveDraftButton = () => screen.getByRole("button", { name: "Save draft" });

async function fillBill() {
  await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
  fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.click(screen.getByText("LOCAL BUYER"));
  fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(screen.getByText("Gold Ornaments 22K"));
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
}

describe("Save draft on a new bill", () => {
  it("sits below Create, and keeps the whole form on the server", async () => {
    post.mockResolvedValue({ data: { id: 8 } });
    renderNew();
    await fillBill();
    fireEvent.change(numberBox(), { target: { value: "214" } });
    const createButton = screen.getAllByRole("button", { name: /Create Invoice/ })[0];
    expect(createButton.compareDocumentPosition(saveDraftButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText("Landed on /billing/invoice/list?tab=drafts")).toBeInTheDocument();
    // With the bill's key (W-9) and the bills' time limit (W-7).
    expect(post).toHaveBeenCalledWith("bill-drafts/", {
      business: 1, customer: 5, label: "LOCAL BUYER", invoice_number: "214", invoice_date: expect.any(String), total: "61800.00",
      data: {
        form: expect.objectContaining({ businessId: "1", customerId: "5", invoiceNumber: "214" }),
        items: [expect.objectContaining({ productName: "Gold Ornaments 22K", qty: "10", rate: "6000" })],
        numberTyped: true,
      },
      intent_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }, { timeout: 45000 });
    expect(toast).toHaveBeenCalledWith({ title: "Draft saved: anyone in the shop can open it from Drafts" });
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("leaves a suggested number out, names no party as such, and clears this device's autosave", async () => {
    post.mockResolvedValue({ data: { id: 8 } });
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    window.dispatchEvent(new Event("pagehide"));
    expect(deviceCopy()).not.toBeNull();
    fireEvent.click(saveDraftButton());
    await screen.findByText("Landed on /billing/invoice/list?tab=drafts");
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ customer: null, label: "No party yet", invoice_number: "" }));
    expect(deviceCopy()).toBeNull();
  });

  it("is in the phone's bottom bar too", async () => {
    phone.on = true;
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    expect(saveDraftButton()).toBeInTheDocument();
  });

  it("never saves on its own", async () => {
    renderNew();
    await fillBill();
    await act(() => new Promise((r) => setTimeout(r, 2200)));
    // The device's own autosave ran; the server heard nothing.
    expect(deviceCopy()).not.toBeNull();
    expect([post.mock.calls.length, patch.mock.calls.length]).toEqual([0, 0]);
  });

  it("isn't offered to a viewer", async () => {
    perm.canCreate = false;
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  it("isn't on a challan or a practice bill", async () => {
    const { unmount } = renderAt("/billing/challan/new", <InvoiceForm mode="create" kind="challan" />);
    await screen.findByRole("heading", { name: "New delivery challan" });
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
    unmount();
    renderAt("/billing/practice", <InvoiceForm mode="create" kind="practice" />);
    await screen.findByRole("heading", { name: "Practice bill" });
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  it("isn't on an edit", async () => {
    get.mockImplementationOnce(() => Promise.resolve({ data: {
      id: 9, business: 1, customer: 5, invoice_number: "21", invoice_date: "2026-11-01", type_of_invoice: "outward", line_items: [],
    } }));
    renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
    await waitFor(() => expect(numberBox()).toHaveValue("21"));
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });
});

describe("a saved draft, opened", () => {
  it("fills the form, says who saved it and when, and asks again for a number that wasn't typed", async () => {
    renderNew("/billing/invoice/add?draft=3");
    expect(await screen.findByText(/Draft saved by/)).toHaveTextContent(
      "Draft saved by Kiran, 3:40 pm, 18 Nov. Create makes the bill and removes the draft.");
    expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Product, line 1: Gold Ornaments 22K" })).toBeInTheDocument();
    expect(screen.getByLabelText("Date")).toHaveValue("2026-11-16");
    expect(screen.getByLabelText("Payment")).toHaveValue("cash");
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    expect(screen.queryByText(/You have an unsaved draft/)).toBeNull();
  });

  it("keeps a typed number", async () => {
    renderNew("/billing/invoice/add?draft=4");
    expect(await screen.findByText(/Draft saved by/)).toHaveTextContent("Draft saved by Raju");
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(numberBox()).toHaveValue("214");
  });

  it("is saved over with the version it opened", async () => {
    patch.mockResolvedValue({ data: { id: 3 } });
    renderNew("/billing/invoice/add?draft=3");
    await screen.findByText(/Draft saved by/);
    fireEvent.click(saveDraftButton());
    await screen.findByText("Landed on /billing/invoice/list?tab=drafts");
    expect(patch).toHaveBeenCalledWith("bill-drafts/3/", expect.objectContaining({ version: 2, label: "LOCAL BUYER" }), { timeout: 45000 });
    expect(post).not.toHaveBeenCalled();
  });

  // The root fix's S5: "Save as a new draft" beside it made one sale two drafts, and went (P3). Both records are named,
  // and Save mine over it sends the version the answer gave.
  it("when someone saved it meanwhile, says who and what it holds, beside this form's; Save mine over it sends that version", async () => {
    patch.mockRejectedValueOnce({ response: { status: 409, data: { error: "draft_changed", detail: "Raju saved this draft at 3:52 pm, 18 Nov, after it was opened here.", version: 3,
      draft: { id: 3, version: 3, label: "LOCAL BUYER", customer: 5, invoice_date: "2026-11-16", total: "63860.00", updated_by_name: "Raju", updated_at: "2026-11-18T10:22:00Z" } } } });
    renderNew("/billing/invoice/add?draft=3");
    await screen.findByText(/Draft saved by/);
    fireEvent.click(saveDraftButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Raju saved this draft at 3:52 pm, 18 Nov, after it was opened here: LOCAL BUYER, 16-11-2026, ₹63,860.00. This form holds LOCAL BUYER, 16-11-2026, ₹61,800.00.");
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    patch.mockResolvedValueOnce({ data: { id: 3 } });
    fireEvent.click(screen.getByRole("button", { name: "Save mine over it" }));
    expect(await screen.findByText("Landed on /billing/invoice/list?tab=drafts")).toBeInTheDocument();
    expect(patch.mock.calls.at(-1)).toEqual(["bill-drafts/3/", expect.objectContaining({ version: 3 }), { timeout: 45000 }]);
    expect(post).not.toHaveBeenCalled();
  });

  it("when someone saved it meanwhile, reloads theirs if asked, and saves over that version", async () => {
    patch.mockRejectedValueOnce({ response: { status: 409, data: { error: "draft_changed", detail: "Raju saved this draft at 3:52 pm, 18 Nov, after it was opened here.", version: 3,
      draft: { id: 3, version: 3, label: "LOCAL BUYER", customer: 5, invoice_date: "2026-11-16", total: "61800.00", updated_by_name: "Raju", updated_at: "2026-11-18T10:22:00Z" } } } });
    renderNew("/billing/invoice/add?draft=3");
    expect(await screen.findByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran");
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    fireEvent.click(saveDraftButton());
    await screen.findByRole("alert");
    drafts["3"] = { ...(drafts["3"] as object), version: 3, updated_by_name: "Raju" };
    fireEvent.click(screen.getByRole("button", { name: "Reload it" }));
    await waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Raju"));
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000");
    expect(screen.queryByRole("alert")).toBeNull();
    patch.mockResolvedValueOnce({ data: { id: 3 } });
    fireEvent.click(saveDraftButton());
    await screen.findByText("Landed on /billing/invoice/list?tab=drafts");
    expect(patch.mock.calls.at(-1)).toEqual(["bill-drafts/3/", expect.objectContaining({ version: 3 }), { timeout: 45000 }]);
    drafts["3"] = { ...(drafts["3"] as object), version: 2, updated_by_name: "Kiran" };
  });

  it("is sent with Create, so the server removes it with the bill", async () => {
    create.mockResolvedValue({ id: 50 });
    renderNew("/billing/invoice/add?draft=3");
    await screen.findByText(/Draft saved by/);
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ draftId: 3, invoiceNumber: "KGH/2026-27/22" }));
  });

  // The root fix's P1: its key is looked up first; no bill under it, it was deleted.
  it("stops Create once the draft is gone, says it was deleted (no bill under its key), and keeps the form", async () => {
    const detail = "This draft was deleted from Drafts. Save as a new draft keeps your typing.";
    create.mockRejectedValue({ response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone: someone made it into a bill or deleted it. Check the bills first." } } });
    renderNew("/billing/invoice/add?draft=3");
    await screen.findByText(/Draft saved by/);
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(detail);
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000");
  });
});

// I3 (R2-F4): after draft_gone every Create sent the gone draft again, Save draft PATCHed it for a 404 with no way to
// keep the work, and the device's autosave brought the dead draft back on a restore.
describe("a saved draft, gone meanwhile (I3)", () => {
  const detail = "This draft is gone: someone made it into a bill or deleted it. Check the bills first.";
  // The root fix's P1: its key looked up, no bill under it.
  const deleted = "This draft was deleted from Drafts. Save as a new draft keeps your typing.";
  async function openAndCreate() {
    renderNew("/billing/invoice/add?draft=3");
    await screen.findByText(/Draft saved by/);
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    return screen.findByRole("alert");
  }

  it("forgets the draft on Create's 409, said as deleted once its key is looked up, and the next Create makes the bill without it", async () => {
    create.mockRejectedValueOnce({ response: { status: 409, data: { error: "draft_gone", detail } } });
    const notice = await openAndCreate();
    await waitFor(() => expect(notice).toHaveTextContent(deleted));
    expect(within(notice).getByRole("button", { name: "Save as a new draft" })).toBeInTheDocument();
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    create.mockResolvedValueOnce({ id: 51 });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls.map((c) => c[0].draftId)).toEqual([3, undefined]);
  });

  it("keeps the work as a new draft if asked", async () => {
    create.mockRejectedValue({ response: { status: 409, data: { error: "draft_gone", detail } } });
    post.mockResolvedValue({ data: { id: 9 } });
    const notice = await openAndCreate();
    fireEvent.click(within(notice).getByRole("button", { name: "Save as a new draft" }));
    expect(await screen.findByText("Landed on /billing/invoice/list?tab=drafts")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("bill-drafts/", expect.objectContaining({ label: "LOCAL BUYER" }), { timeout: 45000 });
    expect(patch).not.toHaveBeenCalled();
  });

  it("forgets it in the device's autosave too, so a restore doesn't bring it back", async () => {
    create.mockRejectedValue({ response: { status: 409, data: { error: "draft_gone", detail } } });
    renderNew("/billing/invoice/add?draft=3");
    await screen.findByText(/Draft saved by/);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    window.dispatchEvent(new Event("pagehide"));
    expect((deviceCopy() ?? {}).serverDraft).toEqual(expect.objectContaining({ id: 3 }));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await screen.findByRole("alert");
    const kept = (deviceCopy() ?? {});
    expect(kept.serverDraft).toBeUndefined();
    expect(kept.items[0]).toEqual(expect.objectContaining({ rate: "6100" }));
  });

  it("says so on Save draft's 404, and keeps the work as a new draft if asked", async () => {
    patch.mockRejectedValue({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
    post.mockResolvedValue({ data: { id: 9 } });
    renderNew("/billing/invoice/add?draft=3");
    await screen.findByText(/Draft saved by/);
    fireEvent.click(saveDraftButton());
    const notice = await screen.findByRole("alert");
    await waitFor(() => expect(notice).toHaveTextContent(deleted));
    expect(notice).not.toHaveTextContent("No BillDraft");
    expect(screen.queryByText(/Landed on/)).toBeNull();
    fireEvent.click(within(notice).getByRole("button", { name: "Save as a new draft" }));
    expect(await screen.findByText("Landed on /billing/invoice/list?tab=drafts")).toBeInTheDocument();
    // The form's key and -d (CHECK-2's fixes, 10.3): this draft was saved before keys, so the form's own.
    expect(post).toHaveBeenCalledWith("bill-drafts/", expect.objectContaining({ label: "LOCAL BUYER", intent_key: expect.stringMatching(/^[0-9a-f-]{36}-d$/) }), { timeout: 45000 });
    expect(patch).toHaveBeenCalledTimes(1);
  });
});

// R2-F8: a merge moves a draft to the party kept, but its saved form kept the old party's id; a party deleted leaves it
// none. The form opened on a customer that was gone, and Create was refused.
describe("a saved draft whose party or firm is gone (R2-F8)", () => {
  afterEach(() => {
    delete drafts["7"];
  });

  it("opens on the party the server holds for it, after a merge", async () => {
    drafts["7"] = { ...(drafts["3"] as object), id: 7, customer: 6, label: "MEHTA JEWELS (kept)" };
    renderNew("/billing/invoice/add?draft=7");
    await screen.findByText(/Draft saved by/);
    expect(screen.getByRole("button", { name: "Customer: MEHTA JEWELS (kept)" })).toBeInTheDocument();
    expect(screen.queryByText(/no longer on file/)).toBeNull();
  });

  it("says when the party is no longer on file, and asks for it again", async () => {
    drafts["7"] = { ...(drafts["3"] as object), id: 7, customer: null };
    renderNew("/billing/invoice/add?draft=7");
    expect(await screen.findByRole("alert")).toHaveTextContent("The party this draft was saved for is no longer on file. Pick the party again.");
    expect(screen.getByRole("button", { name: "Customer: Search Customer" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    expect(screen.queryByText(/no longer on file/)).toBeNull();
  });

  it("says when the firm is no longer on file", async () => {
    drafts["7"] = { ...(drafts["3"] as object), id: 7, business: null, business_name: "" };
    renderNew("/billing/invoice/add?draft=7");
    expect(await screen.findByRole("alert")).toHaveTextContent("The firm this draft was saved for is no longer on file. Pick the firm again.");
  });
});

describe("a draft that is gone when it is opened (re-check)", () => {
  it("says so in the app's words, not Django's", async () => {
    renderNew("/billing/invoice/add?draft=404");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Draft not opened",
      description: "This draft is gone: someone made it into a bill or deleted it. Check the bills first.",
    })));
  });
});
