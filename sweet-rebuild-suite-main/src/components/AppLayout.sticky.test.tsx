/**
 * The page's main area doesn't scroll on its own (PR 3's last part, the sticky bars). Its `overflow-auto` made it a
 * scroll container: the window scrolled, the main area never did, and a side column or save bar inside it, `sticky`
 * to the main area, scrolled away with the page. jsdom lays nothing out, so this checks the classes, on a laptop and
 * on a phone; notes/pr3/sticky/measure.js measures every page in a browser.
 */
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const mobile = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobile.on }));
vi.mock("@/hooks/useComplianceScanner", () => ({ useComplianceScanner: () => {} }));
vi.mock("./TopNavbar", () => ({ default: () => <nav className="sticky top-0">top bar</nav> }));
vi.mock("./mobile/MobileHeader", () => ({ default: () => <header className="sticky top-0">header</header> }));
vi.mock("./mobile/easy/EasyHeader", () => ({ default: () => <header className="sticky top-0">header</header> }));
vi.mock("./mobile/MobileBottomNav", () => ({ default: () => <nav>tabs</nav> }));
vi.mock("./mobile/easy/EasyBottomNav", () => ({ default: () => <nav>tabs</nav> }));
vi.mock("./OfflineBanner", () => ({ default: () => null }));
vi.mock("./AnimatedOutlet", () => ({ default: () => <p>page</p> }));
import AppLayout from "./AppLayout";

describe("the main area under the top bar", () => {
  for (const phone of [false, true]) {
    it(`leaves the scrolling to the window ${phone ? "on a phone" : "on a laptop"}`, () => {
      mobile.on = phone;
      render(<MemoryRouter><AppLayout /></MemoryRouter>);
      const main = document.getElementById("main-content") as HTMLElement;
      expect(main.className.split(/\s+/).filter((c) => /(^|:)overflow-/.test(c))).toEqual([]);
      if (phone) expect(main).toHaveClass("pb-20");
    });
  }
});
