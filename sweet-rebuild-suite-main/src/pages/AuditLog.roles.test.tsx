/**
 * An empty audit log offers "Create your first invoice" to those the server lets make one (D-14), as the lists'
 * empty states do: a viewer makes none.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who } = vi.hoisted(() => ({ who: { role: "viewer" } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useAuditLog", () => ({
  useAuditLog: () => ({ items: [], isLoading: false, isLoadingMore: false, hasMore: false, totalCount: 0, loadMore: vi.fn(), undoEntry: vi.fn() }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import AuditLog from "./AuditLog";

afterEach(() => { who.role = "viewer"; });

const open = (role: string) => { who.role = role; render(<MemoryRouter><AuditLog /></MemoryRouter>); };

describe("an empty audit log (D-14)", () => {
  it("offers a viewer no 'Create your first invoice'", () => {
    open("viewer");
    expect(screen.getByText("No audit entries yet")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Create your first invoice/ })).toBeNull();
  });

  it("offers it to an editor", () => {
    open("editor");
    expect(screen.getByRole("link", { name: /Create your first invoice/ })).toHaveAttribute("href", "/billing/invoice/add");
  });
});

// The users page's changes are an admin's to read, as users/ is, and the server gives them to no one else (review
// "wave", W1): the Type filter offered "User" to every role.
describe("the Type filter's User", () => {
  const types = () => within(screen.getByDisplayValue("All Types"));

  it.each(["viewer", "editor"])("isn't offered to a %s", (role) => {
    open(role);
    expect(types().queryByRole("option", { name: "User" })).toBeNull();
    expect(types().getByRole("option", { name: "Invoice" })).toBeInTheDocument();
  });

  it("is offered to an admin", () => {
    open("admin");
    expect(types().getByRole("option", { name: "User" })).toHaveValue("user");
  });
});
