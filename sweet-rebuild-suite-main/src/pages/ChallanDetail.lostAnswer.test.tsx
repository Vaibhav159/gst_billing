/**
 * The scoped review's RW-5: Mark all back, Mark back and Undo had no time limit, so one never answered held every action
 * on the challan's page until a reload, and a lost answer said "Couldn't mark the pieces" when they may have been. Each
 * now waits as a bill's save does (45 s); a lost answer says the pieces may be marked, and the page reads the challan
 * again to show what is on file. Marking them again is safe: the server marks only pieces not marked.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import ChallanDetail from "./ChallanDetail";

type Line = Record<string, unknown>;
const { server, get, post, toast } = vi.hoisted(() => {
  const server = {
    challan: null as unknown,
    // What the server holds once the press went in; null: the press never reached it.
    after: null as unknown,
    answer: "now" as "now" | "502" | "never" | "refused",
    // Reads of the challan held until the test gives their answer.
    holdReads: false,
    heldReads: [] as Array<(challan: unknown) => void>,
  };
  return {
    server,
    toast: vi.fn(),
    get: vi.fn((url: string) => {
      if (url !== "delivery-challans/14/") return Promise.resolve({ data: {} });
      if (server.holdReads) return new Promise((resolve) => server.heldReads.push((challan) => resolve({ data: challan })));
      return Promise.resolve({ data: server.challan });
    }),
    post: vi.fn((_url: string, _body: unknown, _config?: { timeout?: number }) => {
      if (server.answer === "refused") return Promise.reject({ response: { status: 400, data: { returned_on: ["Pieces can't come back after today, 20 Nov 2026."] } } });
      if (server.after) server.challan = server.after;
      if (server.answer === "502") return Promise.reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
      if (server.answer === "never") return Promise.reject(Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" }));
      return Promise.resolve({ data: server.challan });
    }),
  };
});

vi.mock("@/utils/api", () => ({ default: { get, post } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true, canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const line = (id: number, name: string, extra: Line = {}): Line => ({
  id, product_name: name, hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "10.000", rate: "7400.000",
  cgst: "1110.000", sgst: "1110.000", igst: "0.000", amount: "76220.00", taxable: "74000.00", position: id, state: "with_buyer",
  invoice: null, invoice_number: "", invoice_date: null, returned_on: null, ...extra,
});
const back = (on: string | null) => (on ? { state: "returned", returned_on: on } : {});
const challan = (lines: Line[]) => ({
  id: 14, business: 1, business_name: "KIRAN JEWELLERS", customer: 7, party_name: "Mehta Jewels", party_address: "Johari Bazaar, Jaipur",
  party_gstin: "08AABFM2231K1ZC", party_state: "Rajasthan", place_of_supply: "08", challan_number: "DC/2026-27/14",
  challan_date: "2026-11-18", note: "", lines, pieces: lines.length, with_buyer: lines.filter((l) => l.state === "with_buyer").length,
  value: "0", value_with_buyer: "0", status: lines.some((l) => l.state === "with_buyer") ? "open" : "closed", due_date: "2027-05-18",
  created_by_name: "Kiran", created_at: "", updated_at: "",
});
// The necklace and the bangles with the buyer, the earrings back on 19 Nov.
const before = challan([line(101, "Gold necklace 22K"), line(102, "Gold bangles 22K (pair)"), line(105, "Gold earrings 22K", back("2026-11-19"))]);

const UNHEARD = "The answer didn't come back, so the pieces may be marked. The challan is read again to show what is on file.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00+05:30") });
  Object.assign(server, { challan: before, after: null, answer: "now", holdReads: false, heldReads: [] });
  get.mockClear();
  post.mockClear();
  toast.mockClear();
});
afterEach(() => vi.useRealTimers());

const renderChallan = () => renderRoutes([{ path: "/billing/challan/:id", element: <ChallanDetail /> }], ["/billing/challan/14"]);
const row = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
const reads = () => get.mock.calls.filter((c) => c[0] === "delivery-challans/14/").length;

const presses = [
  {
    what: "Mark all back",
    press: async () => {
      fireEvent.click(await screen.findByRole("button", { name: /All came back/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Mark all back" }));
    },
    body: { all: true, returned_on: "2026-11-20" },
    after: challan([line(101, "Gold necklace 22K", back("2026-11-20")), line(102, "Gold bangles 22K (pair)", back("2026-11-20")), line(105, "Gold earrings 22K", back("2026-11-19"))]),
    shown: () => {
      expect(screen.getByText("Closed")).toBeInTheDocument();
      expect(row("Gold necklace 22K")).toHaveTextContent("Came back 20 Nov");
    },
  },
  {
    what: "Mark back",
    press: async () => {
      fireEvent.click(await screen.findByRole("checkbox", { name: "Kept: Gold bangles 22K (pair)" }));
      fireEvent.click(screen.getByRole("button", { name: "Came back…" }));
      fireEvent.click(await screen.findByRole("button", { name: "Mark back" }));
    },
    body: { line_ids: [101], returned_on: "2026-11-20" },
    after: challan([line(101, "Gold necklace 22K", back("2026-11-20")), line(102, "Gold bangles 22K (pair)"), line(105, "Gold earrings 22K", back("2026-11-19"))]),
    shown: () => {
      expect(row("Gold necklace 22K")).toHaveTextContent("Came back 20 Nov");
      expect(row("Gold bangles 22K (pair)")).toHaveTextContent("With the buyer");
    },
  },
  {
    what: "Undo",
    press: async () => fireEvent.click(await screen.findByRole("button", { name: "Undo: Gold earrings 22K came back" })),
    body: { line_ids: [105], returned_on: null },
    after: challan([line(101, "Gold necklace 22K"), line(102, "Gold bangles 22K (pair)"), line(105, "Gold earrings 22K")]),
    shown: () => expect(row("Gold earrings 22K")).toHaveTextContent("With the buyer"),
  },
];

describe.each(presses)("$what, its answer lost (review RW-5)", ({ press, body, after, shown }) => {
  it.each([["a 502", "502"], ["no answer in the time limit", "never"]] as const)("on %s, says the pieces may be marked and shows the challan as on file", async (_how, answer) => {
    renderChallan();
    await screen.findByText("Gold necklace 22K");
    Object.assign(server, { after, answer });
    await press();
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "The pieces may be marked", description: UNHEARD, duration: 12000 }));
    await waitFor(shown);
    expect(reads()).toBe(2);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't mark the pieces" }));
    // The bills' time limit (W-7).
    expect(post.mock.calls).toEqual([["delivery-challans/14/return_lines/", body, { timeout: 45000 }]]);
  });
});

describe("the challan's page, after a lost answer (review RW-5)", () => {
  it("keeps today's words for a refusal, and doesn't read the challan again", async () => {
    renderChallan();
    server.answer = "refused";
    await presses[0].press();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't mark the pieces", variant: "destructive" })));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(reads()).toBe(1);
  });

  it("shows a press made since over the challan read again", async () => {
    renderChallan();
    await screen.findByText("Gold necklace 22K");
    // Undo's answer is lost before the server marks anything, and the challan read again is slow to come.
    Object.assign(server, { answer: "502", holdReads: true });
    await presses[2].press();
    await waitFor(() => expect(server.heldReads).toHaveLength(1));
    // Undo again, answered: the earrings are with the buyer.
    Object.assign(server, { answer: "now", after: presses[2].after });
    fireEvent.click(within(row("Gold earrings 22K")).getByRole("button", { name: "Undo: Gold earrings 22K came back" }));
    await waitFor(() => expect(row("Gold earrings 22K")).toHaveTextContent("With the buyer"));
    // The read from before it comes now, with the earrings back: it is not shown.
    await act(async () => { server.heldReads.splice(0).forEach((answer) => answer(before)); await new Promise((r) => setTimeout(r, 30)); });
    expect(row("Gold earrings 22K")).toHaveTextContent("With the buyer");
  });
});
