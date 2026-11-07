/**
 * The build's vendor chunks, by package path (D-21), for vite.config.ts's manualChunks; tested in
 * src/test/vendorChunks.test.ts (review S-3).
 *
 * A heavy library gets a chunk of its own, so a page pays for it only when it uses it: the PDF stack (@react-pdf,
 * pdf-lib) on the print page, Batch Print and Bulk PDF; QR on the bill page and QR Verify; the charts on the pages that
 * draw them. JSZip comes with the pages that zip (src/utils/zipPdfs.ts), the Excel library with the pages that export.
 *
 * What every page uses is named too, into vendor-react. Rollup puts what a vendor chunk's libraries import into that
 * chunk unless another chunk claims it: vendor-pdf held React's JSX runtime and tslib, vendor-charts React itself, and
 * every page, the login included, loaded both (1 MB, 676 KB of it PDF). fflate is the PDF stack's and jsPDF's (the
 * statement): a chunk of its own keeps the statement off vendor-pdf.
 */
const SHARED = /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|@remix-run[\\/]router|tslib|clsx)[\\/]/;
const PDF = /node_modules[\\/](@react-pdf|pdf-lib|@pdf-lib|pdfkit|fontkit)[\\/]/;
const FFLATE = /node_modules[\\/]fflate[\\/]/;
const QR = /node_modules[\\/](qrcode|html5-qrcode)[\\/]/;
const CHARTS = /node_modules[\\/](recharts|d3-|victory-vendor)/;

/** The vendor chunk a module goes in, or undefined for Rollup's own chunking. */
export function vendorChunk(id: string): string | undefined {
  if (id.includes("commonjsHelpers") || SHARED.test(id)) return "vendor-react";
  if (PDF.test(id)) return "vendor-pdf";
  if (FFLATE.test(id)) return "vendor-fflate";
  if (QR.test(id)) return "vendor-qr";
  if (CHARTS.test(id)) return "vendor-charts";
  return undefined;
}
