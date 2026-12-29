/**
 * Printed from a dark theme, a page prints dark text on white paper (review of D-34). index.css's print rule targeted
 * html.dark, which nothing sets (ThemeContext sets data-theme), so a Customer Statement printed from Obsidian put its
 * main text near-white on the paper, and since D-34 the lighter grey too.
 *
 * The rule's second half reaches every element of the page; the phone's invoice facsimile, paper-styled on purpose,
 * is passed by (review, M-2): its black rules printed light grey (#bbb) from the dark themes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import InvoiceHTMLPreview from "@/components/InvoiceHTMLPreview";
import { ThemeProvider } from "@/contexts/ThemeContext";

// Read from disk: a CSS import is empty under vitest, and jsdom's URL isn't Node's (no file: URL here).
const css = readFileSync(join(__dirname, "index.css"), "utf8");
const DARK = ["obsidian", "sapphire", "ember", "forest"];

/** The print rule that turns the text black: its selectors for the page itself and for everything in it. */
function printBlackText(): { page: string; inside: string } {
  const start = css.indexOf("@media print");
  const block = css.slice(start, css.indexOf("\n}", start));
  const rule = block.split("\n").find((line) => line.includes("color: #000"))!;
  // Split at the commas between selectors, not those inside :not(…).
  const selectors: string[] = [];
  let depth = 0, current = "";
  for (const ch of rule.slice(0, rule.indexOf("{"))) {
    if (ch === "," && depth === 0) { selectors.push(current.trim()); current = ""; continue; }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    current += ch;
  }
  selectors.push(current.trim());
  const [page, inside] = selectors;
  return { page, inside };
}

afterEach(() => { localStorage.clear(); document.documentElement.removeAttribute("data-theme"); });

const invoice = {
  id: "1", invoiceNumber: "SGJ/2026-27/41", invoice_date: "2026-10-12", type: "OUTWARD", total: 10300,
  items: [{ productName: "Gold Ring", hsn: "711319", qty: 2, rate: 5000, unit: "gms", amount: 10000, cgst: 150, sgst: 150, igst: 0 }],
} as never;
const business = { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" } as never;
const customer = { id: "5", name: "LOCAL BUYER" } as never;

describe("printing from a theme (review of D-34)", () => {
  it.each(DARK)("prints black text on white from %s, the page and what is in it", (theme) => {
    localStorage.setItem("gst-theme", theme);
    render(<ThemeProvider><p>Statement</p></ThemeProvider>);
    const { page, inside } = printBlackText();
    expect(document.documentElement.matches(page), page).toBe(true);
    // The rule's second half: a themed page's own text (review, S-6 P3).
    expect(screen.getByText("Statement").matches(inside), inside).toBe(true);
  });

  it("leaves Pearl, already dark on light, as it prints", () => {
    localStorage.setItem("gst-theme", "pearl");
    render(<ThemeProvider><p>Statement</p></ThemeProvider>);
    const { page, inside } = printBlackText();
    expect(document.documentElement.matches(page)).toBe(false);
    expect(screen.getByText("Statement").matches(inside)).toBe(false);
  });

  it.each(DARK)("keeps the phone's invoice facsimile in its own black ink from %s (review, M-2)", (theme) => {
    localStorage.setItem("gst-theme", theme);
    const { container } = render(
      <ThemeProvider><InvoiceHTMLPreview invoice={invoice} business={business} customer={customer} /></ThemeProvider>,
    );
    const { inside } = printBlackText();
    const paper = container.querySelector("[data-paper]");
    expect(paper, "the facsimile is marked as paper").not.toBeNull();
    const ink = [...container.querySelectorAll(".border-black")];
    expect(ink.length).toBeGreaterThan(0);
    for (const el of [paper!, ...ink]) expect(el.matches(inside), el.className).toBe(false);
  });
});
