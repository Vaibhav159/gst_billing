// @vitest-environment node
/**
 * The shared box styles give way to a page's own classes (D-07).
 *
 * .premium-input and .premium-select sat in @layer utilities, which Tailwind
 * writes out after its own utilities. At equal specificity the later rule
 * wins, so a box's pl-10, h-9, h-auto or text-[12px] did nothing: search
 * icons sat on the first letters ("nter phone"), the bill form's line boxes
 * kept 40 px height and 16 px padding, address boxes stayed one line tall.
 * In @layer components they come before every utility, and the page's wins.
 * A rule outside the layers comes after them all, and one more specific than
 * a class (input.premium-input) outranks them anywhere (review of D-07). So
 * Pearl's own box colours sit in @layer components too, the theme in :where(),
 * which adds no specificity: there, too, a page's border or background wins.
 * A rule can still outrank a page's class from inside the layer (a type or a
 * second class, !important, a rule moved), so the box rules are also checked
 * whole, in order: a change to them is made here too, on purpose (second review).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postcss, { type AtRule, type Node as CssNode, type Rule } from "postcss";
import { describe, expect, it } from "vitest";

const css = postcss.parse(readFileSync(fileURLToPath(new URL("./index.css", import.meta.url)), "utf8"));
const CLASSES = ["premium-input", "premium-select"];
const names = (cls: string) => new RegExp(`\\.${cls}(?![\\w-])`);

interface BoxRule { selector: string; layer: string | null; inTheme: boolean; themed: boolean; look: boolean; whole: string }

/** Every rule that styles a box, however its class is qualified: its @layer, and whether a theme scopes it. */
const boxRules: BoxRule[] = [];
css.walkRules((rule) => {
  if (!rule.selectors.some((s) => CLASSES.some((cls) => names(cls).test(s)))) return;
  let layer: string | null = null;
  let inTheme = false;  // nested in a [data-theme=…] rule
  for (let parent: CssNode | undefined = rule.parent; parent; parent = parent.parent) {
    if (parent.type === "atrule" && (parent as AtRule).name === "layer") { layer = (parent as AtRule).params; break; }
    if (parent.type === "rule" && (parent as Rule).selector.includes("[data-theme=")) inTheme = true;
  }
  const themed = inTheme || rule.selectors.some((s) => s.includes("[data-theme="));
  const look = (rule.nodes ?? []).some((node) => node.type === "atrule" && (node as AtRule).name === "apply");
  // "where | selector | what it declares": every @layer, @media or rule around it, then each declaration or @apply.
  const around: string[] = [];
  for (let parent: CssNode | undefined = rule.parent; parent && parent.type !== "root"; parent = parent.parent) {
    around.unshift(parent.type === "atrule" ? `@${(parent as AtRule).name} ${(parent as AtRule).params}` : (parent as Rule).selector);
  }
  const declares = (rule.nodes ?? []).flatMap((node) => node.type === "decl" ? [`${node.prop}: ${node.value}${node.important ? " !important" : ""}`]
    : node.type === "atrule" ? [`@${(node as AtRule).name} ${(node as AtRule).params}`] : []);
  const whole = `${around.join(" > ") || "(no layer)"} | ${rule.selectors.join(", ")} | ${declares.join("; ")}`;
  boxRules.push({ selector: rule.selector, layer, inTheme, themed, look, whole });
});
const styling = (cls: string) => boxRules.filter((r) => names(cls).test(r.selector));

describe("shared box styles (D-07)", () => {
  it.each(CLASSES)("%s sits in @layer components, under a page's own classes", (cls) => {
    const layers = styling(cls).flatMap((r) => (r.layer ? [r.layer] : []));
    expect(layers.length, `no layered rule styles .${cls}`).toBeGreaterThan(0);
    expect(new Set(layers)).toEqual(new Set(["components"]));
  });

  it("styles no box outside the layers, a theme's colours included", () => {
    expect(boxRules.filter((r) => !r.layer).map((r) => r.selector)).toEqual([]);
  });

  it("names a theme only in :where(), which adds no specificity, so a page's classes still win in it", () => {
    const outranking = boxRules.filter((r) => r.themed)
      .filter((r) => r.inTheme || r.selector.replace(/:where\([^()]*\)/g, "").includes("[data-theme="));
    expect(outranking.map((r) => r.selector)).toEqual([]);
  });

  it.each(CLASSES)("%s takes its look from the bare class, no more specific than a page's own", (cls) => {
    expect(styling(cls).filter((r) => r.look).map((r) => r.selector)).toEqual([`.${cls}`]);
  });

  it("has these box rules and no others, in this order", () => {
    expect(boxRules.map((r) => r.whole)).toEqual([
      '@layer components | .premium-input | @apply w-full h-10 px-4 rounded-xl border border-border bg-input/50 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/30 focus:border-primary/50 transition-all',
      '@layer components | .premium-input[type="number"]::-webkit-inner-spin-button, .premium-input[type="number"]::-webkit-outer-spin-button | -webkit-appearance: none; margin: 0',
      '@layer components | .premium-input[type="number"] | -moz-appearance: textfield; font-variant-numeric: tabular-nums',
      '@layer components | .premium-select | @apply h-10 px-4 rounded-xl border border-border bg-input/50 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/30 focus:border-primary/50 transition-all',
      '@layer components | :where([data-theme="pearl"]) .premium-input, :where([data-theme="pearl"]) .premium-select | background: hsl(var(--background)); border-color: hsl(250 12% 82%)',
    ]);
  });
});
