import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useToast } from "@/hooks/use-toast";

// One letter, one page. The command palette lists these and no others.
const PAGES: Record<string, string> = {
  n: "/billing/invoice/add",
  d: "/",
  c: "/billing/customer/list",
  i: "/billing/invoice/list",
  p: "/billing/product/list",
};

/**
 * The form Ctrl+S means (D-20): the one the cursor is in, else an open pop-up's, else the page's only form. It used
 * to be the page's first form, so in the quick-add pop-up Ctrl+S submitted the bill behind it.
 */
function formToSubmit(target: EventTarget | null): HTMLFormElement | null {
  const own = target instanceof Element ? target.closest("form") : null;
  if (own) return own;
  const inDialog = document.querySelector<HTMLFormElement>('[role="dialog"] form');
  if (inDialog) return inDialog;
  const forms = document.querySelectorAll<HTMLFormElement>("form");
  return forms.length === 1 ? forms[0] : null;
}

export default function KeyboardShortcuts() {
  const navigate = useNavigate();
  const { toast } = useToast();

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Chrome's autofill sends keydowns with no key.
      if (typeof e.key !== "string") return;
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        const form = formToSubmit(e.target);
        if (form) {
          form.requestSubmit();
          toast({ title: "⌘S", description: "Form submitted" });
        }
        return;
      }

      // A letter is a shortcut only from the page itself (D-20, B-03). Not while typing, nor on a picker or button
      // in a form (a buyer's name typed there opened the invoice list at its "i"), nor in a pop-up, nor while the
      // page holds unsaved changes or is one that enters a bill without a form (data-shortcuts="off"). Alt, Ctrl or
      // Cmd held means another key.
      const page = PAGES[e.key.toLowerCase()];
      if (!page || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target && (target.isContentEditable || target.closest('input, textarea, select, form, [role="dialog"]'))) return;
      if (document.querySelector('[data-unsaved], [data-shortcuts="off"], [role="dialog"]')) return;
      navigate(page);
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [navigate, toast]);

  return null;
}
