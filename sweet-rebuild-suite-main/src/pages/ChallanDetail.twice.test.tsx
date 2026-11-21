/**
 * W-16 (the breaker walkthrough): a double-click on the challan's "Mark all back" sent two requests and showed two
 * toasts, the second as "Came back…" for the unticked pieces. Each of Mark all back, Mark back and Undo sends one
 * request while one is out, on a phone and on a laptop, and the dialog's button does nothing as the dialog fades out.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import ChallanDetail from "./ChallanDetail";

const { server, phone, toast } = vi.hoisted(() => ({
  server: { challan: null as unknown, posts: [] as Array<[string, unknown]> },
  phone: { on: false },
  toast: vi.fn(),
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => Promise.resolve({ data: url === "delivery-challans/14/" ? server.challan : {} }),
    post: (url: string, body: unknown) => {
      server.posts.push([url, body]);
      return Promise.resolve({ data: server.challan });
    },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true, canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const line = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id, product_name: name, hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "10.000", rate: "7400.000",
  cgst: "1110.000", sgst: "1110.000", igst: "0.000", amount: "76220.00", taxable: "74000.00", position: id, state: "with_buyer",
  invoice: null, invoice_number: "", invoice_date: null, returned_on: null, ...extra,
});
const lines = [
  line(101, "Gold necklace 22K"), line(102, "Gold bangles 22K (pair)"), line(103, "Diamond ring 18K"),
  line(105, "Gold earrings 22K", { state: "returned", returned_on: "2026-11-19" }),
];
const challan = {
  id: 14, business: 1, business_name: "KIRAN JEWELLERS", customer: 7, party_name: "Mehta Jewels", party_address: "Johari Bazaar, Jaipur",
  party_gstin: "08AABFM2231K1ZC", party_state: "Rajasthan", place_of_supply: "08", challan_number: "DC/2026-27/14",
  challan_date: "2026-11-18", note: "", lines, pieces: 4, with_buyer: 3, value: "0", value_with_buyer: "0", status: "open",
  due_date: "2027-05-18", created_by_name: "Kiran", created_at: "", updated_at: "",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00+05:30") });
  server.challan = challan;
  server.posts = [];
  phone.on = false;
  toast.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderChallan = () => renderRoutes([{ path: "/billing/challan/:id", element: <ChallanDetail /> }], ["/billing/challan/14"]);
/** Two presses before the page draws the first: what a double-click can be. */
const doubleClick = (el: HTMLElement) => act(() => { el.click(); el.click(); });
/** One request out and one toast shown, once the answer is in. */
async function sentOnce(body: unknown) {
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 30));
  expect(server.posts).toEqual([["delivery-challans/14/return_lines/", body]]);
  expect(toast).toHaveBeenCalledTimes(1);
}

describe.each([["a laptop", false], ["a phone", true]])("a challan's page on %s, pressed twice (W-16)", (_where, onPhone) => {
  beforeEach(() => { phone.on = onPhone; });

  it("sends Mark all back once", async () => {
    renderChallan();
    fireEvent.click(await screen.findByRole("button", { name: /All came back/ }));
    doubleClick(await screen.findByRole("button", { name: "Mark all back" }));
    await sentOnce({ all: true, returned_on: "2026-11-20" });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "All pieces back on 20 Nov 2026" }));
  });

  it("sends Mark back once", async () => {
    renderChallan();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Kept: Gold bangles 22K (pair)" }));
    fireEvent.click(screen.getByRole("button", { name: "Came back…" }));
    doubleClick(await screen.findByRole("button", { name: "Mark back" }));
    await sentOnce({ line_ids: [101, 103], returned_on: "2026-11-20" });
  });

  it("sends Undo once", async () => {
    renderChallan();
    doubleClick(await screen.findByRole("button", { name: "Undo: Gold earrings 22K came back" }));
    await sentOnce({ line_ids: [105], returned_on: null });
  });
});

describe("the challan's dialog as it fades out (W-16)", () => {
  // The dialog stays on screen while its closing animation runs, as in a browser (jsdom runs none): Radix keeps it
  // mounted until the animation ends.
  beforeEach(() => {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
      const styles = real(el, pseudo);
      if (el.getAttribute("role") !== "alertdialog") return styles;
      return new Proxy(styles, {
        get: (target, key) => (key === "animationName" ? (el.getAttribute("data-state") === "closed" ? "exit" : "enter")
          : Reflect.get(target, key, target)),
      });
    });
  });

  it.each([["a laptop", false], ["a phone", true]])("sends nothing more on a second press of Mark all back, on %s", async (_where, onPhone) => {
    phone.on = onPhone;
    renderChallan();
    fireEvent.click(await screen.findByRole("button", { name: /All came back/ }));
    const dialog = await screen.findByRole("alertdialog");
    const markAll = within(dialog).getByRole("button", { name: "Mark all back" });
    fireEvent.click(markAll);
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    // Still on screen, closing: the second press of a double-click lands here.
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute("data-state", "closed");
    fireEvent.click(within(dialog).getByRole("button", { name: /Mark (all )?back/ }));
    await new Promise((r) => setTimeout(r, 30));
    expect(server.posts).toEqual([["delivery-challans/14/return_lines/", { all: true, returned_on: "2026-11-20" }]]);
    expect(toast).toHaveBeenCalledTimes(1);
  });
});
