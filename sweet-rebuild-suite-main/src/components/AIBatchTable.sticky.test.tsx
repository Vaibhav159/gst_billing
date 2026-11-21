/**
 * Read bill photos on a laptop, many bills (board 3): the footer with "Create the N ready bills" is `sticky bottom-0`
 * so it stays in view down a long table. Since the sticky bars (stage A) the window scrolls, but the table's card was
 * `overflow-hidden`, which makes it a scroll box of its own that never scrolls: the footer stuck to the card, so it
 * showed only at the table's end (the 21 Nov review). `overflow-clip` keeps the card's round corners cut as before and
 * makes no scroll box, so the footer sticks to the window; `overflow-hidden` stays before it for browsers without clip
 * (Tailwind writes clip after hidden, so clip wins where it's known). jsdom lays nothing out, so this checks the
 * classes; the lane measured a long table at 1280 px in a browser.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import AIBatchTable, { NOT_KEPT } from "./AIBatchTable";

describe("the many-bills table's footer on a laptop", () => {
  it("sticks to the window: no box between it and the page scrolls on its own", () => {
    render(
      <MemoryRouter>
        <AIBatchTable entries={[]} businesses={[]} customers={[]} creating={false} startedWith={0} allKept={false}
          card={() => null} onEdit={() => {}} onOpen={() => {}} onRetry={() => {}} onCreateReady={async () => 0} />
      </MemoryRouter>,
    );
    const footer = screen.getByText(NOT_KEPT).parentElement!;
    expect(footer).toHaveClass("sticky", "bottom-0");
    const card = footer.parentElement!;
    expect(card).toHaveClass("rounded-[18px]", "overflow-clip");
    // hidden only as the fallback before clip; nothing else between the footer and the page clips or scrolls.
    expect(Array.from(card.classList).filter((c) => c.startsWith("overflow"))).toEqual(["overflow-hidden", "overflow-clip"]);
  });
});
