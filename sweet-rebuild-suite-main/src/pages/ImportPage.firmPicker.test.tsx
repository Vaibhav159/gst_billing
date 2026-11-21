/**
 * The import pages' firm picker on a phone (PR 3's last part, the sticky bars). Its 260 px minimum sat beside the
 * "Target Business" label: at 320 px it ran 33 px past the screen, and at 390 it squeezed the label to a sliver. The
 * page used to slide sideways; now that html and body clip, its end would be cut off. Below 640 px the picker takes its
 * own full-width line; from 640 it sits beside the label as before. PR 2 made the same change (its full review,
 * R3-M9) with no test; this one holds it. jsdom lays nothing out, so this checks the classes;
 * notes/pr3/sticky/measure.js measures the import pages at 320-414 px.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { store } = vi.hoisted(() => ({
  store: {
    businesses: { items: [{ id: "1", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }] },
    customers: { items: [], refetch: () => {} },
    products: { items: [] },
  },
}));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => store.businesses,
  useCustomers: () => store.customers,
  useProducts: () => store.products,
  fetchAllInvoices: async () => [],
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
import ImportPage from "./ImportPage";

describe("the import pages' firm picker", () => {
  for (const type of ["invoice", "customer"] as const) {
    it(`takes its own line below 640 px on the ${type} import`, () => {
      render(<MemoryRouter><ImportPage type={type} /></MemoryRouter>);
      const picker = screen.getByRole("combobox");
      expect(picker).toHaveClass("w-full", "sm:w-auto", "sm:min-w-[260px]");
      expect(picker.className.split(/\s+/)).not.toContain("min-w-[260px]");
      expect(picker.parentElement).toHaveClass("flex", "flex-wrap");
    });
  }
});
