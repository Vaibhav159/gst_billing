/**
 * A refused capture says why (A-41): a viewer's photo got "Capture failed — Try again." The page read the body's
 * `error`, and DRF's refusal sends `detail` ("You do not have permission to perform this action."). It reads either now,
 * as every other page does, through formatApiError.
 */
import { fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { createCapture, toast } = vi.hoisted(() => ({ createCapture: vi.fn(), toast: vi.fn() }));
vi.mock("@/hooks/useInwardBills", () => ({ createCapture }));
vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => ({ items: [] }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import CaptureBill from "./CaptureBill";

afterEach(() => { createCapture.mockReset(); toast.mockClear(); });

async function snapRefused(data: unknown) {
  createCapture.mockRejectedValue({ response: { status: 403, data } });
  const { container } = render(<MemoryRouter><CaptureBill /></MemoryRouter>);
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(["x"], "bill.jpg", { type: "image/jpeg" })] } });
  await waitFor(() => expect(toast).toHaveBeenCalled());
  return toast.mock.calls[0][0];
}

describe("a refused capture (A-41)", () => {
  it("says the server's refusal, sent as DRF's detail", async () => {
    expect(await snapRefused({ detail: "You do not have permission to perform this action." })).toEqual(expect.objectContaining({
      title: "Capture failed", description: "You do not have permission to perform this action.", variant: "destructive",
    }));
  });

  it("still says a refusal sent as error", async () => {
    expect((await snapRefused({ error: "Image too large." })).description).toBe("Image too large.");
  });
});
