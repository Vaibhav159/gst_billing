/**
 * The audit log page (review of G7): its CSV runs no formula a viewer typed, the two entry types C-25 added show as
 * themselves, and each entry says whose account wrote it, not only the name anyone may type.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { AuditLogEntry } from "@/hooks/useAuditLog";

const { entries } = vi.hoisted(() => ({
  entries: [
    { id: "1", action: "printed", entity: "invoice", entityId: "0", entityName: '=HYPERLINK("https://x.example","Open")',
      user: "OWNER", username: "staff_viewer", details: "+cmd", timestamp: "2026-10-25T10:00:00Z", canUndo: false },
    { id: "2", action: "updated", entity: "itc_ledger", entityId: "14", entityName: "KIRAN GOLD HOUSE: ECRRS opening balance",
      user: "Lakshya", username: "lakshya", timestamp: "2026-10-25T09:00:00Z", canUndo: false },
    { id: "3", action: "deleted", entity: "inward_capture", entityId: "7", entityName: "Phone capture #7",
      user: "lakshya", username: "lakshya", timestamp: "2026-10-25T08:00:00Z", canUndo: false },
  ] as unknown as AuditLogEntry[],
}));
vi.mock("@/hooks/useAuditLog", () => ({
  useAuditLog: () => ({ items: entries, isLoading: false, isLoadingMore: false, hasMore: false, totalCount: 3,
    loadMore: vi.fn(), undoEntry: vi.fn() }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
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
});
