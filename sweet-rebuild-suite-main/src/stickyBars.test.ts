// @vitest-environment node
/**
 * The sticky bars (PR 3's last part). Nothing in the app stuck while the page scrolled: `html, body { overflow-x:
 * hidden }` made body a scroll container that never scrolls, so the top bar, the phone header and the forms' side
 * cards had nothing to stick to. `clip` cuts off what is wider than the screen just as `hidden` did, but makes no
 * scroll container; browsers that don't know it keep `hidden`. The order matters: the later value wins.
 * jsdom lays nothing out, so these check the rules; notes/pr3/sticky/measure.js measures every page in a browser.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postcss, { type Declaration, type Rule } from "postcss";
import { describe, expect, it } from "vitest";

const css = postcss.parse(readFileSync(fileURLToPath(new URL("./index.css", import.meta.url)), "utf8"));

function rules(selector: string): Rule[] {
  const found: Rule[] = [];
  css.walkRules((rule) => { if (rule.selector.replace(/\s+/g, " ").trim() === selector) found.push(rule); });
  return found;
}
const decls = (rule: Rule) => rule.nodes.filter((n): n is Declaration => n.type === "decl")
  .map((d) => `${d.prop}: ${d.value}${d.important ? " !important" : ""}`);

describe("the page scrolls in the window, so bars can stick", () => {
  it("cuts off what is wider than the screen with clip, hidden kept before it for older browsers", () => {
    const found = rules("html, body");
    expect(found).toHaveLength(1);
    expect(decls(found[0]).filter((d) => d.startsWith("overflow"))).toEqual(["overflow-x: hidden", "overflow-x: clip"]);
  });

  it("puts no overflow of its own on html or body anywhere else", () => {
    const others: string[] = [];
    css.walkDecls(/^overflow/, (d) => {
      const rule = d.parent as Rule;
      if (rule.type !== "rule" || rule.selector.replace(/\s+/g, " ").trim() === "html, body") return;
      if (rule.selectors.some((s) => /^(html|body)$/.test(s.trim()))) others.push(`${rule.selector} { ${d.prop}: ${d.value} }`);
    });
    expect(others).toEqual([]);
  });
});

/**
 * A pop-up that locks the page's scroll (Radix's dialogs, sheets, menus and selects, and the Ctrl+K search, through
 * react-remove-scroll) writes `body[data-scroll-locked] { overflow: hidden !important }`. With html clipping, body's
 * overflow stays on body, so body became a scroll container again and every stuck bar jumped back to its place in the
 * page until the pop-up closed. The window is locked instead, and body keeps its own overflow: the library's rule has
 * one element and an attribute, these two elements and an attribute, so they win.
 */
describe("a pop-up that locks the page leaves the bars where they are", () => {
  it("locks the window, not body", () => {
    const html = rules("html:has(> body[data-scroll-locked])");
    expect(html).toHaveLength(1);
    expect(decls(html[0])).toEqual(["overflow: hidden"]);
  });

  it("keeps body clipping, not scrolling, over the library's rule", () => {
    const body = rules("html body[data-scroll-locked]");
    expect(body).toHaveLength(1);
    expect(decls(body[0])).toEqual(["overflow-x: clip !important", "overflow-y: visible !important"]);
  });
});

// The phone's tab bar (MobileBottomNav, EasyBottomNav) is 64 px of tabs inside glass-nav's 1 px border, over the
// home-indicator inset it pads: 66 px in a browser with no inset. A bottom save bar sticks just above it.
describe("a phone's save bar sticks above the tab bar", () => {
  it("is held 66 px and the home-indicator inset up", () => {
    const bar = rules(".above-tab-bar");
    expect(bar).toHaveLength(1);
    expect(decls(bar[0])).toEqual(["bottom: calc(66px + env(safe-area-inset-bottom, 0px))"]);
  });
});

// Keyboard focus, the skip link and a box tabbed back to scroll into view under the stuck top bar (65 px on a laptop,
// 57 px on a phone below the notch) and stayed hidden there (WCAG 2.2 2.4.11; review SA-1). The window keeps the bar's
// height and a little more clear at the top whenever it scrolls something into view.
describe("what focus scrolls to stays clear of the stuck top bar", () => {
  it("keeps 4.5 rem and the notch's inset clear at the window's top", () => {
    const padded: string[] = [];
    css.walkDecls("scroll-padding-top", (d) => { padded.push(`${(d.parent as Rule).selector} { ${d.value} }`); });
    expect(padded).toEqual(["html { calc(4.5rem + env(safe-area-inset-top, 0px)) }"]);
  });
});
