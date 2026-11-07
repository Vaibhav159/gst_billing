/**
 * The build's vendor chunks (D-21, review S-3), which nothing else in the repo guards. A shared library left unnamed goes
 * into the first vendor chunk that imports it, and every page then loads that chunk: React's JSX runtime and tslib put
 * the PDF library on every first load (1 MB). A library used by both the entry and the PDF stack belongs in vendor-react.
 */
import { describe, expect, it } from "vitest";
import { vendorChunk } from "../../vendorChunks";

const at = (path: string) => `/home/app/sweet-rebuild-suite-main/node_modules/${path}`;

describe("vendorChunk (D-21, review S-3)", () => {
  it.each([
    ["@react-pdf/renderer/lib/react-pdf.browser.js", "vendor-pdf"],
    ["@react-pdf/layout/lib/index.js", "vendor-pdf"],
    ["pdf-lib/es/index.js", "vendor-pdf"],
    ["@pdf-lib/standard-fonts/es/index.js", "vendor-pdf"],
    ["recharts/es6/index.js", "vendor-charts"],
    ["d3-scale/src/index.js", "vendor-charts"],
    ["victory-vendor/es/d3-shape.js", "vendor-charts"],
    ["qrcode/lib/browser.js", "vendor-qr"],
    ["html5-qrcode/esm/index.js", "vendor-qr"],
    ["fflate/esm/browser.js", "vendor-fflate"],
  ])("puts %s in %s", (path, chunk) => {
    expect(vendorChunk(at(path))).toBe(chunk);
  });

  it.each([
    "react/index.js", "react/jsx-runtime.js", "react-dom/client.js", "scheduler/index.js",
    "react-router/dist/index.js", "react-router-dom/dist/index.js", "@remix-run/router/dist/router.js",
    "tslib/tslib.es6.mjs", "clsx/dist/clsx.mjs",
  ])("puts %s, which every page uses, in vendor-react", (path) => {
    expect(vendorChunk(at(path))).toBe("vendor-react");
  });

  it("puts the CommonJS helpers every converted package imports in vendor-react", () => {
    expect(vendorChunk("\0commonjsHelpers.js")).toBe("vendor-react");
  });

  it("reads a Windows path the same way", () => {
    expect(vendorChunk("C:\\app\\node_modules\\@react-pdf\\renderer\\lib\\index.js")).toBe("vendor-pdf");
    expect(vendorChunk("C:\\app\\node_modules\\react\\jsx-runtime.js")).toBe("vendor-react");
  });

  it("leaves the rest to the default chunking: the app's own code, JSZip and the Excel library among them", () => {
    for (const id of [at("jszip/dist/jszip.min.js"), at("xlsx-js-style/dist/xlsx.min.js"), at("react-day-picker/dist/index.js"),
      at("framer-motion/dist/es/index.mjs"), "/home/app/sweet-rebuild-suite-main/src/pages/Reports.tsx"]) {
      expect(vendorChunk(id), id).toBeUndefined();
    }
  });
});
