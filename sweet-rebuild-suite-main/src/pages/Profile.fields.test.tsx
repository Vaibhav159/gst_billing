/**
 * Profile asks only for what the account keeps (D-35): Phone and Company lived only in this browser and vanished at
 * every logout though Save said "Your profile has been updated"; Timezone and Language had one choice each, and nothing
 * read any of the four.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { patch } = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock("@/utils/api", () => ({
  default: { patch, get: vi.fn(() => Promise.resolve({ data: { full_name: "Asha Mehta", email: "asha@example.com" } })) },
}));
const { auth } = vi.hoisted(() => ({ auth: { user: { id: "7", username: "asha", role: "editor" } } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Profile from "./Profile";

afterEach(() => { localStorage.clear(); patch.mockReset(); });

const open = () => render(<MemoryRouter><Profile /></MemoryRouter>);

describe("what Profile asks for (D-35)", () => {
  it("asks for the full name and email only", async () => {
    open();
    expect(await screen.findByDisplayValue("Asha Mehta")).toBeInTheDocument();
    expect(screen.getByDisplayValue("asha@example.com")).toBeInTheDocument();
    for (const gone of ["Phone", "Company", "Timezone", "Language"]) expect(screen.queryByText(gone), gone).toBeNull();
    expect(screen.queryByPlaceholderText("Enter phone")).toBeNull();
    expect(screen.queryByPlaceholderText("Enter company")).toBeNull();
  });

  it("saves them to the account and keeps no copy of the profile in this browser", async () => {
    localStorage.setItem("gst_last_user", "7");
    patch.mockResolvedValue({ data: {} });
    open();
    fireEvent.change(await screen.findByDisplayValue("Asha Mehta"), { target: { value: "Asha R Mehta" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Profile/ }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("profile/", { first_name: "Asha", last_name: "R Mehta", email: "asha@example.com" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(localStorage.getItem("gst_app_profile")).toBeNull();
  });
});
