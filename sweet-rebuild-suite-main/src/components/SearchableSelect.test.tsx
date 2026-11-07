/**
 * Picking from a SearchableSelect with the keyboard (B-23). With three matches Enter picked nothing (only one match,
 * or a press of the down arrow, worked), and after a pick the focus fell to the page, so Tab started again from the
 * top and letter keys reached the page's shortcuts.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import SearchableSelect from "./SearchableSelect";

// jsdom lays nothing out, so it has no scrollIntoView for the marked option.
Element.prototype.scrollIntoView ??= () => {};

const OPTIONS = [
  { value: "1", label: "Gold Ornaments 22K" },
  { value: "2", label: "Gold Coin 24K" },
  { value: "3", label: "Gold Chain 18K" },
  { value: "4", label: "Silver Payal" },
];

function Picker({ onChange = () => {} }: { onChange?: (v: string) => void }) {
  const [value, setValue] = useState("");
  return <SearchableSelect value={value} onChange={(v) => { setValue(v); onChange(v); }} options={OPTIONS} placeholder="Search Product" />;
}
const openAndType = async (text: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Search Product" }));
  const search = await screen.findByPlaceholderText("Search Product");
  fireEvent.change(search, { target: { value: text } });
  return search;
};

describe("a SearchableSelect", () => {
  it("takes typing at once when opened: the search box has the focus as it appears", () => {
    render(<Picker />);
    fireEvent.click(screen.getByRole("button", { name: "Search Product" }));
    expect(screen.getByPlaceholderText("Search Product")).toHaveFocus();
  });

  it("takes the top match on Enter when several match", async () => {
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    const search = await openAndType("gold");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("1");
  });

  it("marks the top match while typing, so Enter's pick is in view", async () => {
    render(<Picker />);
    await openAndType("gold");
    expect(screen.getByText("Gold Ornaments 22K").parentElement).toHaveClass("bg-primary/10");
  });

  it("picks nothing on Enter with nothing typed or marked, a search cleared included", async () => {
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    const search = await openAndType("gold");
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("still takes the marked option after the arrow keys", async () => {
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    const search = await openAndType("gold");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("2");
  });

  it("takes the only option on Enter, as with one firm", async () => {
    const onChange = vi.fn();
    render(<SearchableSelect value="" onChange={onChange} options={[OPTIONS[0]]} placeholder="Search Product" />);
    fireEvent.click(screen.getByRole("button", { name: "Search Product" }));
    fireEvent.keyDown(screen.getByPlaceholderText("Search Product"), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("1");
  });

  it("opens and searches when a letter is typed on it, so Tab-and-type works", () => {
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: "Search Product" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "s" });
    const search = screen.getByPlaceholderText("Search Product");
    expect(search).toHaveValue("s");
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "silver" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("4");
  });

  it("puts the focus back on itself after a pick, by keyboard or click", async () => {
    render(<Picker />);
    const search = await openAndType("silver");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(await screen.findByRole("button", { name: "Silver Payal" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Silver Payal" }));
    fireEvent.click(await screen.findByText("Gold Coin 24K"));
    expect(await screen.findByRole("button", { name: "Gold Coin 24K" })).toHaveFocus();
  });

  it("finds an option by its keywords, which it doesn't show (B-41)", async () => {
    const onChange = vi.fn();
    render(<SearchableSelect value="" onChange={onChange} placeholder="Search Customer" options={[
      { value: "5", label: "LOCAL BUYER", keywords: "9414012345" },
      { value: "6", label: "SHREE TRADERS", sublabel: "08AABCS1429B1Z5", keywords: "9829012345" },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: "Search Customer" }));
    const search = await screen.findByPlaceholderText("Search Customer");
    fireEvent.change(search, { target: { value: "98290" } });
    expect(screen.getByText("SHREE TRADERS")).toBeInTheDocument();
    expect(screen.queryByText("LOCAL BUYER")).toBeNull();
    expect(screen.queryByText(/9829012345/)).toBeNull();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("6");
  });

  it("finds them by keywords typed with spaces, as mobiles are written on paper (review of B-41)", async () => {
    render(<SearchableSelect value="" onChange={() => {}} placeholder="Search Customer" options={[
      { value: "5", label: "LOCAL BUYER", keywords: "9414012345" },
      { value: "6", label: "SHREE TRADERS", keywords: "9829012345" },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: "Search Customer" }));
    fireEvent.change(await screen.findByPlaceholderText("Search Customer"), { target: { value: "98290 12345" } });
    expect(screen.getByText("SHREE TRADERS")).toBeInTheDocument();
    expect(screen.queryByText("LOCAL BUYER")).toBeNull();
  });

  it.each(["98290-12345", "+91 98290 12345"])("finds them by a mobile written %s (review of B-41)", async (written) => {
    render(<SearchableSelect value="" onChange={() => {}} placeholder="Search Customer" options={[
      { value: "5", label: "LOCAL BUYER", keywords: "9414012345" },
      { value: "6", label: "SHREE TRADERS", keywords: "9829012345" },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: "Search Customer" }));
    fireEvent.change(await screen.findByPlaceholderText("Search Customer"), { target: { value: written } });
    expect(screen.getByText("SHREE TRADERS")).toBeInTheDocument();
    expect(screen.queryByText("LOCAL BUYER")).toBeNull();
  });

  it("puts the focus back on itself when Escape closes it", async () => {
    render(<Picker />);
    const search = await openAndType("go");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByPlaceholderText("Search Product", { exact: true })).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Search Product" })).toHaveFocus());
  });
});

// The bill form's line picker is as tall as the line's Qty, Unit and Rate boxes (review of B-06, M6): a class for the
// box itself, as className sizes the picker's wrapper.
describe("a SearchableSelect's box", () => {
  it("takes a class of its own, and keeps its look without one", () => {
    const { rerender } = render(<SearchableSelect value="" onChange={() => {}} options={OPTIONS} placeholder="Search Product" triggerClassName="h-9" />);
    const box = screen.getByRole("button", { name: "Search Product" });
    expect(box).toHaveClass("premium-select", "h-9");
    // The box's class, not its wrapper's: the dropdown is placed against the wrapper (second review).
    expect(box.parentElement).not.toHaveClass("h-9");
    rerender(<SearchableSelect value="" onChange={() => {}} options={OPTIONS} placeholder="Search Product" />);
    expect(screen.getByRole("button", { name: "Search Product" })).not.toHaveClass("h-9");
  });
});
