/**
 * The firm form's Invoice Prefix (D-15). It goes before "/2026-27/1", so it takes letters, digits and dashes only:
 * the server refuses anything else, and the next-number count couldn't read numbers made with a slash or a space.
 */
import { fireEvent, screen } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { describe, expect, it, vi } from "vitest";
import BusinessForm from "./BusinessForm";

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusiness: () => ({ item: undefined }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true, canDelete: true }) }));

function renderNew() {
  renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new");
  return screen.getByPlaceholderText("e.g. SGJ, LJ (optional)") as HTMLInputElement;
}

describe("the firm's invoice prefix", () => {
  it("drops slashes, spaces and other marks as they're typed, in capitals", () => {
    const prefix = renderNew();
    fireEvent.change(prefix, { target: { value: "sg/j 2.k_" } });
    expect(prefix).toHaveValue("SGJ2K");
  });

  it("keeps digits and dashes", () => {
    const prefix = renderNew();
    fireEvent.change(prefix, { target: { value: "kgh-2" } });
    expect(prefix).toHaveValue("KGH-2");
  });
});
