/**
 * What the shop is told of a customer name already on file (B-17). Names are unique (no migration, the user's answer),
 * and a second "Ramesh Kumar" was refused with the server's own words: "name: customer with this Customer Name already
 * exists".
 */
import { describe, expect, it } from "vitest";
import { findByName, isNameTaken, nameTakenText, sameName } from "./nameClash";

const onFile = { name: "Ramesh Kumar", address: "Old Bazaar, Jaipur - 302001", state_name: "RAJASTHAN", mobile_number: "9829012345" };

describe("nameTakenText (B-17)", () => {
  it("names the customer on file by town and mobile, and the new one's name with its town", () => {
    expect(nameTakenText(onFile, { name: " Ramesh Kumar ", address: "12 Lake Road\nUdaipur 313001" }, true)).toBe(
      '"Ramesh Kumar" is already a customer (Jaipur · 98290\u00a012345). Use them, or add the town to the name: "Ramesh Kumar, Udaipur".');
  });

  it("names the State when the address gives no town, and leaves out what isn't known", () => {
    expect(nameTakenText({ name: "Asha Devi", state_name: "GUJARAT" }, { name: "Asha Devi" }, true)).toBe(
      '"Asha Devi" is already a customer (Gujarat). Use them, or add the town to the name.');
    expect(nameTakenText({ name: "Asha Devi" }, { name: "Asha Devi" }, true)).toBe(
      '"Asha Devi" is already a customer. Use them, or add the town to the name.');
  });

  it("offers no customer to use where there is no bill to put them on", () => {
    expect(nameTakenText(onFile, { name: "Ramesh Kumar", address: "Udaipur" }, false)).toBe(
      '"Ramesh Kumar" is already a customer (Jaipur · 98290\u00a012345). Add the town to the name: "Ramesh Kumar, Udaipur".');
  });
});

describe("sameName (B-17)", () => {
  it("reads two names as one whatever their case and spaces", () => {
    expect(sameName("  ramesh   KUMAR ", "Ramesh Kumar")).toBe(true);
    expect(sameName("Ramesh Kumar, Udaipur", "Ramesh Kumar")).toBe(false);
    expect(sameName("", "")).toBe(false);
  });
});

describe("findByName (review of B-17)", () => {
  // An import's all-caps name beside the shop's: the server lists them by name, and a byte order puts "RAMESH KUMAR" first.
  const kota = { id: "40", name: "RAMESH KUMAR" };
  const jaipur = { id: "41", name: "Ramesh  Kumar " };

  it("finds the very name before one of it in another case, its spaces aside", () => {
    expect(findByName([kota, jaipur], " Ramesh Kumar")).toBe(jaipur);
    expect(findByName([jaipur, kota], "RAMESH KUMAR")).toBe(kota);
  });

  it("else one of it in another case, and no one for no name", () => {
    expect(findByName([kota], "Ramesh Kumar")).toBe(kota);
    expect(findByName([kota, jaipur], "Ramesh Kumar, Udaipur")).toBeUndefined();
    expect(findByName([{ id: "1", name: "" }], "  ")).toBeUndefined();
  });
});

describe("isNameTaken (B-17)", () => {
  it("is the server's refusal of a name on file, and nothing else", () => {
    expect(isNameTaken({ response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } })).toBe(true);
    expect(isNameTaken({ response: { status: 400, data: { mobile_number: ["Enter a valid mobile number."] } } })).toBe(false);
    expect(isNameTaken({ response: { status: 500, data: {} } })).toBe(false);
    expect(isNameTaken(new Error("Network Error"))).toBe(false);
  });
});

describe("the clash strip's town, when an address ends on its State (review of B-17)", () => {
  // As Indian bills write an address: "…, Jaipur, Rajasthan - 302001" named the State as the town, "…, India" India.
  const jaipur = { name: "Ramesh Kumar", address: "12 MG Road, Jaipur, Rajasthan - 302001", state_name: "RAJASTHAN", mobile_number: "9829012345" };

  it("names the town, not the State, of the customer on file and of the one being typed", () => {
    expect(nameTakenText(jaipur, { name: "Ramesh Kumar", address: "4 Lake Road, Udaipur, Rajasthan 313001" }, true)).toBe(
      '"Ramesh Kumar" is already a customer (Jaipur · 98290\u00a012345). Use them, or add the town to the name: "Ramesh Kumar, Udaipur".');
  });

  it("names the town of an address ending on India", () => {
    expect(nameTakenText({ ...jaipur, address: "Old Bazaar, Jaipur, India" }, { name: "Ramesh Kumar" }, true)).toBe(
      '"Ramesh Kumar" is already a customer (Jaipur · 98290\u00a012345). Use them, or add the town to the name.');
  });

  // From the round-3 review of B-17: past both a State and India, line by line, with a PIN joined to the town; a
  // Delhi locality is named (R22); a State alone names the State.
  const where = (address: string) => nameTakenText({ ...jaipur, address }, { name: "Ramesh Kumar" }, true).match(/\(([^·)]+)/)![1].trim();
  it.each([
    ["12 MG Road, Jaipur, Rajasthan, India - 302001", "Jaipur"],
    ["12 MG Road\nJaipur\nRajasthan 302001\nINDIA", "Jaipur"],
    ["Shop 4, Johari Bazaar, Jaipur-302003, Rajasthan", "Jaipur"],
    ["Karol Bagh, Delhi - 110005", "Karol Bagh"],
    ["Rajasthan", "Rajasthan"],
  ])("%j names %s", (address, town) => {
    expect(where(address)).toBe(town);
  });
});

describe("the strip's mobile (review of B-17)", () => {
  // "98290 12345" broke across two lines of the strip at 1280 px.
  it("keeps the mobile's two halves on one line", () => {
    expect(nameTakenText(onFile, { name: "Ramesh Kumar" }, true)).toContain("98290 12345");
  });
});
