/**
 * Two tabs on the AI page, one device (G5b's concern 4; re-check RC2-4). Each tab is its own copy of the app's modules
 * (vi.resetModules), as two browser tabs are, sharing one IndexedDB (memoryReads). The reader and the create are
 * mocked; a create can be held. From RC2's probe.
 */
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryReads } from "@/test/memoryReads";

const KIRAN = { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" };

const { data, server, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [], refetch: () => {}, error: null },
    products: { items: [] as Array<Record<string, unknown>> },
  },
  server: {
    post: (() => Promise.resolve({})) as (url: string, body?: unknown) => Promise<unknown>,
    posts: [] as Array<{ url: string; body?: unknown }>,
  },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => data.businesses, useCustomers: () => data.customers, useProducts: () => data.products,
}));
vi.mock("@/utils/api", () => ({ default: {
  post: (url: string, body?: unknown) => { server.posts.push({ url, body }); return server.post(url, body); },
  // A bill held by another tab's Create is asked after on the server (W-17): here, none is on file yet.
  get: () => Promise.resolve({ data: { already_on_file: null } }),
} }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

function bill(number: string) {
  return {
    data: {
      buyer_gst_number: KIRAN.gst_number, buyer_name: KIRAN.name, seller_gst_number: "08BBBBB0000B1ZT", seller_name: "JAIPUR BULLION",
      invoice_number: number, invoice_date: "2026-09-11", invoice_date_as_read: "", customer_name: "JAIPUR BULLION",
      customer_address: "", customer_gst_number: "08BBBBB0000B1ZT", customer_pan_number: "", customer_mobile_number: "",
      line_items: [{ product_name: "Gold Ornaments 22K", quantity: 10, rate: 6000, hsn_code: "711319", gst_tax_rate: 0.03, amount: 0, unit: "gms" }],
      total_amount: 0, cgst_total: 0, sgst_total: 0, igst_total: 0,
    },
    matched_business: KIRAN, detected_type: "inward", key_index: null, key_total: null, already_on_file: null,
  };
}
const nameOf = (body: unknown) => ((body as FormData).get("image") as File).name;
let held: Array<() => void> = [];
let hold = false;
const letGo = () => act(async () => { held.splice(0).forEach((go) => go()); });

beforeEach(() => {
  toast.mockClear();
  server.posts = [];
  held = [];
  hold = false;
  server.post = (url, body) => {
    const fd = body as FormData;
    if (url === "ai/invoice/process/") return Promise.resolve({ data: bill(nameOf(body).replace(".jpg", "")) });
    const answer = { data: { invoice_id: 700 + server.posts.length, invoice_number: JSON.parse(String(fd.get("invoice_data"))).invoice_number } };
    return hold ? new Promise((resolve) => { held.push(() => resolve(answer)); }) : Promise.resolve(answer);
  };
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => { localStorage.clear(); });

const photo = (name: string, at = 1) => new File([`jpeg ${name}`], name, { type: "image/jpeg", lastModified: at });
const creates = () => server.posts.filter((p) => p.url === "ai/invoice/create/");
const sent = () => creates().map((p) => [JSON.parse(String((p.body as FormData).get("invoice_data"))).invoice_number,
  ((p.body as FormData).get("source_file") as File).name]);
const reads = () => server.posts.filter((p) => p.url === "ai/invoice/process/").map((p) => nameOf(p.body));

/** A tab: its own copy of the page and its store, on the one device. */
async function openTab(device: ReturnType<typeof memoryReads>) {
  vi.resetModules();
  const { default: Page } = await import("./AIInvoiceImport");
  const kept = await import("@/utils/keptReads");
  kept.resetKeptReads(device);
  const view = render(<MemoryRouter><Page /></MemoryRouter>);
  const scope = within(view.container);
  const row = (text: string) => within(scope.getByRole("table")).getByText(text, { selector: "td, td *" }).closest("tr")!;
  const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  return { view, scope, row, drop: (...files: File[]) => fireEvent.change(input, { target: { files } }) };
}

describe("two tabs on one device", () => {
  it("a bill being created in tab B when tab A's run reaches it is left in A, being created in another tab", async () => {
    localStorage.setItem("gst_last_user", "7");
    const device = memoryReads();
    const a = await openTab(device);
    a.drop(...[1, 2, 3, 4, 5].map((n) => photo(`J-${n}.jpg`, n)));
    await waitFor(() => expect(a.scope.getByRole("button", { name: "Create the 5 ready bills" })).toBeEnabled(), { timeout: 5000 });
    await waitFor(() => expect(device.cards.size).toBe(5));
    const b = await openTab(device);
    await waitFor(() => expect(b.scope.getByRole("button", { name: "Create the 5 ready bills" })).toBeEnabled(), { timeout: 5000 });
    // Tab B: J-5 was misread, 55; put right and created from its card, its create held by a slow server.
    fireEvent.click(within(b.row("J-5")).getByRole("button", { name: "Review" }));
    const card = b.row("J-5").nextElementSibling as HTMLElement;
    fireEvent.change(within(card).getByLabelText("Bill number"), { target: { value: "J-55" } });
    hold = true;
    fireEvent.click(within(card).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(creates()).toHaveLength(1));
    // Tab A, meanwhile: "Create the 5 ready bills". At J-5's turn the device still holds its card: asked only that,
    // A sent J-5 too, one paper bill booked as J-5 and J-55. B claimed it on the device first.
    hold = false;
    fireEvent.click(a.scope.getByRole("button", { name: "Create the 5 ready bills" }));
    await waitFor(() => expect(within(a.row("J-5")).getByText("Not created: Being created in another tab.")).toBeInTheDocument());
    expect(creates()).toHaveLength(5);
    await letGo();
    await waitFor(() => expect(device.cards.size).toBe(0));
    expect(sent().filter(([, name]) => name === "J-5.jpg")).toEqual([["J-55", "J-5.jpg"]]);
    // Created in B, it's gone for A's own Create.
    fireEvent.click(within(a.row("J-5")).getByRole("button", { name: "Review" }));
    fireEvent.click(within(a.row("J-5").nextElementSibling as HTMLElement).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(within(a.row("J-5")).getByText("Not created: Created or removed in another tab.")).toBeInTheDocument());
    expect(creates()).toHaveLength(5);
  });

  it("a create refused in tab B lets go of the bill: tab A's own Create sends it", async () => {
    localStorage.setItem("gst_last_user", "7");
    const device = memoryReads();
    const a = await openTab(device);
    a.drop(photo("J-1.jpg", 1), photo("J-2.jpg", 2));
    await waitFor(() => expect(a.scope.getByRole("button", { name: "Create the 2 ready bills" })).toBeEnabled(), { timeout: 5000 });
    await waitFor(() => expect(device.cards.size).toBe(2));
    const b = await openTab(device);
    await waitFor(() => expect(b.scope.getByRole("button", { name: "Create the 2 ready bills" })).toBeEnabled(), { timeout: 5000 });
    let refuse: () => void = () => {};
    server.post = (url, body) => url === "ai/invoice/process/" ? Promise.resolve({ data: bill(nameOf(body).replace(".jpg", "")) })
      : new Promise((_, reject) => { refuse = () => reject(Object.assign(new Error("Request failed with status code 400"),
        { response: { status: 400, data: { error: "February 2026 is filed." } } })); });
    fireEvent.click(within(b.row("J-2")).getByRole("button", { name: "Review" }));
    fireEvent.click(within(b.row("J-2").nextElementSibling as HTMLElement).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(creates()).toHaveLength(1));
    // While B's create is under way, A's own Create leaves it.
    fireEvent.click(within(a.row("J-2")).getByRole("button", { name: "Review" }));
    const createInA = () => within(a.row("J-2").nextElementSibling as HTMLElement).getByRole("button", { name: /^Create purchase/ });
    fireEvent.click(createInA());
    await waitFor(() => expect(within(a.row("J-2")).getByText("Not created: Being created in another tab.")).toBeInTheDocument());
    expect(creates()).toHaveLength(1);
    await act(async () => { refuse(); });
    await waitFor(() => expect(within(b.row("J-2")).getByText("Not created: February 2026 is filed.")).toBeInTheDocument());
    // Let go of on the device too.
    const j2 = () => [...device.cards.values()].find((c) => c.extracted?.invoice_number === "J-2")!;
    await waitFor(() => expect(j2().claim).toBeUndefined());
    server.post = (_url, body) => Promise.resolve({ data: { invoice_id: 9, invoice_number: JSON.parse(String((body as FormData).get("invoice_data"))).invoice_number } });
    fireEvent.click(createInA());
    await waitFor(() => expect(within(a.row("J-2")).getByText("Created")).toBeInTheDocument());
    expect(sent().map(([number]) => number)).toEqual(["J-2", "J-2"]);
  });

  it("the tab opened second reads none of the first's waiting bills on its own, and offers them", async () => {
    localStorage.setItem("gst_last_user", "7");
    const device = memoryReads();
    const answerA: Array<() => void> = [];
    server.post = (url, body) => {
      if (url !== "ai/invoice/process/") return Promise.resolve({ data: { invoice_id: 1, invoice_number: "x" } });
      return new Promise((resolve) => { answerA.push(() => resolve({ data: bill(nameOf(body).replace(".jpg", "")) })); });
    };
    const a = await openTab(device);
    a.drop(...[1, 2, 3, 4, 5, 6].map((n) => photo(`W-${n}.jpg`, n)));
    await waitFor(() => expect(reads()).toHaveLength(4));
    await waitFor(() => expect(device.cards.size).toBe(6));
    const b = await openTab(device);
    await waitFor(() => expect(b.scope.getByRole("button", { name: "Process 6 with AI" })).toBeInTheDocument());
    // B reads none of them unasked.
    await new Promise((r) => setTimeout(r, 50));
    expect(reads()).toHaveLength(4);
    await act(async () => { answerA.splice(0).forEach((go) => go()); });
    await waitFor(() => expect(reads()).toHaveLength(6));
    await act(async () => { answerA.splice(0).forEach((go) => go()); });
    expect([...new Set(reads())].length).toBe(6);
  });
});
