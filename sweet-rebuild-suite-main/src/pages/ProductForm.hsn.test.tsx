/**
 * A product's HSN code is 4, 6 or 8 digits (C-19). The form took 5 or 7, and GSTR-1 refuses those.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProductForm from "./ProductForm";

const { create } = vi.hoisted(() => ({ create: vi.fn().mockResolvedValue({ id: 1 }) }));

vi.mock("@/hooks/useDataStore", () => ({
  useProducts: () => ({ items: [], create, update: vi.fn() }),
  useProduct: () => ({ item: undefined, isLoading: false }),
  useInvoices: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));

afterEach(() => create.mockClear());

function fill(hsn: string) {
  renderAt("/billing/product/new", <ProductForm />);
  fireEvent.change(screen.getByPlaceholderText("e.g. DIAMOND RING 22K"), { target: { value: "SILVER CHAIN" } });
  fireEvent.change(screen.getByPlaceholderText("e.g. 71131910"), { target: { value: hsn } });
  fireEvent.click(screen.getByRole("button", { name: /Create Product/ }));
}

describe("ProductForm's HSN code (C-19)", () => {
  it("refuses 5 or 7 digits, and says what it takes", async () => {
    for (const hsn of ["71131", "7113191"]) {
      fill(hsn);
      expect(await screen.findByText("HSN must be 4, 6 or 8 digits")).toBeInTheDocument();
      document.body.innerHTML = "";
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("takes 4, 6 or 8 digits", async () => {
    fill("711311");
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ hsn: "711311" })));
  });
});

describe("ProductForm's HSN suggestions (D-06)", () => {
  const suggest = () => {
    renderAt("/billing/product/new", <ProductForm />);
    const hsn = screen.getByPlaceholderText("e.g. 71131910");
    fireEvent.change(hsn, { target: { value: "71" } });
    fireEvent.focus(hsn);
  };

  it("give silver jewellery silver's code, as the rest of the app files it", () => {
    suggest();
    const silver = screen.getByText("Silver Jewellery").closest("button")!;
    expect(silver).toHaveTextContent("711311");
    // 71131920 is gold jewellery set with pearls.
    expect(screen.queryByText("71131920")).toBeNull();
  });

  it("offer no imitation jewellery at 12% (decided 25 Oct: the shop sells gold, silver and diamonds)", () => {
    suggest();
    expect(screen.queryByText(/Imitation/)).toBeNull();
  });
});

