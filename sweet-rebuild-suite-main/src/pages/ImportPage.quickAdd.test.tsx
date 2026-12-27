/**
 * The import page's quick-add checks a mobile number as the other forms do (review of G8, M9): with the 10-character
 * cut gone (D-23), an 11-digit typo was saved, and messaged on WhatsApp.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { create, toast } = vi.hoisted(() => ({ create: vi.fn(async (c: unknown) => ({ id: "9", ...(c as object) })), toast: vi.fn() }));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useCustomers: () => ({ items: [], create }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

import { InlineQuickAddCustomer } from "./ImportPage";

function quickAdd(mobile: string) {
  render(<InlineQuickAddCustomer defaultName="ASHA TRADERS" defaultGST="-" businessIds={["1"]} allCustomers={[]}
    onCreated={() => {}} onCancel={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText("Mobile"), { target: { value: mobile } });
  fireEvent.click(screen.getByRole("button", { name: "Create & Link" }));
}

describe("the import page's quick-add mobile (review of G8, M9)", () => {
  it("refuses an 11-digit typo, and says why", async () => {
    quickAdd("98765432101");
    expect(screen.getByPlaceholderText("Mobile")).toHaveAttribute("aria-invalid", "true");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: "Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.", variant: "destructive" }));
    expect(create).not.toHaveBeenCalled();
  });

  it("takes a 10-digit mobile", async () => {
    quickAdd("+91 98765 43210");
    await vi.waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ mobile_number: "9876543210" })));
  });
});
