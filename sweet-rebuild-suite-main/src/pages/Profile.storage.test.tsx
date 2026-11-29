/**
 * The profile kept on this browser is its person's own: a save that comes back after someone else signed in from
 * another tab keeps nothing for them (D-17, review of G7, round 3).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { patch } = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { patch, get: vi.fn(() => Promise.resolve({ data: {} })) } }));
// The same objects every render: the page sets itself from the person signed in.
const { auth } = vi.hoisted(() => ({ auth: { user: { id: "7", username: "asha", role: "editor" } } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Profile from "./Profile";

afterEach(() => { localStorage.clear(); patch.mockReset(); });

const save = async (phone: string) => {
  render(<MemoryRouter><Profile /></MemoryRouter>);
  fireEvent.change(screen.getByPlaceholderText("Enter phone"), { target: { value: phone } });
  fireEvent.click(screen.getByRole("button", { name: /Save Profile/ }));
  await waitFor(() => expect(patch).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("the profile kept on this browser", () => {
  it("is saved for the person who saved it", async () => {
    localStorage.setItem("gst_last_user", "7");
    patch.mockResolvedValue({ data: {} });
    await save("9876543210");
    expect(JSON.parse(localStorage.getItem("gst_app_profile") ?? "{}").phone).toBe("9876543210");
  });

  it("isn't, once someone else signed in while it was out", async () => {
    localStorage.setItem("gst_last_user", "7");
    patch.mockImplementation(async () => { localStorage.setItem("gst_last_user", "9"); return { data: {} }; });
    await save("9876543210");
    expect(localStorage.getItem("gst_app_profile")).toBeNull();
    expect(localStorage.getItem("gst_app_notifications")).toBeNull();
  });
});
