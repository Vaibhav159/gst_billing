/**
 * The AI import page's runs over many bills: "Create the N ready bills" sends each bill as it stands at its turn
 * (review R4-1), and a bill is read once whichever of the page's readers gets to it first (review R4-2 = R2-I1). The
 * reader and the create are mocked; either can be held, as a slow server holds it.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AIInvoiceImport from "./AIInvoiceImport";
import { resetKeptReads } from "@/utils/keptReads";
import { memoryReads } from "@/test/memoryReads";

const KIRAN = { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" };

const { data, server, toast, phone } = vi.hoisted(() => ({
  toast: vi.fn(),
  phone: { on: false },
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
vi.mock("@/utils/api", () => ({ default: { post: (url: string, body?: unknown) => { server.posts.push({ url, body }); return server.post(url, body); } } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

/** A ready purchase by KIRAN GOLD HOUSE from JAIPUR BULLION, numbered `number`, as the reader answers it. */
function bill(number: string) {
  return {
    data: {
      buyer_gst_number: KIRAN.gst_number, buyer_name: KIRAN.name, seller_gst_number: "08BBBBB0000B1ZT", seller_name: "JAIPUR BULLION",
      invoice_number: number, invoice_date: "2026-09-11", invoice_date_as_read: "", customer_name: "JAIPUR BULLION",
      customer_address: "", customer_gst_number: "08BBBBB0000B1ZT", customer_pan_number: "", customer_mobile_number: "",
      line_items: [{ product_name: "Gold Ornaments 22K", quantity: 1, rate: 100000, hsn_code: "711319", gst_tax_rate: 0.03, amount: 0, unit: "gms" }],
      total_amount: 103000, cgst_total: 1500, sgst_total: 1500, igst_total: 0, ...billOver,
    },
    matched_business: KIRAN, detected_type: "inward", key_index: null, key_total: null, already_on_file: null,
  };
}
const nameOf = (body: unknown) => ((body as FormData).get("image") as File).name;
/** What the reader gives besides, for every bill. */
let billOver: Record<string, unknown> = {};
/** Creates held until let go, as a slow server holds them. */
let held: Array<() => void> = [];
let hold = false;
const letGo = () => act(async () => { held.splice(0).forEach((go) => go()); });

beforeEach(() => {
  toast.mockClear();
  phone.on = false;
  server.posts = [];
  held = [];
  hold = false;
  billOver = {};
  server.post = (url, body) => {
    const fd = body as FormData;
    if (url === "ai/invoice/process/") return Promise.resolve({ data: bill(nameOf(body).replace(".jpg", "")) });
    const answer = { data: { invoice_id: 700 + server.posts.length, invoice_number: JSON.parse(String(fd.get("invoice_data"))).invoice_number } };
    return hold ? new Promise((resolve) => { held.push(() => resolve(answer)); }) : Promise.resolve(answer);
  };
  resetKeptReads();
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => { localStorage.clear(); resetKeptReads(); });

const photo = (name: string, at = 1) => new File([`jpeg ${name}`], name, { type: "image/jpeg", lastModified: at });
function page() {
  const view = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
  const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  return { ...view, drop: (...files: File[]) => fireEvent.change(input, { target: { files } }) };
}
const creates = () => server.posts.filter((p) => p.url === "ai/invoice/create/");
/** What each create sent: the bill's number and its photo's name. */
const sent = () => creates().map((p) => [JSON.parse(String((p.body as FormData).get("invoice_data"))).invoice_number,
  ((p.body as FormData).get("source_file") as File).name]);
const table = () => screen.getByRole("table");
const row = (text: string) => within(table()).getByText(text, { selector: "td, td *" }).closest("tr")!;
const createReady = (n: number) => screen.getByRole("button", { name: `Create the ${n} ready bills` });

/** Five ready bills, J-1 to J-5, "Create the 5 ready bills" pressed with the creates held: four sent, J-5 waiting. */
async function aRunWithJ5Waiting() {
  const view = page();
  view.drop(...[1, 2, 3, 4, 5].map((n) => photo(`J-${n}.jpg`, n)));
  await waitFor(() => expect(createReady(5)).toBeEnabled(), { timeout: 5000 });
  hold = true;
  fireEvent.click(createReady(5));
  await waitFor(() => expect(creates()).toHaveLength(4));
  return view;
}

describe("Create the N ready bills takes each bill as it stands at its turn (review R4-1)", () => {
  it("skips a bill removed while it waits, and doesn't count it", async () => {
    await aRunWithJ5Waiting();
    fireEvent.click(within(row("J-5")).getByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove this bill" }));
    await letGo();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "4 invoices created" })));
    expect(sent().map(([number]) => number)).toEqual(["J-1", "J-2", "J-3", "J-4"]);
  });

  // Sent as it stood at its turn, a bill being put right went as far as it was typed: J-5 retyped J-55 booked as "J",
  // 10 g retyped 12.5 g booked at 1 g, and its card then held (re-check RC2-1). A bill changed since the press is its
  // card's: neither booked as read nor half-typed, and still the person's to put right.
  const CHANGED = "Not created: Changed during the run: check it, then create it from its card.";

  it("leaves a bill put right while it waits to its card, unsent", async () => {
    await aRunWithJ5Waiting();
    fireEvent.click(within(row("J-5")).getByRole("button", { name: "Review" }));
    fireEvent.change(await screen.findByLabelText("Bill number"), { target: { value: "J-55" } });
    await letGo();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "4 invoices created" })));
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({
      title: "4 invoices created", description: "1 bill left for you to check: it says what it needs." }));
    expect(sent().map(([number]) => number)).toEqual(["J-1", "J-2", "J-3", "J-4"]);
    expect(within(row("J-55")).getByText(CHANGED)).toBeInTheDocument();
    // Its own Create sends it, once, as put right.
    hold = false;
    fireEvent.click(within(row("J-55").nextElementSibling as HTMLElement).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(within(row("J-55")).getByText("Created")).toBeInTheDocument());
    expect(sent().filter(([, name]) => name === "J-5.jpg")).toEqual([["J-55", "J-5.jpg"]]);
  });

  it("a number being retyped when its bill's turn comes isn't sent half-typed, and its box stays live", async () => {
    await aRunWithJ5Waiting();
    fireEvent.click(within(row("J-5")).getByRole("button", { name: "Review" }));
    const number = within(row("J-5").nextElementSibling as HTMLElement).getByLabelText("Bill number");
    // J-5 to J-55, the box's text selected: the first key leaves "J", and a create answers before the next.
    fireEvent.change(number, { target: { value: "J" } });
    await letGo();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "4 invoices created" })));
    expect(sent().map(([n]) => n)).toEqual(["J-1", "J-2", "J-3", "J-4"]);
    expect(within(row("J")).getByText(CHANGED)).toBeInTheDocument();
    expect(number).toBeEnabled();
    fireEvent.change(number, { target: { value: "J-55" } });
    expect(within(row("J-55").nextElementSibling as HTMLElement).getByLabelText("Bill number")).toHaveValue("J-55");
  });

  it("a weight being retyped when its turn comes isn't booked as far as it was typed: 10 g retyped 12.5 g isn't sent at 1 g", async () => {
    // A handwritten bill, no total or tax read: a weight changed leaves it ready.
    billOver = { line_items: [{ product_name: "Gold Ornaments 22K", quantity: 10, rate: 6000, hsn_code: "711319", gst_tax_rate: 0.03, amount: 0, unit: "gms" }],
      total_amount: 0, cgst_total: 0, sgst_total: 0 };
    await aRunWithJ5Waiting();
    fireEvent.click(within(row("J-5")).getByRole("button", { name: "Review" }));
    const qty = within(row("J-5").nextElementSibling as HTMLElement).getByLabelText("Qty");
    fireEvent.change(qty, { target: { value: "1" } });
    await letGo();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "4 invoices created" })));
    expect(creates()).toHaveLength(4);
    expect(within(row("J-5")).getByText(CHANGED)).toBeInTheDocument();
    expect(qty).toBeEnabled();
  });

  it("sends a waiting bill whose card was only opened, or its photo looked at", async () => {
    await aRunWithJ5Waiting();
    fireEvent.click(within(row("J-5")).getByRole("button", { name: "Review" }));
    await letGo();
    await waitFor(() => expect(creates()).toHaveLength(5));
    expect(sent()[4]).toEqual(["J-5", "J-5.jpg"]);
    await letGo();
    await waitFor(() => expect(within(row("J-5")).getByText("Created")).toBeInTheDocument());
  });

  it("holds the Creates of the page opened again during a run, so a bill put right there is booked once", async () => {
    // Asha signed in, her bills held while the app is open (A-19).
    localStorage.setItem("gst_last_user", "7");
    resetKeptReads(memoryReads());
    const first = await aRunWithJ5Waiting();
    // Off to Customers and back: the run goes on from the page left behind.
    first.unmount();
    page();
    fireEvent.click(within(row("J-5")).getByRole("button", { name: "Review" }));
    const card = row("J-5").nextElementSibling as HTMLElement;
    // Bill 5 was misread: 55. Its own Create waits for the run, as on the page that began it (A-14).
    fireEvent.change(within(card).getByLabelText("Bill number"), { target: { value: "J-55" } });
    expect(within(card).getByRole("button", { name: /^Create purchase/ })).toBeDisabled();
    expect(createReady(5)).toBeDisabled();
    await letGo();
    // Changed during the run, it's left to its card (RC2-1), whose Create is live once the run ends.
    await waitFor(() => expect(within(row("J-55")).getByText(CHANGED)).toBeInTheDocument());
    expect(creates()).toHaveLength(4);
    hold = false;
    fireEvent.click(within(row("J-55").nextElementSibling as HTMLElement).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(within(row("J-55")).getByText("Created")).toBeInTheDocument());
    // One photo, one bill: J-55, sent once.
    expect(sent().filter(([, name]) => name === "J-5.jpg")).toEqual([["J-55", "J-5.jpg"]]);
  });

  it("the run's toast counts the bills left as they stand at its end: one made ready meanwhile isn't left to check (re-check RC2-S2)", async () => {
    const read = server.post;
    // NOFIRM-9's firm wasn't found: it isn't ready at the press.
    server.post = (url, body) => url === "ai/invoice/process/" && nameOf(body).startsWith("NOFIRM")
      ? Promise.resolve({ data: { ...bill(nameOf(body).replace(".jpg", "")), matched_business: null, detected_type: null } })
      : read(url, body);
    const view = page();
    view.drop(...[1, 2, 3, 4].map((n) => photo(`J-${n}.jpg`, n)), photo("NOFIRM-9.jpg", 9));
    await waitFor(() => expect(createReady(4)).toBeEnabled(), { timeout: 5000 });
    hold = true;
    fireEvent.click(createReady(4));
    await waitFor(() => expect(creates()).toHaveLength(4));
    // Given its firm and type on its card while the run goes on.
    fireEvent.click(within(row("NOFIRM-9")).getByRole("button", { name: "Review" }));
    const card = row("NOFIRM-9").nextElementSibling as HTMLElement;
    fireEvent.change(within(card).getByLabelText("Firm"), { target: { value: "1" } });
    fireEvent.click(within(card).getByRole("button", { name: "Purchase" }));
    await letGo();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "4 invoices created" })));
    // "1 bill left for you to check: it says what it needs.", while its row was ready and the footer offered it.
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "4 invoices created", description: "Click an invoice number below to view." }));
    expect(screen.getByRole("button", { name: "Create the 1 ready bill" })).toBeEnabled();
  });

  it("a card whose Create is under way can't be removed or changed", async () => {
    const view = page();
    view.drop(photo("J-1.jpg"));
    const create = await screen.findByRole("button", { name: /^Create purchase/ });
    hold = true;
    fireEvent.click(create);
    await waitFor(() => expect(creates()).toHaveLength(1));
    // Removed then, it was booked with nothing left on the page to say so.
    expect(screen.queryByRole("button", { name: "Remove this bill" })).toBeNull();
    expect(screen.getByLabelText("Bill number")).toBeDisabled();
    expect(screen.getByLabelText("Firm")).toBeDisabled();
    await letGo();
    expect(await screen.findByText("Created")).toBeInTheDocument();
  });
});

describe("the table's rules no test held (review R4-9)", () => {
  it("the footer is off with no bill ready", async () => {
    const shown = server.post;
    // Both bills' totals differ from their lines: each needs a look.
    server.post = (url, body) => url === "ai/invoice/process/"
      ? Promise.resolve({ data: { ...bill(nameOf(body).replace(".jpg", "")), data: { ...bill("x").data, invoice_number: nameOf(body).replace(".jpg", ""), total_amount: 99000 } } })
      : shown(url, body);
    const view = page();
    view.drop(photo("J-1.jpg", 1), photo("J-2.jpg", 2));
    await waitFor(() => expect(within(row("J-2")).getByText(/^Total differs/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Create the 0 ready bills" })).toBeDisabled();
  });

  it("a card opened under its row closes once its bill is created: it's its row again", async () => {
    const view = page();
    view.drop(photo("J-1.jpg", 1), photo("J-2.jpg", 2));
    await waitFor(() => expect(createReady(2)).toBeEnabled(), { timeout: 5000 });
    fireEvent.click(within(row("J-1")).getByRole("button", { name: "Review" }));
    // The card's header names its photo; the row names the party.
    expect(screen.getByText("J-1.jpg")).toBeInTheDocument();
    fireEvent.click(within(row("J-1").nextElementSibling as HTMLElement).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(within(row("J-1")).getByText("Created")).toBeInTheDocument());
    expect(screen.queryByText("J-1.jpg")).toBeNull();
  });

  it("Create All's toast doesn't count a card whose own Create is under way as left to check", async () => {
    phone.on = true;
    const view = page();
    view.drop(photo("J-1.jpg", 1), photo("J-2.jpg", 2));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Create purchase/ })).toHaveLength(2));
    hold = true;
    fireEvent.click(screen.getAllByRole("button", { name: /^Create purchase/ })[0]);
    await waitFor(() => expect(creates()).toHaveLength(1));
    hold = false;
    fireEvent.click(screen.getByRole("button", { name: /^Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created" })));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created", description: "Click an invoice number below to view." }));
    await letGo();
  });
});

describe("two tabs: a bill created or removed in the other isn't created here (G5b's concern 4)", () => {
  it("Create All asks the device at each bill's turn, and leaves one it no longer holds, saying why", async () => {
    localStorage.setItem("gst_last_user", "7");
    const device = memoryReads();
    resetKeptReads(device);
    const view = page();
    view.drop(photo("J-1.jpg", 1), photo("J-2.jpg", 2));
    await waitFor(() => expect(createReady(2)).toBeEnabled(), { timeout: 5000 });
    await waitFor(() => expect(device.cards.size).toBe(2));
    // J-2 created in the other tab: gone from the device.
    const j2 = [...device.cards.values()].find((c) => c.extracted?.invoice_number === "J-2")!.id;
    device.cards.delete(j2);
    device.photos.delete(j2);
    fireEvent.click(createReady(2));
    await waitFor(() => expect(within(row("J-2")).getByText("Not created: Created or removed in another tab.")).toBeInTheDocument());
    expect(sent()).toEqual([["J-1", "J-1.jpg"]]);
  });
});

describe("Create's toasts say what was written (review R4's S-2)", () => {
  it("a bill Create finds on file isn't counted created", async () => {
    const answer = server.post;
    server.post = (url, body) => {
      if (url !== "ai/invoice/create/") return answer(url, body);
      server.posts.pop(); // counted again by answer()
      const number = JSON.parse(String((body as FormData).get("invoice_data"))).invoice_number;
      return number === "J-3" ? Promise.resolve({ data: { invoice_id: 53, invoice_number: "J-3", duplicate: true } }) : answer(url, body);
    };
    const view = page();
    view.drop(photo("J-1.jpg", 1), photo("J-2.jpg", 2), photo("J-3.jpg", 3));
    await waitFor(() => expect(createReady(3)).toBeEnabled(), { timeout: 5000 });
    fireEvent.click(createReady(3));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "2 invoices created, 1 already on file" })));
  });

  it("a bill between our firms whose sale was on file says only its purchase was written", async () => {
    const answer = server.post;
    server.post = (url, body) => {
      if (url === "ai/invoice/process/") {
        return answer(url, body).then((r) => ({ data: { ...(r as { data: object }).data, inter_firm: true,
          inter_firm_buyer_business: { id: 2, name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }, detected_type: "outward" } }));
      }
      return Promise.resolve({ data: { invoice_id: 53, invoice_number: "J-1", duplicate: true, inward_invoice_id: 54, inward_duplicate: false } });
    };
    const view = page();
    view.drop(photo("J-1.jpg", 1));
    fireEvent.click(await screen.findByRole("button", { name: /^Create sale and purchase/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Inter-firm: the sale was on file already; its purchase created",
      description: "A sale for KIRAN GOLD HOUSE and a purchase for AARAV JEWELLERS, #J-1" })));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Inter-firm: 2 entries created" }));
  });
});

describe("a bill's one firm is its card's (review R4-3)", () => {
  it("a firm un-picked on the card leaves the bill out of Ready and Create All, its row saying so", async () => {
    const view = page();
    view.drop(photo("A-1.jpg", 1), photo("B-1.jpg", 2));
    await waitFor(() => expect(createReady(2)).toBeEnabled(), { timeout: 5000 });
    fireEvent.click(within(row("A-1")).getByRole("button", { name: "Review" }));
    const card = row("A-1").nextElementSibling as HTMLElement;
    fireEvent.change(within(card).getByLabelText("Firm"), { target: { value: "" } });
    expect(within(card).getByRole("button", { name: /^Create purchase/ })).toBeDisabled();
    expect(within(row("A-1")).getByText("Pick a firm")).toBeInTheDocument();
    expect(within(row("A-1")).getByText("No firm: pick one")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create the 1 ready bill" }));
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(sent()).toEqual([["B-1", "B-1.jpg"]]);
  });
});

describe("reads this device can't keep are said in every view (review R4-7)", () => {
  const notKept = () => toast.mock.calls.filter(([t]) => t.description === "Some reads aren't kept on this device: closing this tab loses them.");

  it("a phone, with no footer, says it once in a toast", async () => {
    // A WebView with no IndexedDB, or a phone too full for the photo: closing the app loses the reads.
    localStorage.setItem("gst_last_user", "7");
    resetKeptReads(null);
    phone.on = true;
    const view = page();
    view.drop(photo("J-1.jpg", 1));
    await screen.findByRole("button", { name: /^Create purchase/ });
    view.drop(photo("J-2.jpg", 2));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Create purchase/ })).toHaveLength(2));
    expect(notKept()).toHaveLength(1);
  });

  it("the table's footer says it, so no toast does", async () => {
    localStorage.setItem("gst_last_user", "7");
    resetKeptReads(null);
    const view = page();
    view.drop(photo("J-1.jpg", 1), photo("J-2.jpg", 2));
    await waitFor(() => expect(createReady(2)).toBeEnabled(), { timeout: 5000 });
    expect(screen.getByText("Some reads aren't kept on this device: closing this tab loses them.")).toBeInTheDocument();
    expect(notKept()).toHaveLength(0);
  });
});

describe("each bill is read once, whichever reader takes it (review R4-2 = R2-I1)", () => {
  /** Reads held until answered, each answer in the order it was sent. */
  let reads: Array<{ name: string; answer: () => void }> = [];
  beforeEach(() => {
    reads = [];
    server.post = (url, body) => {
      if (url !== "ai/invoice/process/") return Promise.resolve({ data: { invoice_id: 1, invoice_number: "x" } });
      const name = nameOf(body);
      return new Promise((resolve) => { reads.push({ name, answer: () => resolve({ data: bill(name.replace(".jpg", "")) }) }); });
    };
  });
  const readsOf = (name: string) => reads.filter((r) => r.name === name).length;
  const photos = (n: number) => Array.from({ length: n }, (_, i) => photo(`bill-${i + 1}.jpg`, i + 1));

  it("a drop of 10 with 'Process 6 with AI' pressed while 4 are being read gives 10 reads, React scheduling as a browser does", async () => {
    // No act() round the answers: a store's update renders at once, its effects in the same task, as in a browser.
    const flag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = flag.IS_REACT_ACT_ENVIRONMENT;
    flag.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      phone.on = true;
      const later = () => new Promise((r) => setTimeout(r, 5));
      const until = async (test: () => boolean) => { for (let i = 0; i < 400 && !test(); i++) await later(); };
      const view = page();
      view.drop(...photos(10));
      await until(() => reads.length === 4);
      fireEvent.click(screen.getByRole("button", { name: "Process 6 with AI" }));
      await until(() => reads.length === 8);
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < reads.length; i++) {
          reads[i].answer();
          for (let k = 0; k < 4; k++) await later();
        }
      }
      await until(() => screen.queryAllByRole("button", { name: /^Create purchase/ }).length === 10);
      expect(reads.map((r) => r.name).sort()).toEqual(photos(10).map((f) => f.name).sort());
    } finally {
      flag.IS_REACT_ACT_ENVIRONMENT = before;
    }
  }, 20_000);

  it("a card put right after its read keeps what was put right: no second answer lands on it", async () => {
    const view = page();
    view.drop(...photos(12));
    await waitFor(() => expect(reads).toHaveLength(4));
    fireEvent.click(screen.getByRole("button", { name: "Process 8 with AI" }));
    await waitFor(() => expect(reads).toHaveLength(8));
    // The page's own first four answered, then the first of the button's.
    for (const r of reads.slice(0, 4)) r.answer();
    await waitFor(() => expect(screen.queryAllByText(/^bill-[1-4]$/)).toHaveLength(4));
    reads.find((r) => r.name === "bill-5.jpg")!.answer();
    // bill-9's first read answered, its card opened and its number put right.
    await waitFor(() => expect(readsOf("bill-9.jpg")).toBeGreaterThan(0));
    reads.find((r) => r.name === "bill-9.jpg")!.answer();
    await waitFor(() => expect(within(table()).getByText("bill-9", { selector: "td, td *" })).toBeInTheDocument());
    fireEvent.click(within(row("bill-9")).getByRole("button", { name: "Review" }));
    fireEvent.change(within(row("bill-9").nextElementSibling as HTMLElement).getByLabelText("Bill number"), { target: { value: "B-9" } });
    // Everything else answered, as often as it was asked for.
    for (let round = 0; round < 3; round++) {
      await act(async () => { for (const r of [...reads]) r.answer(); });
    }
    await waitFor(() => expect(within(table()).queryAllByText(/^(bill-\d+|B-9)$/, { selector: "td, td *" })).toHaveLength(12));
    expect(within(table()).getByText("B-9", { selector: "td, td *" })).toBeInTheDocument();
    expect(readsOf("bill-9.jpg")).toBe(1);
    expect(reads).toHaveLength(12);
  });
});
