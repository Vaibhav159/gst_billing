import { describe, expect, it } from "vitest";
import { clashWords, firmOfGstin, gstinKey, sharedGstinWords } from "./gstin";
import { matchFirm, sharedFirmProblem } from "./parseInvoiceExcel";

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

describe("a file's firm whose GSTIN is another firm's, its own name on file (the scoped re-check's RR-4)", () => {
  // In the backup, KIRAN carried a GSTIN that is now MEERA's: copied by mistake and corrected since, or shared by the
  // two then. Taken as MEERA, KIRAN's bills were booked again under her. Neither is taken, as the server's
  // firm_of_gstin, and the words name both.
  const kiran = { id: 6, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" };
  const meera = { id: 7, name: "MEERA ORNAMENTS", gst_number: GSTIN };

  it("is neither, and says which is which", () => {
    expect(firmOfGstin([kiran, meera], GSTIN, " kiran gold  house")).toEqual({ firm: null, sharing: [], clash: [meera, kiran] });
    expect(clashWords(GSTIN, [meera, kiran]))
      .toBe(`its GSTIN ${GSTIN} is your firm MEERA ORNAMENTS's, and your firm KIRAN GOLD HOUSE has its name`);
    expect(firmOfGstin([kiran, meera], GSTIN, "MEERA ORNAMENTS")).toEqual({ firm: meera, sharing: [] });
    expect(firmOfGstin([kiran, meera], GSTIN, "KIRAN JEWELLERS")).toEqual({ firm: meera, sharing: [] });
  });

  it("is no firm in the Excel and CSV review, which says why", () => {
    expect(matchFirm([kiran, meera], "KIRAN GOLD HOUSE", GSTIN)).toBeNull();
    expect(sharedFirmProblem([kiran, meera], "KIRAN GOLD HOUSE", GSTIN)).toBe(`Its GSTIN ${GSTIN} is your firm MEERA `
      + "ORNAMENTS's, and your firm KIRAN GOLD HOUSE has its name: pick its firm before you upload it.");
  });
});

describe("a placeholder for a GSTIN (the scoped re-check's RR-5)", () => {
  // A firm can still hold "NA" from before H12. Read as a GSTIN, a backup's MAHESH JEWELLERS (NA) was taken as SHREE
  // GOLD (NA), and its bills sent under that name. A placeholder is no GSTIN, as the server's _row_firm asks first.
  it("finds no firm by it", () => {
    const shree = { id: 1, name: "SHREE GOLD", gst_number: "NA" };
    for (const placeholder of ["NA", " na ", "URP", "-"]) {
      expect(firmOfGstin([shree, aarav], placeholder, "MAHESH JEWELLERS"), placeholder).toEqual({ firm: null, sharing: [] });
    }
    expect(firmOfGstin([shree, { ...shree, id: 2, name: "SHREE GOLD BRANCH" }], "NA", "MAHESH JEWELLERS"))
      .toEqual({ firm: null, sharing: [] });
  });
});

describe("matchFirm, the Excel and CSV review's firm, as the server's _row_firm finds it", () => {
  it("of two firms of the sheet's GSTIN, is the one it names, else none", () => {
    expect(matchFirm([head, old, aarav], "KIRAN GOLD HOUSE", GSTIN)).toBe(old);
    expect(matchFirm([head, old, aarav], "KIRAN JEWELLERS", GSTIN)).toBeNull();
    expect(matchFirm([head, aarav], "KIRAN JEWELLERS", "08vrhfa2322d1zi")).toBe(head);
  });

  it("says why a sheet naming none of them is no firm's", () => {
    const branch = { id: 11, name: "KIRAN BRANCH", gst_number: GSTIN };
    expect(sharedFirmProblem([head, old, branch], "KIRAN JEWELLERS", GSTIN)).toBe(`3 firms have GSTIN ${GSTIN} (KIRAN GOLD `
      + "HOUSE PVT LTD, KIRAN GOLD HOUSE, KIRAN BRANCH), and this sheet names none of them: pick its firm before you upload it.");
    expect(sharedFirmProblem([head, old], "KIRAN GOLD HOUSE", GSTIN)).toBe("");
    expect(sharedFirmProblem([head], "KIRAN JEWELLERS", GSTIN)).toBe("");
  });
});
