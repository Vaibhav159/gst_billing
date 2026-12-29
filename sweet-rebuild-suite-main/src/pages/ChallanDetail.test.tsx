/**
 * A challan's page (board 3; phone: board 2, right). "All came back" is one tap with a date: about 95% of approval
 * pieces come back unbilled. A tick is for a piece kept: "Make bill" opens the bill form with the ticked pieces at their
 * kept weights, and "Came back…" marks the unticked pieces still with the buyer (R2-F12).
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import ChallanDetail from "./ChallanDetail";

const { server, phone, perm, toast } = vi.hoisted(() => ({
  server: { challan: null as unknown, after: null as unknown, posts: [] as Array<[string, unknown]>, deletes: [] as string[], refuse: null as unknown },
  phone: { on: false },
  perm: { canCreate: true, canDelete: true },
  toast: vi.fn(),
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => Promise.resolve({ data: url === "delivery-challans/14/" ? server.challan : {} }),
    post: (url: string, body: unknown) => {
      server.posts.push([url, body]);
      return server.refuse ? Promise.reject(server.refuse) : Promise.resolve({ data: server.after ?? server.challan });
    },
    delete: (url: string) => { server.deletes.push(url); return Promise.resolve({ status: 204 }); },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

type Line = Record<string, unknown>;
const line = (id: number, name: string, quantity: string, rate: string, taxable: string, half: string, extra: Line = {}): Line => ({
  id, product_name: name, hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity, rate, cgst: half, sgst: half,
  igst: "0.000", amount: String(Number(taxable) + 2 * Number(half)), taxable, position: id, state: "with_buyer",
  invoice: null, invoice_number: "", invoice_date: null, returned_on: null, ...extra,
});
const necklace = line(101, "Gold necklace 22K", "24.180", "7400.000", "178932.00", "2683.980");
const bangles = line(102, "Gold bangles 22K (pair)", "20.800", "7400.000", "153920.00", "2308.800");
const ring = line(103, "Diamond ring 18K", "4.020", "15525.000", "62410.50", "936.160");
const chain = line(104, "Gold chain 22K", "12.050", "7400.000", "89170.00", "1337.550", { state: "billed", invoice: 900, invoice_number: "212", invoice_date: "2026-11-19" });
const earrings = line(105, "Gold earrings 22K", "6.310", "7400.000", "46694.00", "700.410", { state: "returned", returned_on: "2026-11-19" });

const challan = (lines: Line[]) => ({
  id: 14, business: 1, business_name: "KIRAN JEWELLERS", customer: 7, party_name: "Mehta Jewels", party_address: "Johari Bazaar, Jaipur",
  party_gstin: "08AABFM2231K1ZC", party_state: "Rajasthan", place_of_supply: "08", challan_number: "DC/2026-27/14",
  challan_date: "2026-11-18", note: "courier · AWB 7741 2208", lines, pieces: lines.length,
  with_buyer: lines.filter((l) => l.state === "with_buyer").length, value: "0", value_with_buyer: "0",
  status: lines.some((l) => l.state === "with_buyer") ? "open" : "closed", due_date: "2027-05-18",
  created_by_name: "Kiran", created_at: "", updated_at: "",
});

function NewBill() {
  const state = useLocation().state as { fromChallan?: unknown } | null;
  return <pre data-testid="new-bill">{JSON.stringify(state?.fromChallan)}</pre>;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00+05:30") });
  server.challan = challan([necklace, bangles, ring, chain, earrings]);
  server.after = null;
  server.posts = [];
  server.deletes = [];
  server.refuse = null;
  phone.on = false;
  perm.canCreate = true;
  perm.canDelete = true;
});
afterEach(() => vi.useRealTimers());

function renderChallan() {
  return renderRoutes([
    { path: "/billing/challan/:id", element: <ChallanDetail /> },
    { path: "/billing/invoice/add", element: <NewBill /> },
  ], ["/billing/challan/14"]);
}
const row = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;

describe("a challan's page", () => {
  it("shows the firm, the party with GSTIN, the date with the note, the place, the bill-due date and the pieces", async () => {
    renderChallan();
    expect(await screen.findByText("Open · 3 of 5 pieces with the buyer")).toBeInTheDocument();
    expect(screen.getByText("KIRAN JEWELLERS")).toBeInTheDocument();
    expect(screen.getByText("08AABFM2231K1ZC")).toBeInTheDocument();
    expect(screen.getByText("courier · AWB 7741 2208")).toBeInTheDocument();
    expect(screen.getByText("Rajasthan (08)")).toBeInTheDocument();
    expect(screen.getByText("Bill due by").parentElement).toHaveTextContent("18 May 2027for pieces not back (6 months)");
    expect(screen.getByRole("link", { name: /Print challan/ })).toHaveAttribute("href", "/billing/challan/14/print");
  });

  it("links a billed piece to its bill and shows a returned piece's date", async () => {
    renderChallan();
    await screen.findByText("Gold chain 22K");
    expect(within(row("Gold chain 22K")).getByRole("link", { name: "bill 212" })).toHaveAttribute("href", "/billing/invoice/900");
    expect(row("Gold earrings 22K")).toHaveTextContent("Came back 19 Nov");
    // Only a piece with the buyer can be ticked.
    expect(within(row("Gold chain 22K")).queryByRole("checkbox")).toBeNull();
    expect(within(row("Gold earrings 22K")).queryByRole("checkbox")).toBeNull();
  });

  it("marks every piece back in one tap, on today or a date picked", async () => {
    server.after = challan([necklace, bangles, ring, chain, earrings].map((l) => (l.state === "with_buyer" ? { ...l, state: "returned", returned_on: "2026-11-19" } : l)));
    renderChallan();
    fireEvent.click(await screen.findByRole("button", { name: /All came back/ }));
    const date = await screen.findByLabelText("Came back on");
    expect(date).toHaveValue("2026-11-20");
    fireEvent.change(date, { target: { value: "2026-11-19" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark all back" }));
    await waitFor(() => expect(server.posts).toEqual([["delivery-challans/14/return_lines/", { all: true, returned_on: "2026-11-19" }]]));
    expect(await screen.findByText("Closed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /All came back/ })).toBeNull();
  });

  it("marks the unticked pieces back with Came back…, the ticked ones being kept", async () => {
    renderChallan();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Kept: Gold bangles 22K (pair)" }));
    // Half the bangles kept: that piece isn't marked back whole.
    fireEvent.change(screen.getByRole("textbox", { name: "Kept weight, Gold bangles 22K (pair)" }), { target: { value: "10.4" } });
    expect(screen.getByText(/pieces? ticked/).closest("span")).toHaveTextContent("Came back… marks the other 2");
    fireEvent.click(screen.getByRole("button", { name: "Came back…" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask).toHaveTextContent("Mark the 2 unticked pieces as came back from Mehta Jewels. The 1 ticked piece, kept, stays with the buyer until billed.");
    expect(within(ask).getByLabelText("Came back on")).toHaveValue("2026-11-20");
    fireEvent.click(screen.getByRole("button", { name: "Mark back" }));
    await waitFor(() => expect(server.posts).toEqual([["delivery-challans/14/return_lines/", { line_ids: [101, 103], returned_on: "2026-11-20" }]]));
  });

  it("offers Came back… only with a piece ticked as kept and another still with the buyer", async () => {
    renderChallan();
    const comeBack = await screen.findByRole("button", { name: "Came back…" });
    expect(comeBack).toBeDisabled();
    expect(screen.getByText("Tick the pieces kept. Came back… then marks the others back.")).toBeInTheDocument();
    for (const name of ["Gold necklace 22K", "Gold bangles 22K (pair)", "Diamond ring 18K"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: `Kept: ${name}` }));
    }
    expect(comeBack).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Kept: Diamond ring 18K" }));
    expect(comeBack).toBeEnabled();
  });

  // R2-F10: a came-back day can't be one to come.
  it("won't mark pieces back on a day after today", async () => {
    renderChallan();
    fireEvent.click(await screen.findByRole("button", { name: /All came back/ }));
    const date = await screen.findByLabelText("Came back on");
    expect(date).toHaveAttribute("max", "2026-11-20");
    fireEvent.change(date, { target: { value: "2026-11-21" } });
    expect(screen.getByText("Pieces can't come back after today.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark all back" })).toBeDisabled();
  });

  // R2-F15: the server's refusal read "returned_on: …".
  it("shows a refusal in the server's words, without the field's name", async () => {
    server.refuse = { response: { status: 400, data: { returned_on: ["Pieces can't come back before the challan's date."] } } };
    renderChallan();
    fireEvent.click(await screen.findByRole("button", { name: /All came back/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Mark all back" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Couldn't mark the pieces", description: "Pieces can't come back before the challan's date." })));
  });

  // R2-F17: a billed row's kept weight and value were blank.
  it("shows a billed piece's kept weight and value", async () => {
    renderChallan();
    await screen.findByText("Gold chain 22K");
    const cells = within(row("Gold chain 22K")).getAllByRole("cell").map((c) => c.textContent);
    expect(cells.slice(3, 7)).toEqual(["12.050 gms", "12.050 gms", "₹7,400.00", "₹89,170"]);
  });

  it("puts a returned piece with the buyer again with Undo", async () => {
    renderChallan();
    fireEvent.click(await screen.findByRole("button", { name: "Undo: Gold earrings 22K came back" }));
    await waitFor(() => expect(server.posts).toEqual([["delivery-challans/14/return_lines/", { line_ids: [105], returned_on: null }]]));
  });

  it("opens the bill form with the ticked pieces at their kept weights", async () => {
    renderChallan();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Kept: Gold necklace 22K" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Kept: Gold bangles 22K (pair)" }));
    const bangleWeight = screen.getByRole("textbox", { name: "Kept weight, Gold bangles 22K (pair)" });
    expect(bangleWeight).toHaveValue("20.800");
    fireEvent.change(bangleWeight, { target: { value: "10.4" } });
    expect(row("Gold bangles 22K (pair)")).toHaveTextContent("Part kept: the other 10.400 gms stays with the buyer");
    expect(row("Gold bangles 22K (pair)")).toHaveTextContent("₹76,960");
    expect(screen.getByText(/pieces ticked/).closest("span")).toHaveTextContent("2 pieces ticked · ₹2,55,892 before tax");
    fireEvent.click(screen.getByRole("button", { name: "Make bill for kept pieces →" }));
    expect(JSON.parse((await screen.findByTestId("new-bill")).textContent || "null")).toEqual({
      challanId: 14, challanNumber: "DC/2026-27/14", lines: [{ id: 101, quantity: "24.180" }, { id: 102, quantity: "10.400" }],
    });
  });

  it.each([["21", "At most 20.800 gms."], ["0", "More than 0."], ["1.2345", "Give a number, to 3 decimals at most."]])(
    "won't bill a kept weight of %s", async (typed, problem) => {
      renderChallan();
      fireEvent.click(await screen.findByRole("checkbox", { name: "Kept: Gold bangles 22K (pair)" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Kept weight, Gold bangles 22K (pair)" }), { target: { value: typed } });
      expect(within(row("Gold bangles 22K (pair)")).getByRole("alert")).toHaveTextContent(problem);
      expect(screen.getByRole("button", { name: "Make bill for kept pieces →" })).toBeDisabled();
    });

  it("locks Edit and hides Delete once a piece is billed or back", async () => {
    renderChallan();
    expect(await screen.findByText("Edit (locked)")).toHaveAttribute("title", "A challan can be changed until a piece is billed or comes back");
    expect(screen.queryByRole("link", { name: /Edit/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });

  it("edits and, for an admin, deletes one with nothing billed or back, after a confirm", async () => {
    server.challan = challan([necklace, bangles]);
    const { router } = renderChallan();
    expect(await screen.findByRole("link", { name: /Edit/ })).toHaveAttribute("href", "/billing/challan/edit/14");
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(server.deletes).toEqual(["delivery-challans/14/"]));
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/billing/invoice/list?tab=challans"));
  });

  it("gives an editor no Delete, and a viewer no ticks or actions", async () => {
    server.challan = challan([necklace, bangles]);
    perm.canDelete = false;
    const { unmount } = renderChallan();
    expect(await screen.findByRole("link", { name: /Edit/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    unmount();
    perm.canCreate = false;
    renderChallan();
    await screen.findByText("Gold necklace 22K");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /All came back/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Came back…" })).toBeNull();
  });

  it("on a phone, keeps All came back to hand and Came back… and Make bill (n) in a bottom bar", async () => {
    phone.on = true;
    renderChallan();
    expect(await screen.findByRole("button", { name: /All came back/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Kept: Gold necklace 22K" }));
    const bar = screen.getByRole("button", { name: "Make bill (1)" }).parentElement as HTMLElement;
    expect(bar).toHaveClass("fixed");
    expect(within(bar).getByRole("button", { name: "Came back…" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Make bill (1)" }));
    expect(JSON.parse((await screen.findByTestId("new-bill")).textContent || "null").lines).toEqual([{ id: 101, quantity: "24.180" }]);
  });
});
