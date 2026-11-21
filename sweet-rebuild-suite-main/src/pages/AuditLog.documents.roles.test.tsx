/**
 * The audit log's entries for this branch's documents, for each role (PR 3's D-14). Every role reads the log. A saved
 * draft's entry linked to the bill form with the draft (?draft=): a viewer landed on a form it can't save, whose read of
 * the draft DraftPermission refuses. A viewer reads the entry without the link; a challan's and a credit note's entries
 * open their pages, which a viewer reads.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who } = vi.hoisted(() => ({ who: { role: "viewer" } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/useAuditLog", () => ({
  useAuditLog: () => ({
    items: [
      { id: "7", action: "updated", entity: "challan", entityId: "14", entityName: "DC/2026-27/14 · Mehta Jewels", user: "rupesh",
        username: "rupesh", timestamp: "2026-11-20T06:00:00Z", canUndo: false },
      { id: "8", action: "created", entity: "credit_note", entityId: "3", entityName: "CN/2026-27/3 · Sona Ornaments", user: "rupesh",
        username: "rupesh", timestamp: "2026-11-20T06:00:00Z", canUndo: false },
      { id: "9", action: "created", entity: "bill_draft", entityId: "5", entityName: "Draft · Anita Sharma", user: "rupesh",
        username: "rupesh", timestamp: "2026-11-20T06:00:00Z", canUndo: false },
    ],
    isLoading: false, isLoadingMore: false, hasMore: false, totalCount: 3, loadMore: vi.fn(), undoEntry: vi.fn(),
  }),
}));

import AuditLog from "./AuditLog";

afterEach(() => { who.role = "viewer"; });

const open = (role: string) => { who.role = role; render(<MemoryRouter><AuditLog /></MemoryRouter>); };

describe("a saved draft's audit entry (D-14)", () => {
  it("names the draft to a viewer without a way into the bill form", () => {
    open("viewer");
    expect(screen.getByText("Draft · Anita Sharma")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Draft · Anita Sharma" })).toBeNull();
    expect(document.querySelectorAll('a[href^="/billing/invoice/add"]').length).toBe(0);
  });

  it("keeps a viewer's links to a challan and a credit note, which it reads", () => {
    open("viewer");
    expect(screen.getByRole("link", { name: "DC/2026-27/14 · Mehta Jewels" })).toHaveAttribute("href", "/billing/challan/14");
    expect(screen.getByRole("link", { name: "CN/2026-27/3 · Sona Ornaments" })).toHaveAttribute("href", "/billing/credit-note/3");
  });

  it.each(["editor", "admin"])("opens the draft for an %s", (role) => {
    open(role);
    expect(screen.getByRole("link", { name: "Draft · Anita Sharma" })).toHaveAttribute("href", "/billing/invoice/add?draft=5");
  });
});
