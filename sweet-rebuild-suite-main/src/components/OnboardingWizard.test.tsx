/**
 * The first steps on an empty book offer adding the firm to an admin only: the server refuses anyone else (D-16,
 * review of G7).
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { perm } = vi.hoisted(() => ({ perm: { isAdmin: false } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));

import OnboardingWizard from "./OnboardingWizard";

const open = () => render(<MemoryRouter><OnboardingWizard onDismiss={() => {}} /></MemoryRouter>);

describe("OnboardingWizard (D-16)", () => {
  it("starts an editor at their first customer, not at a firm they can't add", () => {
    perm.isAdmin = false;
    open();
    expect(screen.queryAllByText("Add Your Business")).toHaveLength(0);
    expect(screen.getAllByText("Add a Customer").length).toBeGreaterThan(0);
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
  });

  it("starts an admin at the firm", () => {
    perm.isAdmin = true;
    open();
    expect(screen.getAllByText("Add Your Business").length).toBeGreaterThan(0);
    expect(screen.getByText("Step 1 of 4")).toBeInTheDocument();
  });
});
