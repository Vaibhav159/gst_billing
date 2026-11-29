/**
 * A firm added or edited with a GSTIN another firm already has (the audit rerun's O-1; the user's answer of 21 Nov,
 * "Warn, then allow"): the form says "GSTIN already used by KIRAN GOLD HOUSE: add anyway?" and lets the person go on,
 * so a branch under the same registration can still keep its own bill book. Nothing refuses it; the server takes it.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import BusinessForm from "./BusinessForm";

const { create, update, firms, firm } = vi.hoisted(() => ({
  create: vi.fn().mockResolvedValue({}),
  update: vi.fn().mockResolvedValue({}),
  firms: [
    { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08VRHFA2322D1ZI", state_name: "RAJASTHAN" },
    { id: "2", name: "MEERA ORNAMENTS", gst_number: " 08wwufp9975s1zn", state_name: "RAJASTHAN" },
    { id: "3", name: "MEERA ORNAMENTS BRANCH", gst_number: "08WWUFP9975S1ZN", state_name: "RAJASTHAN" },
  ],
  firm: { item: undefined as Record<string, string> | undefined },
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true, canDelete: true }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: firms, create, update }),
  useBusiness: () => firm,
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

afterEach(() => { vi.restoreAllMocks(); create.mockClear(); update.mockClear(); firm.item = undefined; });

const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function addFirm(gstin: string, answer: boolean) {
  const asked = vi.spyOn(window, "confirm").mockReturnValue(answer);
  renderAt("/billing/business/new", <BusinessForm />);
  type(/Business Name/, "KIRAN GOLD HOUSE PVT LTD");
  type(/Mobile Number/, "9876543210");
  // PR 3's form marks Address required ("Address *"), so its label is matched from the start (Email Address aside).
  type(/^Address/, "Johari Bazaar, Jaipur");
  type(/GST Number/, gstin);
  fireEvent.click(screen.getByRole("button", { name: /Create Business/ }));
  return asked;
}

async function editFirm(id: string, gstin?: string, answer = true) {
  firm.item = { ...firms.find((f) => f.id === id)!, address: "Jaipur", mobile_number: "9876543210" };
  const asked = vi.spyOn(window, "confirm").mockReturnValue(answer);
  renderAt("/billing/business/edit/:id", <BusinessForm />, `/billing/business/edit/${id}`);
  await screen.findByDisplayValue("Jaipur");
  if (gstin) type(/GST Number/, gstin);
  type(/Mobile Number/, "9876500000");
  fireEvent.click(screen.getByRole("button", { name: /Update Business/ }));
  return asked;
}

describe("a firm's GSTIN another firm has", () => {
  it("asks, naming the other firm, and adds the firm when the person goes on", async () => {
    const asked = await addFirm("08VRHFA2322D1ZI", true);
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(asked).toHaveBeenCalledWith("GSTIN already used by KIRAN GOLD HOUSE: add anyway?");
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ gst_number: "08VRHFA2322D1ZI" }));
  });

  it("adds nothing when the person cancels, and names every firm of it, in capitals with the spaces out", async () => {
    const asked = await addFirm("08WWUFP9975S1ZN", false);
    await waitFor(() => expect(asked).toHaveBeenCalledWith(
      "GSTIN already used by MEERA ORNAMENTS, MEERA ORNAMENTS BRANCH: add anyway?"));
    await new Promise((r) => setTimeout(r, 20));
    expect(create).not.toHaveBeenCalled();
  });

  it("isn't asked about a GSTIN no other firm has", async () => {
    const asked = await addFirm("08AAGPL3375F1ZO", false);
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks on an edit that gives a firm another's GSTIN, and saves nothing when cancelled", async () => {
    const asked = await editFirm("1", "08WWUFP9975S1ZN", false);
    await waitFor(() => expect(asked).toHaveBeenCalledWith(
      "GSTIN already used by MEERA ORNAMENTS, MEERA ORNAMENTS BRANCH: save anyway?"));
    await new Promise((r) => setTimeout(r, 20));
    expect(update).not.toHaveBeenCalled();
  });

  it("isn't asked on an edit that keeps the firm's own GSTIN, though another firm shares it", async () => {
    for (const id of ["1", "2"]) {
      const asked = await editFirm(id);
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(asked).not.toHaveBeenCalled();
      update.mockClear();
      vi.restoreAllMocks();
      document.body.innerHTML = "";
    }
  });
});
