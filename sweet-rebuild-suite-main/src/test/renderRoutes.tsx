import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, type RouteObject } from "react-router-dom";

type Entry = string | { pathname: string; state?: unknown };

/**
 * Renders routes under a memory data router, as the app runs them. A page holding unsaved changes uses useBlocker,
 * which needs a data router; <MemoryRouter> can't host it. Transitions off, as in App.
 */
export function renderRoutes(routes: RouteObject[], initialEntries: Entry[], initialIndex?: number) {
  const router = createMemoryRouter(routes, { initialEntries, initialIndex });
  return { router, ...render(<RouterProvider router={router} useTransitions={false} />) };
}

/** One page at one URL: the usual case. */
export function renderAt(path: string, element: React.ReactNode, entry: Entry = path) {
  return renderRoutes([{ path, element }], [entry]);
}
