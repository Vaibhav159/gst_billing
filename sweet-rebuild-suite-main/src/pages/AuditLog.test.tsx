/**
 * The audit log page (review of G7): its CSV runs no formula a viewer typed, the two entry types C-25 added show as
 * themselves, and each entry says whose account wrote it, not only the name anyone may type.
 *
 * A month's lock and unlock on the GST page (D-30) showed as "Updated · Invoice", and the Type filter offered
 * "Settings", which nothing writes, but no filed month.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { AuditLogEntry } from "@/hooks/useAuditLog";

const { entries, asked } = vi.hoisted(() => ({
  asked: [] as { entity?: string }[],
  entries: [
    { id: "1", action: "printed", entity: "invoice", entityId: "0", entityName: '=HYPERLINK("https://x.example","Open")',
      user: "OWNER", username: "staff_viewer", details: "+cmd", timestamp: "2026-10-25T10:00:00Z", canUndo: false },
    { id: "2", action: "updated", entity: "itc_ledger", entityId: "14", entityName: "KIRAN GOLD HOUSE: ECRRS opening balance",
      user: "Lakshya", username: "lakshya", timestamp: "2026-10-25T09:00:00Z", canUndo: false },
    { id: "3", action: "deleted", entity: "inward_capture", entityId: "7", entityName: "Phone capture #7",
      user: "lakshya", username: "lakshya", timestamp: "2026-10-25T08:00:00Z", canUndo: false },
    // As FiledPeriodViewSet writes them.
    { id: "4", action: "locked", entity: "period", entityId: "3", entityName: "KIRAN GOLD HOUSE 08/2026",
      user: "rupesh", username: "rupesh", details: "Month marked as filed & locked.", timestamp: "2026-10-24T10:00:00Z", canUndo: false },
    { id: "5", action: "unlocked", entity: "period", entityId: "2", entityName: "KIRAN GOLD HOUSE 07/2026",
      user: "rupesh", username: "rupesh", details: "Filed month unlocked for corrections — re-lock after editing.",
      timestamp: "2026-10-24T09:00:00Z", canUndo: false },
    // As the users page's changes are written (D-03): entity "user", never the password.
    { id: "6", action: "updated", entity: "user", entityId: "12", entityName: "ravi", user: "rupesh", username: "rupesh",
      details: "Set a new password", timestamp: "2026-10-23T10:00:00Z", canUndo: false },
  ] as unknown as AuditLogEntry[],
}));
vi.mock("@/hooks/useAuditLog", () => ({
  useAuditLog: (filters: { entity?: string }) => {
    asked.push(filters);
    return { items: entries, isLoading: false, isLoadingMore: false, hasMore: false, totalCount: 3, loadMore: vi.fn(), undoEntry: vi.fn() };
  },
}));
// An admin's: the users page's entries are theirs alone (review "wave", W1).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true, canManageUsers: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import AuditLog from "./AuditLog";

const open = () => render(<MemoryRouter><AuditLog /></MemoryRouter>);
const read = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.readAsText(blob);
});

describe("the audit log page (review of G7)", () => {
  it("exports a CSV that runs no formula in a spreadsheet, marked UTF-8", async () => {
    const saved: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return "blob:1"; }) as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    open();
    fireEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const bytes = new Uint8Array(await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(saved[0]);
    }));
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csv = await read(saved[0]);
    expect(csv).toContain(`"'=HYPERLINK(""https://x.example"",""Open"")"`);
    expect(csv).toContain(",'+cmd");
    expect(csv).toContain("staff_viewer");
  });

  it("shows the ITC ledger and phone capture entries as themselves, and filters by them", () => {
    open();
    const ledger = screen.getByText("KIRAN GOLD HOUSE: ECRRS opening balance").closest(".elevated-card")! as HTMLElement;
    expect(within(ledger).getByText("ITC Ledger")).toBeInTheDocument();
    expect(within(screen.getByText("Phone capture #7").closest(".elevated-card")! as HTMLElement).getByText("Phone capture")).toBeInTheDocument();
    const types = screen.getByDisplayValue("All Types");
    expect(within(types).getByRole("option", { name: "ITC Ledger" })).toHaveValue("itc_ledger");
    expect(within(types).getByRole("option", { name: "Phone capture" })).toHaveValue("inward_capture");
  });

  it("says whose account wrote each entry, set apart from the name anyone may type", () => {
    open();
    const accounts = screen.getAllByTitle("Account");
    expect(accounts.map((a) => a.textContent)).toEqual(["@staff_viewer", "@lakshya"]);
    expect(accounts[0].parentElement).toHaveTextContent("by OWNER @staff_viewer");
    // The same account and name say it once.
    expect(screen.getAllByText("by lakshya")).toHaveLength(1);
  });

  it("shows a month's lock and unlock as Locked and Unlocked on a filed month, and filters by them (D-30)", () => {
    open();
    const card = (name: string) => screen.getByText(name).closest(".elevated-card")! as HTMLElement;
    for (const [name, action] of [["KIRAN GOLD HOUSE 08/2026", "Locked"], ["KIRAN GOLD HOUSE 07/2026", "Unlocked"]]) {
      expect(within(card(name)).getByText(action)).toBeInTheDocument();
      expect(within(card(name)).getByText("Filed month")).toBeInTheDocument();
      expect(within(card(name)).queryByText("Updated")).toBeNull();
      expect(within(card(name)).queryByText("Invoice")).toBeNull();
    }
    const types = screen.getByDisplayValue("All Types");
    expect(within(types).getByRole("option", { name: "Filed month" })).toHaveValue("period");
    // Nothing writes a Settings entry.
    expect(within(types).queryByRole("option", { name: "Settings" })).toBeNull();
    const actions = screen.getByDisplayValue("All Actions");
    expect(within(actions).getByRole("option", { name: "Locked" })).toHaveValue("locked");
    expect(within(actions).getByRole("option", { name: "Unlocked" })).toHaveValue("unlocked");
    // Nothing writes a duplicated entry either (review of D-30): picking it showed an empty log.
    expect(within(actions).queryByRole("option", { name: "Duplicated" })).toBeNull();
  });

  // The users page's password, role and status changes are written with entity "user" (D-03, package B): they showed as
  // "Invoice", and the Type filter couldn't pick them.
  it("shows a users-page change as a User entry, and filters by them", () => {
    open();
    const card = screen.getByText("ravi").closest(".elevated-card")! as HTMLElement;
    expect(within(card).getByText("User")).toBeInTheDocument();
    expect(within(card).queryByText("Invoice")).toBeNull();
    const types = screen.getByDisplayValue("All Types");
    expect(within(types).getByRole("option", { name: "User" })).toHaveValue("user");
    fireEvent.change(types, { target: { value: "user" } });
    expect(asked[asked.length - 1].entity).toBe("user");
  });
});
