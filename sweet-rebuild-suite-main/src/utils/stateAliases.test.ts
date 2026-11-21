import { describe, expect, it } from "vitest";
import fx from "@/test/fixtures/state-aliases.json";
import { STATE_ALIASES, STATE_CODES, gstStateName, isIntraState, normalizeStateName, stateCodeOf, stateNameCode } from "./taxRules";

// The audit rerun's NEW 10: a customer on file with "ORISSA" read as no State, so the bill form gave a bill to Odisha
// the shop's State and no "Sent to the buyer" choice. The one alias map, as billing/tests/test_state_aliases.py reads it.
describe("older and other State names, as today's States", () => {
  it("is the fixture's map, the server's", () => {
    expect(STATE_ALIASES).toEqual(fx.aliases);
    const listed = new Set(Object.values(STATE_CODES).map((name) => normalizeStateName(name)));
    for (const [name, code] of Object.entries(STATE_ALIASES)) {
      expect(STATE_CODES[code], name).toBeTruthy();
      expect(listed.has(name), name).toBe(false);
    }
  });

  it.each(fx.cases)("reads %j as %j, wherever a State name is read", (typed, code) => {
    expect(stateNameCode(typed)).toBe(code);
    expect(stateCodeOf("", typed)).toBe(code);
    // A file's State, as the GST list spells it (the Backup wizard's customers and firms).
    expect(gstStateName(typed)).toBe(code ? normalizeStateName(STATE_CODES[code]) : "");
  });

  it("makes an ORISSA buyer of a Rajasthan firm inter-state", () => {
    expect(isIntraState("", "08VRHFA2322D1ZI", "ORISSA", "RAJASTHAN")).toBe(false);
    expect(isIntraState("", "08VRHFA2322D1ZI", "KALINGA", "RAJASTHAN")).toBe(true);
  });
});
