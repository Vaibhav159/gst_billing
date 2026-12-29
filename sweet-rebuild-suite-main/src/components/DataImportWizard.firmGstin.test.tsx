/**
 * The audit rerun's O-1, at the Backup wizard's firm step: a firm row is found by its GSTIN first, in capitals with
 * the spaces out. Found under another name, it is that firm: nothing is added and its name isn't changed, and the row
 * says so. Posted as a new firm, a second firm of one GSTIN split the book, as the restore's firm step did.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { store, createBusiness } = vi.hoisted(() => {
  const createBusiness = vi.fn(async (row: Record<string, unknown>) => ({ id: "99", ...row }));
  return {
    createBusiness,
    store: {
      customers: { items: [], create: vi.fn() },
      products: { items: [], create: vi.fn() },
      businesses: { items: [] as object[], create: createBusiness },
    },
  };
});
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useCustomers: () => store.customers,
  useProducts: () => store.products,
  useBusinesses: () => store.businesses,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: () => {} }), toast: () => {} }));

import DataImportWizard from "./DataImportWizard";

const GSTIN = "08VRHFA2322D1ZI";

async function importFirms(...lines: string[]) {
  const bytes = new TextEncoder().encode(["Business Name,GST Number,Address,Mobile", ...lines].join("\r\n"));
  const file = Object.assign(new File([bytes], "firms.csv", { type: "text/csv" }), { arrayBuffer: async () => bytes.slice().buffer });
  render(<DataImportWizard entity="businesses" onComplete={() => {}} />);
  fireEvent.change(document.getElementById("import-wizard-input")!, { target: { files: [file] } });
  await screen.findByText(/rows · \d+ columns/);
  fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(`Import ${lines.length} Records`) }));
}

describe("the wizard's firm rows, by their GSTIN (O-1)", () => {
  beforeEach(() => createBusiness.mockClear());

  it("finds a firm on file by its GSTIN under another name, and a firm the file made already", async () => {
    store.businesses.items = [{ id: "6", name: "KIRAN GOLD HOUSE PVT LTD", gst_number: GSTIN },
                              { id: "4", name: "AARAV JEWELLERS", gst_number: "08DLTFT2681H1ZV" }];
    await importFirms("KIRAN GOLD HOUSE,08vrhfa 2322d1zi,Jaipur,9876543210", "MUMBAI GEMS,27AAACM1234A1Z5,Mumbai,9876500000",
                      "MUMBAI GEMS BRANCH,27AAACM1234A1Z5,Mumbai,9876500001", "kiran gold house pvt ltd,08VRHFA2322D1ZI,Jaipur,9876543210");
    expect(await screen.findByText("1 of 4 imported")).toBeInTheDocument();
    expect(createBusiness.mock.calls.map(([b]) => b.name)).toEqual(["MUMBAI GEMS"]);
    expect(screen.getByText("Row 2: KIRAN GOLD HOUSE is your firm KIRAN GOLD HOUSE PVT LTD (same GSTIN); nothing added."))
      .toBeInTheDocument();
    expect(screen.getByText("Row 4: MUMBAI GEMS BRANCH is your firm MUMBAI GEMS (same GSTIN); nothing added."))
      .toBeInTheDocument();
    expect(screen.getByText("Row 5: kiran gold house pvt ltd is on file already (same GSTIN); nothing added."))
      .toBeInTheDocument();
  });

  it("adds none when the row's GSTIN is one firm's and its name another's, saying why (RR-4)", async () => {
    store.businesses.items = [{ id: "6", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
                              { id: "7", name: "MEERA ORNAMENTS", gst_number: GSTIN }];
    await importFirms(`KIRAN GOLD HOUSE,${GSTIN},Jaipur,9876543210`, "MUMBAI GEMS,27AAACM1234A1Z5,Mumbai,9876500000");
    expect(await screen.findByText("1 of 2 imported")).toBeInTheDocument();
    expect(createBusiness.mock.calls.map(([b]) => b.name)).toEqual(["MUMBAI GEMS"]);
    expect(screen.getByText(`Row 2: its GSTIN ${GSTIN} is your firm MEERA ORNAMENTS's, and your firm KIRAN GOLD HOUSE has `
      + "its name; nothing added.")).toBeInTheDocument();
  });

  it("of two firms of the GSTIN, takes the one named, else adds none, saying why", async () => {
    store.businesses.items = [{ id: "6", name: "KIRAN GOLD HOUSE PVT LTD", gst_number: GSTIN },
                              { id: "10", name: "KIRAN GOLD HOUSE", gst_number: GSTIN }];
    await importFirms(`KIRAN GOLD HOUSE,${GSTIN},Jaipur,9876543210`, `KIRAN JEWELLERS,${GSTIN},Jaipur,9876543210`);
    expect(await screen.findByText("0 of 2 imported")).toBeInTheDocument();
    expect(createBusiness).not.toHaveBeenCalled();
    expect(screen.getByText("Row 2: KIRAN GOLD HOUSE is on file already (same GSTIN); nothing added.")).toBeInTheDocument();
    expect(screen.getByText(`Row 3: two firms have GSTIN ${GSTIN} (KIRAN GOLD HOUSE PVT LTD, KIRAN GOLD HOUSE), and this `
      + "row names neither; nothing added.")).toBeInTheDocument();
  });
});
