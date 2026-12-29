// @vitest-environment node
/**
 * Grey helper text (--muted-foreground) reads at 4.5:1 or better on every surface it sits on in every theme (D-34, WCAG
 * AA for small text): the page, cards, pop-overs, raised panels, the secondary and muted fills, inputs and the sidebar's
 * hover (review). On the four dark themes it was 3.4-4.4:1; Pearl, the light one, already passed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("./index.css", import.meta.url)), "utf8");

/** The custom properties a theme's own blocks set (`[data-theme="…"] { … }`, nested rules skipped). */
function themeVars(theme: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const opener = `[data-theme="${theme}"]`;
  for (let at = css.indexOf(opener); at !== -1; at = css.indexOf(opener, at + 1)) {
    const start = css.indexOf("{", at);
    let depth = 0;
    let end = start;
    for (; end < css.length; end++) {
      if (css[end] === "{") depth++;
      if (css[end] === "}" && --depth === 0) break;
    }
    const body = css.slice(start + 1, end).replace(/\{[^{}]*\}/g, "");
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[name] = value.trim();
  }
  return vars;
}

/** WCAG relative luminance of a Tailwind HSL triple ("240 5% 45%"). */
function luminance(hsl: string): number {
  const [h, s, l] = hsl.split(/\s+/).map((part) => parseFloat(part));
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("grey helper text on every theme (D-34)", () => {
  it.each(["obsidian", "pearl", "sapphire", "ember", "forest"])("reads at 4.5:1 or better on every surface of %s", (theme) => {
    const vars = themeVars(theme);
    for (const surface of ["--background", "--card", "--popover", "--elevated-bg", "--secondary", "--muted", "--input", "--sidebar-accent"]) {
      expect(contrast(vars["--muted-foreground"], vars[surface]), `${theme}: --muted-foreground on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("measures as the audit did: Obsidian's grey was about 3.7:1 on a card", () => {
    expect(contrast("240 5% 45%", themeVars("obsidian")["--card"])).toBeCloseTo(3.71, 2);
  });
});
