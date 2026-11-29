import { describe, expect, it } from "vitest";
import { narrowPeriod } from "./periodName";

describe("narrowPeriod: the period an invoice list shows, when it is narrower than a financial year", () => {
  it("names a drill-down of one whole month by the month", () => {
    expect(narrowPeriod({ fyFilter: "all", monthFilter: "all", startDate: "2026-09-01", endDate: "2026-09-30" })).toBe("Sep 2026");
    expect(narrowPeriod({ startDate: "2028-02-01", endDate: "2028-02-29" })).toBe("Feb 2028");
    expect(narrowPeriod({ startDate: "2027-02-01", endDate: "2027-02-28" })).toBe("Feb 2027");
  });

  it("names a drill-down of a whole financial year by the year", () => {
    expect(narrowPeriod({ startDate: "2026-04-01", endDate: "2027-03-31" })).toBe("FY 2026-27");
  });

  it("names any other drill-down by its dates", () => {
    expect(narrowPeriod({ startDate: "2026-09-01", endDate: "2026-09-15" })).toBe("1 Sep 2026 to 15 Sep 2026");
    expect(narrowPeriod({ startDate: "2026-07-01", endDate: "2026-09-30" })).toBe("1 Jul 2026 to 30 Sep 2026");
  });

  it("names a month picked within a financial year, in that year's calendar", () => {
    expect(narrowPeriod({ fyFilter: "2026-27", monthFilter: "9" })).toBe("Sep 2026");
    expect(narrowPeriod({ fyFilter: "2026-27", monthFilter: "1" })).toBe("Jan 2027");
  });

  it("leaves an impossible date, as a hand-edited address might hold, to the caller", () => {
    expect(narrowPeriod({ startDate: "2026-13-01", endDate: "2026-13-31" })).toBeNull();
    expect(narrowPeriod({ startDate: "2026-09-01", endDate: "2026-09-31" })).toBeNull();
    expect(narrowPeriod({ fyFilter: "2026-27", monthFilter: "13" })).toBeNull();
  });

  it("leaves a whole financial year, every year, and half a range to the caller", () => {
    expect(narrowPeriod({ fyFilter: "2026-27", monthFilter: "all" })).toBeNull();
    expect(narrowPeriod({ fyFilter: "all", monthFilter: "all" })).toBeNull();
    expect(narrowPeriod({ fyFilter: "all", startDate: "2026-09-01" })).toBeNull();
  });
});
