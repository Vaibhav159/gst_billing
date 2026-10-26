/**
 * A purchase dated past the Sec 16(4) cutoff says so on the form, without stopping it (C-35): a bill of 15 March 2025
 * took ₹300 of credit in silence, and only the Aging tab later called it forfeit.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 9, 25, 12, 0)); });
afterEach(() => vi.useRealTimers());

function manually() {
  const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
  return container.querySelector('input[type="date"]')!;
}

// A supplier with a GSTIN: without one the bill carries no credit to lose.
function dated(day: string, gstin = "08BBBBB0000B1Z5") {
  const date = manually();
  fireEvent.change(screen.getByText("Supplier GSTIN").parentElement!.querySelector("input")!, { target: { value: gstin } });
  fireEvent.change(date, { target: { value: day } });
  return date;
}

describe("a purchase past the ITC cutoff (C-35)", () => {
  it("says the credit is past its Sec 16(4) cutoff, and still saves", () => {
    const date = dated("2025-03-15");
    const note = screen.getByRole("note", { name: "Past the ITC cutoff" });
    // Not "forfeit": it saves because the credit may have been claimed in time (review of G8, M8).
    expect(note).toHaveTextContent("A bill dated 15 Mar 2025 could have its credit claimed until 30 Nov 2025, or the annual "
      + "return for its year if that was filed sooner (Sec 16(4)). It still saves: a credit claimed in time stays good.");
    expect(note).not.toHaveTextContent("forfeit");
    // The date says why it's marked, and in the theme's warning colour, which passes contrast in the light theme.
    expect(date).toHaveAttribute("aria-describedby", note.id);
    expect(note).toHaveClass("text-warning");
    expect(screen.getByRole("button", { name: /Save inward bill/ })).toBeEnabled();
  });

  it("names the date, and says the note where a screen reader hears it arrive (re-review of G8, N5)", () => {
    manually();
    const date = screen.getByLabelText("Invoice date");
    expect(date).toHaveAttribute("type", "date");
    // The live region is there before the note, so the note is announced when it appears.
    const live = date.parentElement!.querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    fireEvent.change(screen.getByText("Supplier GSTIN").parentElement!.querySelector("input")!, { target: { value: "08BBBBB0000B1Z5" } });
    fireEvent.change(date, { target: { value: "2025-03-15" } });
    expect(live).toContainElement(screen.getByRole("note", { name: "Past the ITC cutoff" }));
  });

  it("says nothing for a supplier with no GSTIN, whose bill carries no credit", () => {
    const date = dated("2025-03-15", "");
    expect(screen.queryByRole("note", { name: "Past the ITC cutoff" })).toBeNull();
    expect(date).not.toHaveAttribute("aria-describedby");
  });

  it("says nothing before a date is entered", () => {
    manually();
    expect(screen.queryByRole("note", { name: "Past the ITC cutoff" })).toBeNull();
  });

  it("says nothing inside the cutoff", () => {
    dated("2025-04-01");
    expect(screen.queryByRole("note", { name: "Past the ITC cutoff" })).toBeNull();
  });

  it("says nothing on the cutoff day itself: the credit can still be claimed", () => {
    vi.setSystemTime(new Date(2025, 10, 30, 12, 0));
    dated("2025-03-15");
    expect(screen.queryByRole("note", { name: "Past the ITC cutoff" })).toBeNull();
  });
});
