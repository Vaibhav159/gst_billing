/**
 * The Backup page's import wizard (A-27): a 3-row CSV previewed as 4 rows, a quoted address split at its line break and
 * saved as "Shop 4,"; "Maharashtra" refused as no valid choice; Mobile required; no customer linked to a firm; and
 * "2 of 4 imported" under a green "Import Complete!".
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { store, createCustomer, createProduct, createBusiness } = vi.hoisted(() => {
  const created = () => vi.fn(async (row: Record<string, unknown>) => ({ id: "9", ...row }));
  const createCustomer = created(), createProduct = created(), createBusiness = created();
  return {
    createCustomer, createProduct, createBusiness,
    store: {
      customers: { items: [], create: createCustomer },
      products: { items: [], create: createProduct },
      businesses: { items: [{ id: "1", name: "AARAV JEWELLERS" }, { id: "2", name: "KIRAN GOLD HOUSE" }], create: createBusiness },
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

const csv = [
  "Name,GST Number,Mobile,State,Address",
  'ANIL GUPTA,,+91 98765 43210,Maharashtra,"Shop 4,\nMarket Road"',
  "KAMLA DEVI,08ABCDE1234F1Z0,,,Jaipur",
  "RAVI,,12345,Maharastra,Kota",
].join("\r\n");

// A file as a browser gives it, its bytes: jsdom 20's File has no arrayBuffer().
function csvFile(content: string | Uint8Array, name: string) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return Object.assign(new File([bytes], name, { type: "text/csv" }), { arrayBuffer: async () => bytes.slice().buffer });
}

// The wizard for `entity` with a file picked; its preview's "N rows · M columns".
async function load(entity: "customers" | "products" | "businesses", content: string | Uint8Array, name = "file.csv") {
  render(<DataImportWizard entity={entity} onComplete={() => {}} />);
  fireEvent.change(document.getElementById("import-wizard-input")!, { target: { files: [csvFile(content, name)] } });
  return screen.findByText(/rows · \d+ columns/);
}

async function importCustomers(firm?: string) {
  expect(await load("customers", csv, "customers.csv")).toHaveTextContent("3 rows · 5 columns");
  fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
  // The steps animate in and out.
  const pick = await screen.findByLabelText("Link the customers to");
  if (firm) fireEvent.change(pick, { target: { value: firm } });
  return screen.getByRole("button", { name: /Import 3 Records/ });
}

describe("the Backup page's import wizard (A-27)", () => {
  it("reads a quoted line break as part of its cell, the State as the GST list spells it, the firm linked", async () => {
    fireEvent.click(await importCustomers("2"));
    expect(await screen.findByText("3 of 3 imported")).toBeInTheDocument();
    expect(createCustomer.mock.calls.map(([c]) => c)).toEqual([
      expect.objectContaining({ name: "ANIL GUPTA", mobile_number: "9876543210", state_name: "MAHARASHTRA",
                                address: "Shop 4,\nMarket Road", businesses: ["2"] }),
      // No State given: its GSTIN's. No mobile: fine, the server needs a name only.
      expect.objectContaining({ name: "KAMLA DEVI", mobile_number: "", state_name: "RAJASTHAN", businesses: ["2"] }),
      expect.objectContaining({ name: "RAVI", mobile_number: "", state_name: "", businesses: ["2"] }),
    ]);
    // What was left out of a saved customer is said.
    expect(screen.getByText("Row 4: the mobile '12345' isn't a 10-digit mobile number; saved without it.")).toBeInTheDocument();
    expect(screen.getByText("Row 4: the State 'Maharastra' isn't in the GST list; saved without it.")).toBeInTheDocument();
  });

  it("asks which firm the customers belong to before importing", async () => {
    expect(await importCustomers()).toBeDisabled();
  });

  it("takes a quote inside a cell for an inch mark: only a cell's first quote opens a quoted cell (review of P2-G3b, M-2)", async () => {
    // Opened anywhere, the quote after 18 took in the rows down to the next one: five products previewed as two, and
    // Ring and Bangle were lost inside the first.
    const shown = await load("products", ["Product Name,HSN Code,GST Rate (%)", 'Chain 18",7113,3', "Ring,7113,3",
      "Bangle,7113,3", 'Kada 2" wide,7113,3', "Coin,7114,3"].join("\r\n"));
    expect(shown).toHaveTextContent("5 rows · 3 columns");
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Import 5 Records/ }));
    expect(await screen.findByText("5 of 5 imported")).toBeInTheDocument();
    expect(createProduct.mock.calls.map(([p]) => p.name)).toEqual(['Chain 18"', "Ring", "Bangle", 'Kada 2" wide', "Coin"]);
  });

  it("reads Excel's plain CSV on Windows (Windows-1252), as the invoice import does (review of P2-G3b, M-3)", async () => {
    // Read as UTF-8 only, "Shop 4 – Market Road" was saved as "Shop 4 � Market Road".
    const text = (s: string) => [...new TextEncoder().encode(s)];
    await load("customers", Uint8Array.from([...text("Name,Address\r\nANIL GUPTA,Shop 4 "), 0x96, ...text(" Market Road")]));
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.change(await screen.findByLabelText("Link the customers to"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Import 1 Record\b/ }));
    expect(await screen.findByText("1 of 1 imported")).toBeInTheDocument();
    expect(createCustomer).toHaveBeenLastCalledWith(expect.objectContaining({ address: "Shop 4 – Market Road" }));
  });

  it("warns, naming the rows that failed and why, when any did", async () => {
    createCustomer.mockClear();
    createCustomer.mockRejectedValueOnce({ response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } });
    fireEvent.click(await importCustomers("1"));
    expect(await screen.findByText("2 of 3 imported")).toBeInTheDocument();
    expect(screen.queryByText("Import Complete!")).not.toBeInTheDocument();
    expect(screen.getByText(/^Row 2: .*already exists/)).toBeInTheDocument();
  });

  it("says '1 row failed' for one (rerun NEW 6)", async () => {
    const taken = { response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } };
    createCustomer.mockRejectedValueOnce(taken);
    fireEvent.click(await importCustomers("1"));
    expect(await screen.findByText("2 of 3 imported")).toBeInTheDocument();
    expect(screen.getByText(/^1 rows? failed$/)).toHaveTextContent(/^1 row failed$/);
  });

  it("says '2 rows failed' for two", async () => {
    const taken = { response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } };
    createCustomer.mockRejectedValueOnce(taken).mockRejectedValueOnce(taken);
    fireEvent.click(await importCustomers("1"));
    expect(await screen.findByText("1 of 3 imported")).toBeInTheDocument();
    expect(screen.getByText("2 rows failed")).toBeInTheDocument();
  });

  it("says 'Import 1 Record' for a file of one row (rerun NEW 6's twin)", async () => {
    await load("products", ["Product Name,HSN Code,GST Rate (%)", "Ring,7113,3"].join("\r\n"));
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    expect(await screen.findByRole("button", { name: /^Import 1 Records?$/ })).toHaveTextContent(/^Import 1 Record$/);
  });
});

describe("the wizard's firms and emails (review of P2-G3b, M-4)", () => {
  it("spells a firm's State as the GST list does, and leaves out what the server would refuse, saying so", async () => {
    // "Maharashtra" as typed was refused as no valid choice, and an email that isn't one refused the whole firm.
    await load("businesses", ["Business Name,GST Number,State,Address,Mobile,Email",
      "KIRAN GOLD HOUSE,08AAGPL3375F1ZO,Rajasthan,Jaipur,9876543210,kiran@gold",
      // The server needs a firm's GSTIN and address: a row with neither would be refused (review of P2-G3b's fix round, S-a).
      "MUMBAI GEMS,27AAACM1234A1Z5,Maharastra,Mumbai,9876500000,gems@mail.com",
      "SHREE GOLD,27ABCDE1234F1Z0,,Pune,9876511111,"].join("\r\n"));
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Import 3 Records/ }));
    expect(await screen.findByText("3 of 3 imported")).toBeInTheDocument();
    // No State given: its GSTIN's.
    expect(createBusiness.mock.calls.map(([b]) => [b.name, b.state_name, b.email])).toEqual([
      ["KIRAN GOLD HOUSE", "RAJASTHAN", ""], ["MUMBAI GEMS", "", "gems@mail.com"], ["SHREE GOLD", "MAHARASHTRA", ""]]);
    expect(screen.getByText("Row 2: the email 'kiran@gold' isn't an email address; saved without it.")).toBeInTheDocument();
    expect(screen.getByText("Row 3: the State 'Maharastra' isn't in the GST list; saved without it.")).toBeInTheDocument();
  });

  it("leaves out a customer's email that isn't one, saying so, as a bad mobile is", async () => {
    // "raj@mail" failed the whole customer: "Row 2: email: Enter a valid email address."
    await load("customers", "Name,Email\r\nANIL GUPTA,raj@mail\r\nKAMLA DEVI,kamla@mail.co.in");
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.change(await screen.findByLabelText("Link the customers to"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Import 2 Records/ }));
    expect(await screen.findByText("2 of 2 imported")).toBeInTheDocument();
    expect(createCustomer.mock.calls.slice(-2).map(([c]) => c.email)).toEqual(["", "kamla@mail.co.in"]);
    expect(screen.getByText("Row 2: the email 'raj@mail' isn't an email address; saved without it.")).toBeInTheDocument();
  });
});

describe("the wizard's rules no test held (review of P2-G3b, M-6)", () => {
  it("reads a BOM, a doubled quote and blank lines as a CSV means them", async () => {
    // Excel's "CSV UTF-8" starts with a BOM: kept, the first heading matched no field.
    const shown = await load("customers",
      '﻿Name,Address\r\n\r\nANIL GUPTA,"Shop 4, ""Gold"" Market"\r\n,\r\n\r\nKAMLA DEVI,Jaipur\r\n');
    expect(shown).toHaveTextContent("2 rows · 2 columns");
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.change(await screen.findByLabelText("Link the customers to"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Import 2 Records/ }));
    expect(await screen.findByText("2 of 2 imported")).toBeInTheDocument();
    expect(createCustomer.mock.calls.slice(-2).map(([c]) => [c.name, c.address])).toEqual([
      ["ANIL GUPTA", 'Shop 4, "Gold" Market'], ["KAMLA DEVI", "Jaipur"]]);
  });

  it("links the customers to the only firm there is without asking", async () => {
    const both = store.businesses.items;
    store.businesses.items = [both[0]];
    try {
      await load("customers", "Name\r\nANIL GUPTA");
      fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
      fireEvent.click(await screen.findByRole("button", { name: /Import 1 Record\b/ }));
      expect(await screen.findByText("1 of 1 imported")).toBeInTheDocument();
      expect(createCustomer).toHaveBeenLastCalledWith(expect.objectContaining({ name: "ANIL GUPTA", businesses: ["1"] }));
    } finally {
      store.businesses.items = both;
    }
  });
});

describe("the wizard's UTF-16 (review of P2-G3b, S-4)", () => {
  it("reads a UTF-16 file by its byte-order mark, as the invoice import does", async () => {
    const text = "Name,Address\r\nANIL GUPTA,Shop 4 – Market Road";
    const shown = await load("customers", Uint8Array.from([0xff, 0xfe,
      ...[...text].flatMap((ch) => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8])]));
    expect(shown).toHaveTextContent("1 rows · 2 columns");
    expect(screen.getByText("Shop 4 – Market Road")).toBeInTheDocument();
  });
});

describe("the wizard's file names (review of P2-G3b, S-6)", () => {
  // "CUSTOMERS.CSV" was refused, as the invoice page refused "BILLS.CSV" before.
  it("takes a CSV whose extension is in capitals", async () => {
    expect(await load("customers", "Name,Address\r\nANIL GUPTA,Jaipur", "CUSTOMERS.CSV")).toHaveTextContent("1 rows · 2 columns");
  });

  it("reads a JSON file whose extension is in capitals as JSON", async () => {
    expect(await load("customers", '[{"name": "ANIL GUPTA", "address": "Jaipur"}]', "CUSTOMERS.JSON"))
      .toHaveTextContent("1 rows · 2 columns");
  });
});

describe("the wizard's firm row (review of P2-G3b's fix round, S-a)", () => {
  it("asks for a firm's GSTIN and address, as the server does, and sends no row without them", async () => {
    // Marked optional, a row with no GSTIN was posted and refused whole: "gst_number: This field may not be blank."
    createBusiness.mockClear();
    await load("businesses", ["Business Name,GST Number,Address,Mobile",
      "KIRAN GOLD HOUSE,08AAGPL3375F1ZO,Jaipur,9876543210", "SHREE GOLD,,,9876511111"].join("\r\n"));
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Import 2 Records/ }));
    expect(await screen.findByText("1 of 2 imported")).toBeInTheDocument();
    expect(screen.getByText("Row 3: missing GST Number, Address")).toBeInTheDocument();
    expect(createBusiness.mock.calls.map(([b]) => b.name)).toEqual(["KIRAN GOLD HOUSE"]);
  });

  it("can't import firms from a file with no GST Number column", async () => {
    await load("businesses", "Business Name,Address,Mobile\r\nKIRAN GOLD HOUSE,Jaipur,9876543210");
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    expect(await screen.findByRole("button", { name: /Import 1 Record\b/ })).toBeDisabled();
  });
});

describe("the wizard's file box (review of P2-G3b's fix round, S-b)", () => {
  it("is cleared after each pick, a refused one too, so the same file picked again is read", async () => {
    // M-1's twin: "Invalid JSON" left the file in the box, and a browser sends no change for the file a box holds.
    // jsdom always sends one: the clearing itself is what's checked.
    render(<DataImportWizard entity="customers" onComplete={() => {}} />);
    const box = document.getElementById("import-wizard-input")!;
    const cleared = vi.fn();
    Object.defineProperty(box, "value", { configurable: true, get: () => "", set: cleared });
    fireEvent.change(box, { target: { files: [csvFile('[{"name": "ANIL GUPTA",', "customers.json")] } });
    expect(cleared).toHaveBeenCalledWith("");
    fireEvent.change(box, { target: { files: [csvFile('[{"name": "ANIL GUPTA"}]', "customers.json")] } });
    expect(await screen.findByText("1 rows · 1 columns")).toBeInTheDocument();
  });
});

describe("a GSTIN whose check digit fails (full review of PR 2, R3-I4)", () => {
  // One character mistyped, 08ABCDE1234F1Z9 (its check digit is 0), was saved on the customer without a word, and every
  // B2B bill to them filed under it.
  it("is noted on its row", async () => {
    await load("customers", "Name,GST Number\nANIL GUPTA,08ABCDE1234F1Z9\nKAMLA DEVI,08ABCDE1234F1Z0\nRAVI,URP\n");
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.change(await screen.findByLabelText("Link the customers to"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Import 3 Records/ }));
    expect(await screen.findByText("3 of 3 imported")).toBeInTheDocument();
    expect(screen.getByText("Row 2: the GSTIN '08ABCDE1234F1Z9' looks misread (Check digit doesn't match — likely a typo.); "
      + "saved as typed: check it against their bill.")).toBeInTheDocument();
    expect(screen.queryByText(/Row [34]: the GSTIN/)).toBeNull();
  });
});

describe("the wizard while it imports (full review of PR 2, R3-M5)", () => {
  // "Import N Records" stayed live through the row-by-row loop: pressed again, every row was sent twice, and the second
  // run's refusals ("already exists") became the result over an import that worked.
  it("turns its button off, says how far it is, and sends each row once", async () => {
    await load("customers", "Name\nANIL GUPTA\nKAMLA DEVI\n");
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.change(await screen.findByLabelText("Link the customers to"), { target: { value: "1" } });
    let finish: (value: unknown) => void = () => {};
    createCustomer.mockClear();
    createCustomer.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve as (value: unknown) => void; }));
    const button = screen.getByRole("button", { name: /Import 2 Records/ });
    fireEvent.click(button);
    const busy = await screen.findByRole("button", { name: /Importing 0 of 2/ });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    await act(async () => finish({ id: "9" }));
    expect(await screen.findByText("2 of 2 imported")).toBeInTheDocument();
    expect(createCustomer).toHaveBeenCalledTimes(2);
  });
});

describe("a product's HSN code GSTR-1 won't take (PR 1's hand-on to PR 2, C-19)", () => {
  // GSTR-1's HSN summary takes codes of 4, 6 or 8 digits. The product form refuses "71131"; the wizard saved it without
  // a word, and every sale of it filed so. Noted, as a misread GSTIN is, and saved: this is how an old book's products
  // come back. A blank code stays refused.
  it("is noted on its row, and saved as typed", async () => {
    createProduct.mockClear();
    await load("products", "Product Name,HSN Code,GST Rate (%)\nGold Ornaments,71131,3\nSilver Coin,7106,3\n"
      + "Gold Chain,711319,3\nDiamond Ring,71131910,3\nNo Code,,3\n");
    fireEvent.click(screen.getByRole("button", { name: /Map Columns/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Import 5 Records/ }));
    expect(await screen.findByText("4 of 5 imported")).toBeInTheDocument();
    expect(createProduct.mock.calls.map(([p]) => [p.name, p.hsn])).toEqual([
      ["Gold Ornaments", "71131"], ["Silver Coin", "7106"], ["Gold Chain", "711319"], ["Diamond Ring", "71131910"]]);
    expect(screen.getByText("Row 2: HSN 71131 isn't 4, 6 or 8 digits; saved as typed: correct it in Products.")).toBeInTheDocument();
    expect(screen.queryAllByText(/HSN \d+ isn't/)).toHaveLength(1);
    expect(screen.getByText("Row 6: missing HSN Code")).toBeInTheDocument();
  });
});
