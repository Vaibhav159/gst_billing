/**
 * The 404 page logged an error on purpose (D-38): an address that isn't a page is a slip of a link or a hand, not a
 * fault, and an error in the console reads as one. It says so through the logger now, as a warning in development only.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import NotFound from "./NotFound";
import { logger } from "@/utils/logger";

vi.mock("@/utils/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() } }));

afterEach(() => { vi.restoreAllMocks(); vi.mocked(logger.warn).mockClear(); });

describe("NotFound (D-38)", () => {
  it("logs no error for an address that isn't a page, only the logger's development warning", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<MemoryRouter initialEntries={["/billing/nowhere"]}><NotFound /></MemoryRouter>);
    expect(screen.getByText("Page not found")).toBeInTheDocument();
    expect(error).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("404:", "/billing/nowhere");
  });
});
