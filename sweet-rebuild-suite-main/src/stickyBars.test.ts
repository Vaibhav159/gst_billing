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
