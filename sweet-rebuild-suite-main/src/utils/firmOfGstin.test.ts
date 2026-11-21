import { describe, expect, it } from "vitest";
import { firmOfGstin, gstinKey, sharedGstinWords } from "./gstin";
import { matchFirm } from "./parseInvoiceExcel";

// The audit rerun's O-1: a firm from a file is found by its GSTIN first, in capitals with the spaces out; of two firms
// of one GSTIN, the one the file names exactly, else neither. As the server's firm_of_gstin finds it.
const GSTIN = "08VRHFA2322D1ZI";
const head = { id: 6, name: "KIRAN GOLD HOUSE PVT LTD", gst_number: GSTIN };
const old = { id: 10, name: "KIRAN GOLD HOUSE", gst_number: " 08vrhfa2322d1zi" };
const aarav = { id: 4, name: "AARAV JEWELLERS", gst_number: "08DLTFT2681H1ZV" };

describe("firmOfGstin", () => {
  it("is the one firm of the GSTIN, whatever the file names it", () => {
    expect(firmOfGstin([aarav, head], "08VRHFA 2322D1ZI", "KIRAN GOLD HOUSE")).toEqual({ firm: head, sharing: [] });
    expect(firmOfGstin([aarav, head], "27AAACM1234A1Z5", "KIRAN GOLD HOUSE PVT LTD")).toEqual({ firm: null, sharing: [] });
    expect(firmOfGstin([aarav, head], "", "KIRAN GOLD HOUSE PVT LTD")).toEqual({ firm: null, sharing: [] });
  });

  it("of two, is the one named exactly, case and spaces aside, else neither", () => {
    expect(firmOfGstin([head, old], GSTIN, " kiran gold  house ").firm).toBe(old);
    expect(firmOfGstin([head, old], GSTIN, "KIRAN JEWELLERS")).toEqual({ firm: null, sharing: [head, old] });
    expect(sharedGstinWords(GSTIN.toLowerCase(), [head, old]))
      .toBe(`two firms have GSTIN ${GSTIN} (KIRAN GOLD HOUSE PVT LTD, KIRAN GOLD HOUSE)`);
    expect(gstinKey(" 08vrhfa 2322d1zi ")).toBe(GSTIN);
  });
});

describe("matchFirm, the Excel and CSV review's firm, as the server's _row_firm finds it", () => {
  it("of two firms of the sheet's GSTIN, is the one it names, else none", () => {
    expect(matchFirm([head, old, aarav], "KIRAN GOLD HOUSE", GSTIN)).toBe(old);
    expect(matchFirm([head, old, aarav], "KIRAN JEWELLERS", GSTIN)).toBeNull();
    expect(matchFirm([head, aarav], "KIRAN JEWELLERS", "08vrhfa2322d1zi")).toBe(head);
  });
});
