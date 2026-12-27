/**
 * A pasted mobile number as its 10 digits (D-23): the inputs cut the text to 10 characters before taking the digits,
 * so "+91 98765 43210" became "9198765", refused, and "919876543210" the wrong "9198765432", saved and messaged.
 */
import { describe, expect, it } from "vitest";
import { mobileProblem, phoneDigits } from "./phone";

describe("phoneDigits (D-23)", () => {
  it.each([
    ["+91 98765 43210", "9876543210"],
    ["919876543210", "9876543210"],
    ["098765 43210", "9876543210"],
    ["98765-43210", "9876543210"],
    // A mobile can itself start with 91: only a 12-digit number carries the country code.
    ["91987 65432", "9198765432"],
  ])("reads %s as %s", (pasted, digits) => {
    expect(phoneDigits(pasted)).toBe(digits);
  });

  it("cuts nothing it can't read as one number, for the form to question", () => {
    expect(phoneDigits("98765432101")).toBe("98765432101");
    expect(phoneDigits("12345")).toBe("12345");
    expect(phoneDigits("0987654321")).toBe("0987654321");
  });
});

describe("mobileProblem (review of G8, M9 and S6)", () => {
  it.each(["9876543210", "6000000000", "7012345678", "8123456789"])("takes %s", (mobile) => {
    expect(mobileProblem(mobile)).toBeNull();
  });

  it.each([
    ["1412345678", "a landline, 0141 2345678 with its 0 dropped"],
    ["98765432101", "an 11-digit typo"],
    ["12345", "too short"],
    ["0987654321", "a 0 in front"],
  ])("refuses %s (%s)", (mobile) => {
    expect(mobileProblem(mobile)).toBe("Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.");
  });

  it("leaves a blank alone, and a number on file while it's unchanged", () => {
    expect(mobileProblem("")).toBeNull();
    expect(mobileProblem("1412345678", "1412345678")).toBeNull();
    expect(mobileProblem("1412345679", "1412345678")).toBe("Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.");
  });
});
