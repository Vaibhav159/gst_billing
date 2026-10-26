import { describe, expect, it } from "vitest";
import { findHeader } from "./importHeaders";

describe("findHeader: the file column an import field takes (A-28)", () => {
  const hsn = { key: "hsn", label: "HSN Code", aliases: ["hsn_code"] };
  const rate = { key: "gstRate", label: "GST Rate (%)", aliases: ["gst_tax_rate"] };

  it("maps the app's own backup columns", () => {
    expect(findHeader(["name", "hsn_code", "gst_tax_rate"], hsn)).toBe("hsn_code");
    expect(findHeader(["name", "hsn_code", "gst_tax_rate"], rate)).toBe("gst_tax_rate");
  });

  it("still maps a column named as the field is", () => {
    expect(findHeader(["Name", "HSN Code", "GST Rate (%)"], hsn)).toBe("HSN Code");
    expect(findHeader(["Name", "HSN Code", "GST Rate (%)"], rate)).toBe("GST Rate (%)");
  });

  it("maps nothing it can't tell", () => {
    expect(findHeader(["Name", "Weight"], rate)).toBeUndefined();
  });
});
