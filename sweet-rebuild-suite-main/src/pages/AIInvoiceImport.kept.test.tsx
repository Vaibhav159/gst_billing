/**
 * The AI import page keeps its bills until each is created or removed (A-19): 2 bills read, a look at Customers and
 * Back, and 0 cards; reading them again spends the day's few free reads. The device is a Map here (jsdom has no
 * IndexedDB); a reload is the memory held let go.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AIInvoiceImport from "./AIInvoiceImport";
import { openReads, resetKeptReads } from "@/utils/keptReads";
import { memoryReads } from "@/test/memoryReads";

const { data, server, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [], refetch: () => {}, error: null },
    products: { items: [] },
  },
  server: {
    post: (() => Promise.resolve({})) as (url: string, body?: unknown) => Promise<unknown>,
    posts: [] as Array<{ url: string; body?: unknown }>,
    // Whether a bill is on file, asked with no read (W-17).
    onFile: null as { id: number; message: string } | null,
    gets: [] as Array<{ url: string; params?: Record<string, unknown> }>,
  },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => data.businesses, useCustomers: () => data.customers, useProducts: () => data.products,
}));
vi.mock("@/utils/api", () => ({ default: {
  post: (url: string, body?: unknown) => { server.posts.push({ url, body }); return server.post(url, body); },
  get: (url: string, config?: { params?: Record<string, unknown> }) => {
    server.gets.push({ url, params: config?.params });
    return Promise.resolve({ data: { already_on_file: server.onFile } });
  },
} }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

const reading = () => ({
  data: {
    data: {
      buyer_gst_number: "08AAGPL3375F1ZO", buyer_name: "KIRAN GOLD HOUSE", seller_gst_number: "08BBBBB0000B1ZT",
      seller_name: "JAIPUR BULLION", invoice_number: "J-28", invoice_date: "2026-09-14", invoice_date_as_read: "",
      customer_name: "JAIPUR BULLION", customer_address: "", customer_gst_number: "08BBBBB0000B1ZT",
      customer_pan_number: "", customer_mobile_number: "",
      line_items: [{ product_name: "Gold Bar", quantity: 10, rate: 21000, hsn_code: "710813", gst_tax_rate: 0.03, amount: 216300 }],
      total_amount: 216300, cgst_total: 3150, sgst_total: 3150, igst_total: 0,
    },
    matched_business: { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
    detected_type: "inward", key_index: null, key_total: null, already_on_file: null,
  },
});

let device: ReturnType<typeof memoryReads>;
let urls = 0;
beforeEach(() => {
  toast.mockClear();
  server.posts = [];
  server.gets = [];
  server.onFile = null;
  server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading() : { data: { invoice_id: 77, invoice_number: "J-28" } });
  device = memoryReads();
  resetKeptReads(device);
  // Asha (7) signed in, as AuthContext records whoever is.
  localStorage.setItem("gst_last_user", "7");
  urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++urls}`);
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => { localStorage.clear(); resetKeptReads(); });

function page() {
  const view = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
  const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  return { ...view, drop: (...files: File[]) => fireEvent.change(input, { target: { files } }) };
}
const photo = (name = "bill.jpg") => new File([`jpeg of ${name}`], name, { type: "image/jpeg", lastModified: 1 });
const reads = () => server.posts.filter((p) => p.url === "ai/invoice/process/").length;
const createButton = () => screen.findByRole("button", { name: /^Create purchase/ });
/** Every write to the device done. */
const written = () => act(() => openReads(localStorage.getItem("gst_last_user")).settled());
/** The tab reloaded: the memory held let go, the device as it was. */
const reload = () => resetKeptReads(device);

describe("the AI import page keeps its bills (A-19)", () => {
  it("a bill read, the page left and opened again, is still there, not read again", async () => {
    const first = page();
    first.drop(photo());
    await createButton();
    first.unmount();
    page();
    expect(await createButton()).toBeInTheDocument();
    expect(screen.getByText("bill.jpg")).toBeInTheDocument();
    expect(reads()).toBe(1);
  });

  it("after a reload (nothing held), the bills come back from this device, photos and edits included", async () => {
    const first = page();
    first.drop(photo());
    await createButton();
    fireEvent.change(screen.getByLabelText("Bill number"), { target: { value: "J-29" } });
    await written();
    first.unmount();
    reload();
    page();
    expect(await screen.findByLabelText("Bill number")).toHaveValue("J-29");
    // Its photo as dropped, shown from a URL of its own.
    expect(URL.createObjectURL).toHaveBeenLastCalledWith(expect.objectContaining({ name: "bill.jpg", size: photo().size }));
    expect(screen.getAllByRole("img", { name: "The bill's photo" })[0]).toHaveAttribute("src", `blob:${urls}`);
    expect(reads()).toBe(1);
  });

  it("a bill being read when the page is left is kept with its read", async () => {
    let answer = () => {};
    server.post = (url) => url === "ai/invoice/process/"
      ? new Promise((resolve) => { answer = () => resolve(reading()); })
      : Promise.resolve({ data: { invoice_id: 77 } });
    const first = page();
    first.drop(photo());
    await screen.findByText("Reading…");
    first.unmount();
    // The reader answers once the page has gone.
    await act(async () => answer());
    await written();
    expect([...device.cards.values()].map((c) => c.status)).toEqual(["ready"]);
    page();
    expect(await createButton()).toBeInTheDocument();
    expect(reads()).toBe(1);
  });

  it("a bill created is no longer kept; a bill removed is no longer kept", async () => {
    const first = page();
    first.drop(photo("created.jpg"));
    fireEvent.click(await createButton());
    expect(await screen.findByText("Created")).toBeInTheDocument();
    await written();
    expect(device.cards.size + device.photos.size).toBe(0);
    first.unmount();
    // Gone from the page opened again too, as after a reload.
    const second = page();
    expect(screen.queryByText("created.jpg")).toBeNull();
    second.drop(photo("removed.jpg"));
    await createButton();
    await written();
    expect(device.cards.size).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove this bill" }));
    await written();
    expect(device.cards.size + device.photos.size).toBe(0);
    second.unmount();
    reload();
    page();
    await written();
    expect(screen.queryByText("removed.jpg")).toBeNull();
  });

  it("another person signed in finds none of the last person's bills", async () => {
    const first = page();
    first.drop(photo());
    await createButton();
    await written();
    first.unmount();
    // Ravi (9) signs in on this browser: held in memory and on the device, Asha's bills are there.
    localStorage.setItem("gst_last_user", "9");
    page();
    await written();
    expect(screen.queryByText("bill.jpg")).toBeNull();
    expect(screen.getByText("Drop invoice images here")).toBeInTheDocument();
    expect(device.cards.size + device.photos.size).toBe(0);
  });

  it("a kept bill's Create sends its photo as dropped", async () => {
    const first = page();
    first.drop(photo());
    await createButton();
    await written();
    first.unmount();
    reload();
    page();
    fireEvent.click(await createButton());
    await waitFor(() => expect(server.posts.some((p) => p.url === "ai/invoice/create/")).toBe(true));
    const sent = (server.posts.find((p) => p.url === "ai/invoice/create/")!.body as FormData).get("source_file") as File;
    // jsdom's File has no text(): read as a browser's FileReader reads it.
    const bytes = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(sent);
    });
    expect([sent.name, sent.type, sent.size, bytes]).toEqual(["bill.jpg", "image/jpeg", photo().size, "jpeg of bill.jpg"]);
  });

  it("when this device can't keep reads, they stay while the app is open, and closing the tab asks first", async () => {
    const unload = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    // Kept: nothing to ask.
    const kept = page();
    kept.drop(photo("kept.jpg"));
    await createButton();
    await written();
    expect(unload()).toBe(false);
    kept.unmount();
    // Blocked: no IndexedDB, a private window refusing it.
    resetKeptReads(null);
    const first = page();
    first.drop(photo());
    await createButton();
    expect(unload()).toBe(true);
    first.unmount();
    page();
    expect(await createButton()).toBeInTheDocument();
    expect(reads()).toBe(2);
  });

  it("a bill kept waiting to be read isn't read again on its own after a reload: 'Process 1 with AI' offers it (G5b's concern 4)", async () => {
    // Another tab may be reading it: a tab opened during a drop of 10 read all 10 again.
    server.post = (url) => url === "ai/invoice/process/" ? new Promise(() => {}) : Promise.resolve({ data: { invoice_id: 77 } });
    const first = page();
    first.drop(photo("waiting.jpg"));
    await waitFor(() => expect(reads()).toBe(1));
    await written();
    first.unmount();
    reload();
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading() : { data: { invoice_id: 77, invoice_number: "J-28" } });
    const second = page();
    fireEvent.click(await screen.findByRole("button", { name: "Process 1 with AI" }));
    expect(await createButton()).toBeInTheDocument();
    expect(reads()).toBe(2);
    // A photo dropped in this tab is read on its own.
    second.drop(photo("new.jpg"));
    await waitFor(() => expect(reads()).toBe(3));
  });

  it("a bill created or removed in another tab isn't created here: the device no longer holds it (G5b's concern 4)", async () => {
    const first = page();
    first.drop(photo());
    await createButton();
    await written();
    // The other tab created it: gone from the device.
    device.cards.clear();
    device.photos.clear();
    fireEvent.change(screen.getByLabelText("Bill number"), { target: { value: "J-29" } });
    fireEvent.click(await createButton());
    expect(await screen.findByText("Created or removed in another tab.")).toBeInTheDocument();
    expect(server.posts.filter((p) => p.url === "ai/invoice/create/")).toHaveLength(0);
  });

  describe("a bill whose Create another tab began, that tab since closed (W-17)", () => {
    // Tab A pressed Create and was closed before its answer: the server booked the bill, and its claim held the card on
    // the device for 2 minutes. The page opened again said "Being created in another tab" when there was none.
    async function heldByAClosedTab() {
      const first = page();
      first.drop(photo());
      await createButton();
      await written();
      first.unmount();
      const [card] = device.cards.values();
      device.cards.set(card.id, { ...card, claim: { by: "a-closed-tab", at: Date.now() } });
      reload();
      page();
      fireEvent.click(await createButton());
    }
    const creates = () => server.posts.filter((p) => p.url === "ai/invoice/create/");

    it("asks the server, and a bill on file is said so, with its number, date and View, and leaves the list", async () => {
      server.onFile = { id: 77, message: "Bill J-28 of 14-09-2026 is already on file." };
      await heldByAClosedTab();
      expect(await screen.findByText("Bill J-28 of 14-09-2026 is already on file.")).toBeInTheDocument();
      expect(screen.queryByText(/another tab/)).toBeNull();
      expect(screen.getByRole("link", { name: "View →" })).toHaveAttribute("href", "/billing/invoice/77");
      expect(creates()).toHaveLength(0);
      // Asked as the read asks it, the card's own fields.
      expect(server.gets).toEqual([{ url: "ai/invoice/on-file/", params: {
        business_id: "1", type_of_invoice: "inward", invoice_number: "J-28", invoice_date: "2026-09-14",
        customer_name: "JAIPUR BULLION", customer_gst_number: "08BBBBB0000B1ZT" } }]);
      // Gone from the device, as a created bill goes: not back on the next visit.
      await written();
      expect(device.cards.size + device.photos.size).toBe(0);
    });

    it("with nothing on file it keeps today's words, and sends nothing", async () => {
      await heldByAClosedTab();
      expect(await screen.findByText("Being created in another tab.")).toBeInTheDocument();
      expect(server.gets.map((g) => g.url)).toEqual(["ai/invoice/on-file/"]);
      expect(creates()).toHaveLength(0);
      await written();
      expect(device.cards.size).toBe(1);
    });
  });

  it("dropping a kept photo again says it's already in the list", async () => {
    const first = page();
    first.drop(photo());
    await createButton();
    await written();
    first.unmount();
    reload();
    const second = page();
    await createButton();
    // The same photo picked again: its name, size and date were kept with it (A-35).
    second.drop(photo());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "bill.jpg: already in the list" }));
    expect(reads()).toBe(1);
  });

  it("lets go of the photos' URLs as the page closes, those dropped since it opened too", async () => {
    // No one recorded as signed in: nothing is held for the next visit.
    localStorage.removeItem("gst_last_user");
    const view = page();
    view.drop(photo());
    await createButton();
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1");
  });
});
