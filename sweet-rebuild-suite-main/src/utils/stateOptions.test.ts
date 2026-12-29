/**
 * One State list for the customer, firm and Quick Add customer forms, the server's (D-29). "Jammu & Kashmir" from
 * their list went as "JAMMU & KASHMIR" and was refused, Andaman & Nicobar, Lakshadweep, Dadra & Nagar Haveli and
 * Daman & Diu weren't in it, and a GSTIN filled the State for only 10 or 30 of its codes.
 * src/test/fixtures/gst-states.json is the server's GST_CODE: billing/tests/test_state_list_parity.py checks that.
 */
import { describe, expect, it } from "vitest";
import gst from "@/test/fixtures/gst-states.json";
import { STATE_OPTIONS, stateChoices, stateOfGstin } from "./stateOptions";

describe("the forms' State list (D-29)", () => {
  // 99, the Centre's jurisdiction, is no place goods are supplied in: the server refuses it as a place of supply, and
  // a buyer given it was offered "Sent to the buyer · Centre Jurisdiction (99)" (review of D-29).
  it("holds every State and Union Territory of the server's list once, in the server's spelling, all but 99", () => {
    const { "99": centre, ...places } = gst.codes;
    expect(centre).toBe("CENTRE JURISDICTION");
    expect(Object.fromEntries(STATE_OPTIONS.map((o) => [o.code, o.value]))).toEqual(places);
    expect(STATE_OPTIONS).toHaveLength(Object.keys(places).length);
  });

  it("shows each as bills print it, the Union Territories the forms lacked among them", () => {
    expect(Object.fromEntries(STATE_OPTIONS.map((o) => [o.value, o.label]))).toMatchObject({
      "JAMMU AND KASHMIR": "Jammu & Kashmir", "ANDAMAN AND NICOBAR ISLANDS": "Andaman & Nicobar Islands",
      LAKSHADWEEP: "Lakshadweep", "DADRA AND NAGAR HAVELI": "Dadra & Nagar Haveli", "DAMAN AND DIU": "Daman & Diu",
      LADAKH: "Ladakh", RAJASTHAN: "Rajasthan",
    });
  });

  it("is in alphabetical order, with Other Territory, the GST code that is no State, last", () => {
    const labels = STATE_OPTIONS.map((o) => o.label);
    expect(labels.at(-1)).toBe("Other Territory");
    const states = labels.slice(0, -1);
    expect(states).toEqual([...states].sort((a, b) => a.localeCompare(b)));
  });

  it("adds a State held that the list hasn't, as a choice of its own: 99 as bills print it, else as stored", () => {
    expect(stateChoices("RAJASTHAN")).toBe(STATE_OPTIONS);
    expect(stateChoices("")).toBe(STATE_OPTIONS);
    expect(stateChoices("CENTRE JURISDICTION").at(-1)).toMatchObject({ value: "CENTRE JURISDICTION", label: "Centre Jurisdiction" });
    expect(stateChoices("ORISSA").at(-1)).toMatchObject({ value: "ORISSA", label: "ORISSA" });
    expect(stateChoices("ORISSA")).toHaveLength(STATE_OPTIONS.length + 1);
  });

  it("names the State of a GSTIN of every code, as the box holds it", () => {
    for (const [code, name] of Object.entries(gst.codes)) expect(stateOfGstin(`${code}AAAAA0000A1Z5`)?.value).toBe(name);
    expect(stateOfGstin("35")).toMatchObject({ value: "ANDAMAN AND NICOBAR ISLANDS", label: "Andaman & Nicobar Islands" });
    expect(stateOfGstin("28AAAAA0000A1Z5")).toBeUndefined();
    expect(stateOfGstin("3")).toBeUndefined();
  });
});
