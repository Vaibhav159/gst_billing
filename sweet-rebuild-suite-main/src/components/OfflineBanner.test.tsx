/**
 * The offline banner (D-19) promised "Changes will sync when connection returns", but nothing is kept to send later:
 * there is no offline queue, and a save made offline fails.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import OfflineBanner from "./OfflineBanner";

const goOffline = () => {
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  window.dispatchEvent(new Event("offline"));
};

afterEach(() => { Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); });

describe("the offline banner (D-19)", () => {
  it("says nothing can be saved until you reconnect, and promises no sync", () => {
    render(<OfflineBanner />);
    expect(screen.queryByText(/offline/)).toBeNull();
    act(goOffline);
    // Short enough for one line on a 390 px phone, as the old sentence was (review of D-19).
    expect(screen.getByText("You're offline. Nothing can be saved until you reconnect.")).toBeInTheDocument();
    expect(screen.queryByText(/sync/i)).toBeNull();
  });
});
