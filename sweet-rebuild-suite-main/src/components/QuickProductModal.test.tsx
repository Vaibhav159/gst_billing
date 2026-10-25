/**
 * The bill form's quick-add takes a product's HSN code as the product form does: 4, 6 or 8 digits (C-19). It took
 * any text at all.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import QuickProductModal from "./QuickProductModal";

const { create } = vi.hoisted(() => ({ create: vi.fn().mockResolvedValue({ id: 31 }) }));

vi.mock("@/hooks/useDataStore", () => ({
  useProducts: () => ({ create }),
  generateId: (prefix: string) => `${prefix}1`,
}));

afterEach(() => create.mockClear());

function fill(hsn: string) {
  const onCreated = vi.fn();
  render(<QuickProductModal open onClose={() => {}} onCreated={onCreated} />);
  fireEvent.change(screen.getByPlaceholderText("Product name"), { target: { value: "Silver Chain" } });
  fireEvent.change(screen.getByPlaceholderText("e.g. 71131910"), { target: { value: hsn } });
  fireEvent.click(screen.getByRole("button", { name: /Create Product/ }));
  return onCreated;
}

describe("QuickProductModal's HSN code (C-19)", () => {
  it("refuses a code that isn't 4, 6 or 8 digits", async () => {
    fill("71131");
    expect(await screen.findByText("HSN must be 4, 6 or 8 digits")).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it("takes one that is, without the spaces around it", async () => {
    const onCreated = fill(" 711311 ");
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "31", hsn: "711311" })));
  });
});
