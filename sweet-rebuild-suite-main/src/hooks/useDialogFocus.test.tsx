/**
 * useDialogFocus keeps Tab inside its pop-up, but not over another pop-up opened above it (re-review of B-03): the
 * command palette over the review sheet had its own Tab stolen back to the sheet.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { useDialogFocus } from "./useDialogFocus";

function Sheet() {
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  useDialogFocus(true, box, first);
  return (
    <>
      <div ref={box} role="dialog" aria-label="Sheet"><button ref={first}>Confirm</button></div>
      <div role="dialog" aria-label="Palette"><input aria-label="Search" /></div>
    </>
  );
}

describe("useDialogFocus", () => {
  it("leaves Tab alone inside another pop-up", () => {
    render(<Sheet />);
    const search = screen.getByRole("textbox", { name: "Search" });
    search.focus();
    fireEvent.keyDown(search, { key: "Tab" });
    expect(search).toHaveFocus();
  });

  it("brings Tab back into its pop-up from the page behind", () => {
    render(<><button>Behind</button><Sheet /></>);
    const behind = screen.getByRole("button", { name: "Behind" });
    behind.focus();
    fireEvent.keyDown(behind, { key: "Tab" });
    expect(screen.getByRole("button", { name: "Confirm" })).toHaveFocus();
  });
});
