/**
 * The keyboard shortcuts (D-20, B-03). A letter went to its page whenever the cursor wasn't in a text box: typing a
 * buyer's name on the bill's customer picker opened the invoice list at the "i", and a press of "i" threw away a
 * typed New Customer form. Ctrl+S submitted the first form on the page, so in the quick-add pop-up it submitted the
 * bill behind it.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import KeyboardShortcuts from "./KeyboardShortcuts";

function renderAt(page: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={["/somewhere"]}>
      <KeyboardShortcuts />
      <Routes>
        <Route path="/somewhere" element={page} />
        <Route path="/billing/invoice/list" element={<p>The invoice list</p>} />
      </Routes>
    </MemoryRouter>,
  );
}
const press = (key: string, target: Element = document.body, extra = {}) => fireEvent.keyDown(target, { key, ...extra });

describe("a letter shortcut", () => {
  it("goes to its page from the page itself", () => {
    renderAt(<p>A list page</p>);
    press("i");
    expect(screen.getByText("The invoice list")).toBeInTheDocument();
  });

  it("does nothing when typed on a picker inside a form", () => {
    renderAt(<form><button type="button">Search Customer</button></form>);
    press("i", screen.getByRole("button", { name: "Search Customer" }));
    expect(screen.queryByText("The invoice list")).toBeNull();
  });

  it("does nothing while a form on the page has unsaved changes", () => {
    renderAt(<form data-unsaved="true"><input aria-label="Name" /></form>);
    press("i");
    expect(screen.queryByText("The invoice list")).toBeNull();
  });

  it("does nothing while a pop-up is open", () => {
    renderAt(<div role="dialog" aria-label="Merge customers"><button>Pick</button></div>);
    press("i", screen.getByRole("button", { name: "Pick" }));
    expect(screen.queryByText("The invoice list")).toBeNull();
  });

  it("does nothing with Alt held, which types a character on some keyboards", () => {
    renderAt(<p>A list page</p>);
    press("i", document.body, { altKey: true });
    expect(screen.queryByText("The invoice list")).toBeNull();
  });
});

describe("a letter shortcut on an editing page (review of D-20)", () => {
  it("does nothing on a page that switches shortcuts off", () => {
    renderAt(<div data-shortcuts="off"><button type="button">Add line</button></div>);
    press("d", screen.getByRole("button", { name: "Add line" }));
    press("i");
    expect(screen.queryByText("The invoice list")).toBeNull();
  });

  it("does nothing while any part of the page holds unsaved changes, not only a form", () => {
    renderAt(<div data-unsaved="true"><button type="button">Save Settings</button></div>);
    press("i");
    expect(screen.queryByText("The invoice list")).toBeNull();
  });

  it("ignores a keydown with no key, which Chrome's autofill sends", () => {
    renderAt(<input aria-label="Name" />);
    const errors: string[] = [];
    const onError = (ev: ErrorEvent) => { errors.push(ev.message); ev.preventDefault(); };
    window.addEventListener("error", onError);
    screen.getByRole("textbox", { name: "Name" }).dispatchEvent(new Event("keydown", { bubbles: true }));
    window.removeEventListener("error", onError);
    expect(errors).toEqual([]);
  });
});

describe("Ctrl+S", () => {
  it("submits the form the cursor is in, not the first form on the page", () => {
    const bill = vi.fn((e: React.FormEvent) => e.preventDefault());
    const quickAdd = vi.fn((e: React.FormEvent) => e.preventDefault());
    renderAt(<>
      <form aria-label="Bill" onSubmit={bill}><input aria-label="Bill number" /></form>
      <form aria-label="Quick add" onSubmit={quickAdd}><input aria-label="Customer name" /></form>
    </>);
    const name = screen.getByRole("textbox", { name: "Customer name" });
    name.focus();
    press("s", name, { ctrlKey: true });
    expect(quickAdd).toHaveBeenCalledTimes(1);
    expect(bill).not.toHaveBeenCalled();
  });

  it("submits the page's one form when the cursor is outside it", () => {
    const bill = vi.fn((e: React.FormEvent) => e.preventDefault());
    renderAt(<form aria-label="Bill" onSubmit={bill}><input aria-label="Bill number" /></form>);
    press("s", document.body, { ctrlKey: true });
    expect(bill).toHaveBeenCalledTimes(1);
  });

  it("submits nothing outside a form when the page has two", () => {
    const one = vi.fn((e: React.FormEvent) => e.preventDefault());
    const two = vi.fn((e: React.FormEvent) => e.preventDefault());
    renderAt(<><form onSubmit={one}><input /></form><form onSubmit={two}><input /></form></>);
    press("s", document.body, { ctrlKey: true });
    expect(one).not.toHaveBeenCalled();
    expect(two).not.toHaveBeenCalled();
  });
});
