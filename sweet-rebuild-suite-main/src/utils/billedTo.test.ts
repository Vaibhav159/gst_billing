import { describe, expect, it } from "vitest";
import { billedTo } from "./billedTo";

// The bill kept its buyer as they were (B-27); the record has moved on since.
const copy = { name: "LOCAL BUYER", address: "Old Bazaar, Jaipur", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN" };
const record = { id: "5", name: "LOCAL BUYER & SONS", address: "New Road, Surat", gst_number: "24BBBBB0000B1Z5", state_name: "GUJARAT",
  mobile_number: "9829012345", pan_number: "ABCDE1234F" };

describe("billedTo (B-27)", () => {
  it("puts the bill's copy over the record, and keeps the record's mobile and PAN", () => {
    expect(billedTo({ party: copy }, record)).toEqual({ ...record, ...copy });
  });

  it("gives the record when the bill came without a copy, from a server before it", () => {
    expect(billedTo({}, record)).toBe(record);
  });

  it("gives the copy alone when the record isn't loaded", () => {
    expect(billedTo({ party: copy }, undefined)).toEqual(copy);
  });

  it("gives nothing with neither", () => {
    expect(billedTo({}, undefined)).toBeUndefined();
  });
});
