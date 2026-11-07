import { describe, expect, it } from "vitest";
import { dayMonth, narrowPeriod, periodDates } from "./periodName";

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

describe("dayMonth: a day as the readiness checks name it", () => {
  it("reads it off the string, never through a timezone", () => {
    expect(dayMonth("2026-11-30")).toBe("30 Nov");
    expect(dayMonth("2026-11-30", true)).toBe("30 Nov 2026");
    expect(dayMonth("2027-04-01", true)).toBe("1 Apr 2027");
  });
});

describe("periodDates: the days an invoice list covers, for its downloads' names (P1-b)", () => {
  it("takes a drill-down's dates over the year and month", () => {
    expect(periodDates({ fyFilter: "all", monthFilter: "all", startDate: "2026-09-01", endDate: "2026-09-15" })).toEqual({ start: "2026-09-01", end: "2026-09-15" });
  });

  it("takes a month picked within a financial year, in that year's calendar", () => {
    expect(periodDates({ fyFilter: "2026-27", monthFilter: "9" })).toEqual({ start: "2026-09-01", end: "2026-09-30" });
    expect(periodDates({ fyFilter: "2027-28", monthFilter: "2" })).toEqual({ start: "2028-02-01", end: "2028-02-29" });
  });

  it("takes the whole financial year, 31 March included", () => {
    expect(periodDates({ fyFilter: "2026-27", monthFilter: "all" })).toEqual({ start: "2026-04-01", end: "2027-03-31" });
  });

  it("has none for a list of every year", () => {
    expect(periodDates({ fyFilter: "all", monthFilter: "all" })).toBeNull();
  });
});
