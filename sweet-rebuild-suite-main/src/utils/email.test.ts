/**
 * The forms take an e-mail address the server takes, and no other (D-28, review S6): their "x@y.z" check let "a@b.c"
 * through, which the server refuses, as "email: Enter a valid email address.". Each verdict here is Django's own
 * EmailValidator's, as generated into the fixture.
 */
import { describe, expect, it } from "vitest";
import fixture from "@/test/fixtures/email-validator.json";
import { isEmail } from "./email";

describe("isEmail, as Django's EmailValidator decides", () => {
  it.each(fixture.cases.map((c) => [c.email.length > 60 ? `${c.email.slice(0, 57)}…` : c.email, c.email, c.valid] as const))(
    "%s",
    (_label, email, valid) => {
      expect(isEmail(email)).toBe(valid);
    },
  );

  it("covers both verdicts", () => {
    expect(fixture.cases.some((c) => c.valid) && fixture.cases.some((c) => !c.valid)).toBe(true);
  });
});
