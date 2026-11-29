import { describe, expect, it } from "vitest";
import { mergeDifferences, mergeFills } from "./mergeParties";

describe("mergeDifferences (D-04)", () => {
  it("finds GSTINs both have and don't share, and States", () => {
    expect(mergeDifferences({ gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT" }, { gst_number: "27BBBBB0000B1Z5", state_name: "MAHARASHTRA" }))
      .toEqual({ gstin: ["24AAAAA0000A1Z5", "27BBBBB0000B1Z5"], state: ["Gujarat", "Maharashtra"] });
  });

  it("reads a State from a GSTIN", () => {
    expect(mergeDifferences({ gst_number: "24AAAAA0000A1Z5" }, { state_name: "MAHARASHTRA" })).toEqual({ state: ["Gujarat", "Maharashtra"] });
  });

  it("takes one registration written two ways, or one missing, as no difference", () => {
    expect(mergeDifferences({ gst_number: "27eeeee0000e1z5 ", state_name: "MAHARASHTRA" }, { gst_number: "27EEEEE0000E1Z5", state_name: "maharashtra" })).toEqual({});
    expect(mergeDifferences({ gst_number: "27EEEEE0000E1Z5" }, {})).toEqual({});
  });
});

describe("mergeFills (D-04)", () => {
  it("names what the target has none of", () => {
    expect(mergeFills({ gst_number: "27EEEEE0000E1Z5", pan_number: "EEEEE0000E", address: "Pune", state_name: "MAHARASHTRA", mobile_number: "9829012345" },
      { state_name: "MAHARASHTRA", address: "Mumbai" })).toEqual(["gst_number", "pan_number", "mobile_number"]);
  });

  it("gives no GSTIN of another State than the target's", () => {
    expect(mergeFills({ gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT" }, { state_name: "MAHARASHTRA" })).toEqual([]);
  });

  // As views._merge_fills (review of D-04): a Maharashtra GSTIN on a record with no State took "GUJARAT".
  it("gives no State or PAN the target's GSTIN contradicts", () => {
    expect(mergeFills({ state_name: "GUJARAT", pan_number: "ZZZZZ9999Z" }, { gst_number: "27EEEEE0000E1Z5" })).toEqual([]);
    expect(mergeFills({ state_name: "BOMBAY" }, { gst_number: "27EEEEE0000E1Z5" })).toEqual([]);
  });

  it("gives the State and PAN the target's GSTIN has", () => {
    expect(mergeFills({ state_name: "Maharashtra", pan_number: "eeeee0000e" }, { gst_number: "27EEEEE0000E1Z5" })).toEqual(["pan_number", "state_name"]);
  });

  // Review round 2: the source's own contradiction, or a placeholder, passed on.
  it("gives no State or PAN the GSTIN it takes contradicts, and no placeholder for a GSTIN", () => {
    expect(mergeFills({ gst_number: "27EEEEE0000E1Z5", state_name: "GUJARAT", pan_number: "ZZZZZ9999Z" }, {})).toEqual(["gst_number"]);
    expect(mergeFills({ gst_number: "NA", address: "Pune" }, {})).toEqual(["address"]);
  });

  it("gives no GSTIN the target's PAN contradicts", () => {
    expect(mergeFills({ gst_number: "27EEEEE0000E1Z5", state_name: "MAHARASHTRA" }, { pan_number: "ZZZZZ9999Z", state_name: "MAHARASHTRA" })).toEqual([]);
    expect(mergeFills({ gst_number: "27EEEEE0000E1Z5", state_name: "MAHARASHTRA" }, { pan_number: " eeeee0000e", state_name: "MAHARASHTRA" })).toEqual(["gst_number"]);
  });
});
