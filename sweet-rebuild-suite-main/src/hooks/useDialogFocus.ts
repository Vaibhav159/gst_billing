import { useEffect, type RefObject } from "react";

const STOPS = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])";

/**
 * A pop-up that takes the keyboard while `open` (B-23, review of B-03). The focus goes to `first` without scrolling,
 * so a long sheet opens at its top. Tab and Shift+Tab stay inside `box`. On closing, the focus goes back to where it
 * was.
 */
export function useDialogFocus(open: boolean, box: RefObject<HTMLElement>, first: RefObject<HTMLElement>) {
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    first.current?.focus({ preventScroll: true });
    const keepTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !box.current) return;
      // A pop-up opened over this one (the command palette, say) keeps its own Tab.
      const other = document.activeElement?.closest('[role="dialog"]');
      if (other && !box.current.contains(other) && !other.contains(box.current)) return;
      const stops = [...box.current.querySelectorAll<HTMLElement>(STOPS)];
      if (!stops.length) return;
      const head = stops[0];
      const tail = stops[stops.length - 1];
      const inside = box.current.contains(document.activeElement);
      if (!inside || (e.shiftKey ? document.activeElement === head : document.activeElement === tail)) {
        e.preventDefault();
        (e.shiftKey ? tail : head).focus();
      }
    };
    document.addEventListener("keydown", keepTab);
    return () => {
      document.removeEventListener("keydown", keepTab);
      before?.focus();
    };
    // The refs are stable; only opening and closing matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
