/**
 * M16: the browser and the server place tax the same way, by one fixture.
 * billing/tests/test_tax_placement_parity.py reads the same file.
 */
import { describe, expect, it } from "vitest";
import cases from "@/test/fixtures/tax-placement.json";
import { gstr1Of, isIntraState, STATE_CODES, stateCodeOf } from "./taxRules";

describe("tax placement parity with billing/tax_rules.py (M16)", () => {
  it.each(cases.state_names)("state name $name resolves to '$code'", ({ name, code }) => {
    expect(stateCodeOf("", name)).toBe(code);
  });

  it.each(cases.placements)("$case", ({ firm, party, interstate }) => {
    expect(isIntraState(party.gstin, firm.gstin, party.state, firm.state)).toBe(!interstate);
  });

  it("lists every name in the browser's own state table", () => {
    const listed = new Set(cases.state_names.map((r) => `${r.name}|${r.code}`));
    for (const [code, name] of Object.entries(STATE_CODES)) expect(listed).toContain(`${name}|${code}`);
  });

  // Which table a sale files in, and where (review of G6): the CA Excel's columns say what classify_b2c files.
  it.each(cases.gstr1_tables)("$case", ({ firm, party, place, total, heads, table, pos }) => {
    // The stored sale's tax, when the case gives it (WK-3).
    const tax = heads ? { totalCGST: heads.cgst, totalSGST: heads.sgst, totalIGST: heads.igst } : {};
    const filed = gstr1Of({ placeOfSupply: place, total, ...tax }, { gst_number: party.gstin, state_name: party.state }, { gst_number: firm.gstin, state_name: firm.state });
    expect([filed.table.toLowerCase(), filed.place]).toEqual([table, pos]);
  });
});
