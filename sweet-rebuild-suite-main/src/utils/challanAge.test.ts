import { describe, expect, it } from "vitest";
import { challanAgeText, challanFlag, daysWithBuyer } from "./challanAge";

describe("an open challan's age", () => {
  it("counts whole calendar days", () => {
    expect(daysWithBuyer("2026-11-18", "2026-11-20")).toBe(2);
    expect(daysWithBuyer("2026-03-31", "2026-04-01")).toBe(1);
    expect(daysWithBuyer("2026-11-20", "2026-11-18")).toBe(0);
  });

  it("is flagged after a week, from 150 days, and at six months", () => {
    expect(challanFlag("2026-11-13", "2027-05-13", "2026-11-20", true)).toBe("none");
    expect(challanFlag("2026-11-12", "2027-05-12", "2026-11-20", true)).toBe("week");
    expect(challanFlag("2026-06-22", "2026-12-22", "2026-11-19", true)).toBe("due-soon");
    expect(challanFlag("2026-05-20", "2026-11-20", "2026-11-20", true)).toBe("due");
    expect(challanFlag("2026-05-20", "2026-11-20", "2026-11-20", false)).toBe("none");
  });

  it("says it in the words of the tab", () => {
    expect(challanAgeText("2026-11-18", "2027-05-18", "2026-11-20", true)).toBe("With the buyer 2 days");
    expect(challanAgeText("2026-11-19", "2027-05-19", "2026-11-20", true)).toBe("With the buyer 1 day");
    expect(challanAgeText("2026-06-22", "2026-12-22", "2026-11-19", true)).toBe("Bill or bring back by 22 Dec 2026");
    expect(challanAgeText("2026-05-20", "2026-11-20", "2026-11-21", true)).toBe(
      "6 months passed: a bill is due now (Sec 31(7))",
    );
    expect(challanAgeText("2026-05-20", "2026-11-20", "2026-11-21", false)).toBe("Closed");
  });
});
