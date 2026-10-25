import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation, type RouteObject } from "react-router-dom";

type Entry = string | { pathname: string; state?: unknown };

/** Where a navigation ended when no route of the test's matched: tests can check where a page went. */
// A test helper, never hot-reloaded.
// eslint-disable-next-line react-refresh/only-export-components
function Landed() {
  const { pathname, search } = useLocation();
  return <p>Landed on {pathname + search}</p>;
}

/**
 * Renders routes under a memory data router, as the app runs them. A page holding unsaved changes uses useBlocker,
 * which needs a data router; <MemoryRouter> can't host it. Transitions off, as in App. An address no route matches
 * shows "Landed on <address>".
 */
export function renderRoutes(routes: RouteObject[], initialEntries: Entry[], initialIndex?: number) {
  const router = createMemoryRouter([...routes, { path: "*", element: <Landed /> }], { initialEntries, initialIndex });
  return { router, ...render(<RouterProvider router={router} useTransitions={false} />) };
}

/** One page at one URL: the usual case. */
export function renderAt(path: string, element: React.ReactNode, entry: Entry = path) {
  return renderRoutes([{ path, element }], [entry]);
}
