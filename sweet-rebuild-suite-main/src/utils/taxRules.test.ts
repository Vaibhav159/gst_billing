import { describe, it, expect } from "vitest";
import ewayCases from "@/test/fixtures/eway-required.json";
import { defaultPlaceOfSupply, ewayRequired, gstStateName, gstTypeOf, hsnProblem, isIntraState, placeFromHeads, placeLabel, stateCode, stateInfo } from "./taxRules";

describe("stateCode", () => {
  it("takes the first two digits of a GSTIN", () => {
    expect(stateCode("08AAGPL3375F1ZO")).toBe("08");
  });
  it("is empty when there is no usable GSTIN", () => {
    expect(stateCode("")).toBe("");
    expect(stateCode(null)).toBe("");
    expect(stateCode("0")).toBe("");
  });
});

describe("isIntraState", () => {
  it("compares GSTIN state codes when both sides have one", () => {
    expect(isIntraState("08AAECD1234K1Z2", "08AAGPL3375F1ZO")).toBe(true);
    expect(isIntraState("27AABCR1718E1ZP", "08AAGPL3375F1ZO")).toBe(false);
  });

  it("falls back to state names for an unregistered party", () => {
    expect(isIntraState("", "08AAGPL3375F1ZO", "RAJASTHAN", "RAJASTHAN")).toBe(true);
    expect(isIntraState("", "08AAGPL3375F1ZO", "KERALA", "RAJASTHAN")).toBe(false);
  });

  it("is case and whitespace insensitive on state names", () => {
    expect(isIntraState("", "08AAGPL3375F1ZO", " rajasthan ", "RAJASTHAN")).toBe(true);
  });

  it("assumes local when nothing is known", () => {
    // The old inline rule returned inter-state here, so an empty capture form
    // opened on IGST and stayed there for unregistered local suppliers.
    expect(isIntraState("", "08AAGPL3375F1ZO")).toBe(true);
    expect(isIntraState("", "")).toBe(true);
  });
});

describe("stateInfo — place of supply for unregistered parties (audit B3)", () => {
  it("reads the code off a GSTIN", () => {
    expect(stateInfo("27AAAAA0000A1Z5", "")).toEqual({ name: "Maharashtra", code: "27" });
  });
  it("derives the code from the state name when there is no GSTIN", () => {
    // The Tally template returned code "" here — precisely the B2C case where
    // a printed place of supply is legally required.
    expect(stateInfo("", "Maharashtra").code).toBe("27");
    expect(stateInfo(undefined, "RAJASTHAN").code).toBe("08");
    expect(stateInfo(null, "kerala").code).toBe("32");
  });
  it("is blank, not wrong, when neither is known", () => {
    expect(stateInfo("", "")).toEqual({ name: "", code: "" });
    expect(stateInfo("", "Atlantis").code).toBe("");
  });
  it("GSTIN wins over a stale state name", () => {
    expect(stateInfo("08ABCDE1234A1Z5", "Maharashtra").code).toBe("08");
  });
});

describe("placeholder GSTINs (H12)", () => {
  it("gives a placeholder no state code", () => {
    expect(stateCode("NA")).toBe("");
    expect(stateCode("URP")).toBe("");
  });

  it("keeps a local walk-in saved with NA intra-state", () => {
    expect(isIntraState("NA", "08AAGPL3375F1ZO", "RAJASTHAN", "RAJASTHAN")).toBe(true);
    expect(isIntraState("URP", "08AAGPL3375F1ZO")).toBe(true);
  });
});

describe("the place of supply a sale starts on (B-05)", () => {
  it("is the shop's State for a walk-in from another State, who buys at the counter", () => {
    expect(defaultPlaceOfSupply("", "32", "08")).toBe("08");
  });

  it("is the buyer's State for a registered dealer from another State, whose goods are sent", () => {
    expect(defaultPlaceOfSupply("24AAACG1234A1Z5", "24", "08")).toBe("24");
  });

  it("is the shop's State for a dealer in the same State, and for a buyer of no known State", () => {
    expect(defaultPlaceOfSupply("08AABCS1429B1Z5", "08", "08")).toBe("08");
    expect(defaultPlaceOfSupply("", "", "08")).toBe("08");
  });

  it("reads a placeholder GSTIN as none", () => {
    expect(defaultPlaceOfSupply("NA", "32", "08")).toBe("08");
  });
});

describe("placeLabel", () => {
  it("names the State with its code, as the bill prints it", () => {
    expect(placeLabel("08")).toBe("Rajasthan (08)");
    expect(placeLabel("32")).toBe("Kerala (32)");
  });

  it("is blank for no place", () => {
    expect(placeLabel("")).toBe("");
  });

  it("shows a code the table doesn't know as it is", () => {
    expect(placeLabel("96")).toBe("96");
  });
});

describe("placeFromHeads (review of B-05)", () => {
  it("is the firm's State for a bill that charged CGST + SGST", () => {
    expect(placeFromHeads([{ cgst: "150", sgst: "150", igst: "0" }], "08", "32")).toBe("08");
  });

  it("is the buyer's State for a bill that charged IGST", () => {
    expect(placeFromHeads([{ igst: 300 }], "08", "32")).toBe("32");
  });

  it("is none for both kinds, neither, or IGST to a buyer in the firm's State or of no known State", () => {
    expect(placeFromHeads([{ cgst: 150, sgst: 150 }, { igst: 300 }], "08", "32")).toBe("");
    expect(placeFromHeads([{ cgst: 0, sgst: 0, igst: 0 }], "08", "32")).toBe("");
    expect(placeFromHeads([{ igst: 300 }], "08", "08")).toBe("");
    expect(placeFromHeads([{ igst: 300 }], "08", "")).toBe("");
  });
});

describe("gstStateName (A-27)", () => {
  it("spells a State as the GST list does, from its name or its code", () => {
    expect(gstStateName("Maharashtra")).toBe("MAHARASHTRA");
    expect(gstStateName(" jammu & kashmir ")).toBe("JAMMU AND KASHMIR");
    expect(gstStateName("27")).toBe("MAHARASHTRA");
    expect(gstStateName("8")).toBe("RAJASTHAN");
  });

  it("takes the GSTIN's State only when none is given, and gives none for a State the list doesn't know", () => {
    expect(gstStateName("", "08ABCDE1234F1Z0")).toBe("RAJASTHAN");
    expect(gstStateName("Maharastra", "27ABCDE1234F1Z0")).toBe("");
    expect(gstStateName("", "NA")).toBe("");
  });
});

describe("hsnProblem (C-19)", () => {
  it("takes a code of 4, 6 or 8 digits", () => {
    for (const code of ["7113", "711311", "71131910", " 7113 "]) expect(hsnProblem(code), code).toBe("");
  });

  it("names a code of any other length, or with anything but the digits 0-9", () => {
    expect(hsnProblem("71131")).toBe("HSN 71131 isn't 4, 6 or 8 digits");
    for (const code of ["71", "7113191", "711319100", "7113A1", "71-13", "\u0667\u0661\u0661\u0663"])
      expect(hsnProblem(code), code).toMatch(/isn't 4, 6 or 8 digits$/);
  });

  it("leaves a blank code alone: that's no HSN, said apart", () => {
    for (const code of ["", "  ", null, undefined]) expect(hsnProblem(code), String(code)).toBe("");
  });
});

describe("gstTypeOf (B-39)", () => {
  const line = (cgst: number, sgst: number, igst: number) => ({ cgst, sgst, igst });

  it("reads the tax a bill stores, not the type its party predicts", () => {
    expect(gstTypeOf({ isIGST: false, items: [line(0, 0, 300)] })).toBe("IGST");
    expect(gstTypeOf({ isIGST: true, items: [line(150, 150, 0)] })).toBe("CGST/SGST");
  });

  it("names a bill that stores both", () => {
    expect(gstTypeOf({ isIGST: true, items: [line(0, 0, 300), line(150, 150, 0)] })).toBe("IGST and CGST/SGST");
  });

  it("goes by the prediction for a bill that stores no tax", () => {
    expect(gstTypeOf({ isIGST: true, items: [line(0, 0, 0)] })).toBe("IGST");
    expect(gstTypeOf({ isIGST: false, items: [] })).toBe("CGST/SGST");
  });
});

// billing/tests/test_eway_and_users.py reads the same cases, so the bill page's prompt and the server agree (B-31).
describe("ewayRequired, as tax_rules.eway_required", () => {
  it.each(ewayCases.cases)("$case", ({ type, lines, required }) => {
    const items = lines.map((given) => {
      const line = { ...ewayCases.line_defaults, ...given };
      return {
        hsn: line.hsn, unit: line.unit, qty: Number(line.quantity), rate: Number(line.rate), amount: Number(line.amount),
        cgst: Number(line.cgst), sgst: Number(line.sgst), igst: Number(line.igst),
      };
    });
    expect(ewayRequired(type, items)).toBe(required);
  });
});
