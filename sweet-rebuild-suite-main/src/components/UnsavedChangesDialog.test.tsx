/**
 * The Unsaved Changes dialog (B-03), and its words for a form that knows more (CHECK-2's fixes, DESIGN.md §7 and §9b
 * DR2-13 d): a bill form whose copy landed says it is kept, and one whose save may have landed says that. Every other
 * form says what it always said, and the dialog looks and works the same either way.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Blocker } from "react-router-dom";
import UnsavedChangesDialog from "./UnsavedChangesDialog";

const LOST = "You have unsaved changes that will be lost.";
/** A navigation the form is holding, as useBlocker gives it. */
const held = () => ({
  state: "blocked", reset: vi.fn(), proceed: vi.fn(), location: { pathname: "/elsewhere", search: "", hash: "", state: null, key: "x" },
}) as unknown as Blocker & { reset: ReturnType<typeof vi.fn>; proceed: ReturnType<typeof vi.fn> };

describe("UnsavedChangesDialog's words", () => {
  it("says the changes will be lost, unless told otherwise", () => {
    render(<UnsavedChangesDialog blocker={held()} />);
    const dialog = screen.getByRole("dialog", { name: "Unsaved changes" });
    expect(dialog).toHaveTextContent("Unsaved Changes");
    expect(dialog).toHaveTextContent(LOST);
  });

  it("says a form's own words in their place, the title, buttons and their work as before", () => {
    const blocker = held();
    const words = "This bill may already be saved, and isn't kept on this device. Leave anyway?";
    render(<UnsavedChangesDialog blocker={blocker} words={words} />);
    const dialog = screen.getByRole("dialog", { name: "Unsaved changes" });
    expect(dialog).toHaveTextContent(words);
    expect(dialog).not.toHaveTextContent(LOST);
    expect(screen.getByRole("heading", { name: "Unsaved Changes" })).toBeInTheDocument();
    // In the default's place, styled as it is.
    expect(screen.getByText(words)).toHaveClass("text-[12px]", "text-muted-foreground", "mt-0.5");
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(blocker.reset).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Leave Page" }));
    expect(blocker.proceed).toHaveBeenCalledTimes(1);
  });

  it("says nothing while no navigation is held", () => {
    render(<UnsavedChangesDialog blocker={{ ...held(), state: "unblocked" } as unknown as Blocker} words="Kept here." />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
