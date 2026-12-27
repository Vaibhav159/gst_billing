import { useCallback, useEffect, useRef } from "react";
import { useBlocker, useNavigate, type NavigateOptions } from "react-router-dom";

/**
 * Keeps a form with unsaved changes from being left by accident (B-03). Each form asked only from its own Cancel:
 * the menu, the phone's tabs, Back and the shortcut keys left at once, and a half-typed bill was gone.
 *
 * While `dirty`, a navigation to another page is held (show `blocker` in UnsavedChangesDialog); closing or reloading
 * the tab gets the browser's own prompt. `leave` is for the form's own navigation after a save, which never asks:
 * the save has just cleared `dirty`, but this render still holds it. Needs the app's data router.
 */
export function useUnsavedChanges(dirty: boolean) {
  const navigate = useNavigate();
  const leaving = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const leave = useCallback((to: string, options?: NavigateOptions) => {
    leaving.current = true;
    navigate(to, options);
  }, [navigate]);

  return { blocker, leave };
}
