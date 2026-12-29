/**
 * An edit to the details bills not yet filed carry asks whether it was a mistake (review of B-27). A typo put right
 * reaches those bills; a buyer who moved or re-registered keeps them as they were made. The server asks; the form
 * puts the question and sends the answer.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";
import { renderRoutes } from "@/test/renderRoutes";

const { update, data } = vi.hoisted(() => ({
  update: vi.fn(),
  data: { customers: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN", address: "Old Bazaar", mobile_number: "", businesses: [] }] },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: data.customers, create: vi.fn(), update }),
  useCustomer: (id?: string) => ({ item: data.customers.find((c) => c.id === String(id)), isLoading: false }),
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: [] }),
}));
// The form reads who may merge (D-26).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

afterEach(() => update.mockReset());

const asks = { response: { status: 409, data: {
  error: "2 bills not yet filed carry the old address.", needs_choice: true, bills: 2,
  changes: { address: ["Old Bazaar", "New Road"] }, fills: {},
} } };
const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const question = () => screen.queryByRole("dialog", { name: "Were the old details a mistake?" });

async function saveANewAddress() {
  renderRoutes([{ element: <Layout />, children: [
    { path: "/billing/customer/edit/:id", element: <CustomerForm /> },
    { path: "/billing/customer/list", element: <p>The list</p> },
  ] }], ["/billing/customer/edit/5"]);
  fireEvent.change(await screen.findByDisplayValue("Old Bazaar"), { target: { value: "New Road" } });
  fireEvent.click(screen.getByRole("button", { name: /Update Customer/ }));
  await waitFor(() => expect(question()).not.toBeNull());
}

describe("an edit to details unfiled bills carry", () => {
  it("asks whether the old details were a mistake, naming each", async () => {
    update.mockRejectedValueOnce(asks);
    await saveANewAddress();
    expect(question()).toHaveTextContent("2 bills not yet filed carry LOCAL BUYER's old address.");
    expect(within(question()!).getByRole("row", { name: /^Address/ })).toHaveTextContent("AddressOld Bazaar → New Road");
    expect(question()).not.toHaveTextContent("one at a time");
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1]).not.toHaveProperty("reach_bills");
  });

  it('sends "a mistake": the bills take the new details', async () => {
    update.mockRejectedValueOnce(asks).mockResolvedValueOnce(undefined);
    await saveANewAddress();
    fireEvent.click(within(question()!).getByRole("button", { name: /Yes: it was a mistake/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]).toEqual(["5", expect.objectContaining({ address: "New Road", reach_bills: true })]);
    expect(await screen.findByText("The list")).toBeInTheDocument();
  });

  it('sends "a change from now on": the bills keep theirs', async () => {
    update.mockRejectedValueOnce(asks).mockResolvedValueOnce(undefined);
    await saveANewAddress();
    fireEvent.click(within(question()!).getByRole("button", { name: /No: a change from now on/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]).toEqual(["5", expect.objectContaining({ address: "New Road", reach_bills: false })]);
  });

  it("Cancel and Escape keep the form, saving nothing", async () => {
    update.mockRejectedValue(asks);
    await saveANewAddress();
    fireEvent.click(within(question()!).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(question()).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Update Customer/ }));
    await waitFor(() => expect(question()).not.toBeNull());
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(question()).toBeNull());
    expect(update).toHaveBeenCalledTimes(2);
    expect(screen.getByDisplayValue("New Road")).toBeInTheDocument();
  });

  it("says what reaches the bills either way, and how to answer for some changes only", async () => {
    update.mockRejectedValueOnce({ response: { status: 409, data: {
      ...asks.response.data, error: "", changes: { name: ["LOCAL BUYER", "LOCAL BUYERS"], address: ["Old Bazaar", "New Road"] },
      fills: { gst_number: ["08AAGPL3375F1Z", "08AAGPL3375F1ZO"] },
    } } });
    await saveANewAddress();
    expect(question()).toHaveTextContent("2 bills not yet filed carry LOCAL BUYER's old name and address.");
    expect(within(question()!).getByRole("row", { name: /^GSTIN/ })).toHaveTextContent("GSTIN08AAGPL3375F1Z → 08AAGPL3375F1ZO (either way)");
    expect(question()).toHaveTextContent("If only some of these were mistakes, Cancel and save them one at a time.");
  });

  it("shows a detail taken away as none", async () => {
    update.mockRejectedValueOnce({ response: { status: 409, data: { ...asks.response.data, changes: { gst_number: ["08CCCCC0000C1Z5", ""] } } } });
    await saveANewAddress();
    expect(within(question()!).getByRole("row", { name: /^GSTIN/ })).toHaveTextContent("GSTIN08CCCCC0000C1Z5 → none");
  });

  it("says one bill as one", async () => {
    update.mockRejectedValueOnce({ response: { status: 409, data: { ...asks.response.data, bills: 1 } } });
    await saveANewAddress();
    expect(question()).toHaveTextContent("1 bill not yet filed carries LOCAL BUYER's old address.");
  });
});
