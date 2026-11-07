/**
 * The ZIP of PDFs that Bulk PDF, Batch Print and the customer page's Download All make. Only they import this module, so
 * JSZip comes with them and making a ZIP fetches nothing; the pages that only name a download (Reports, the GST page,
 * the statement) import pdfFileName and stay without it (D-21). Loaded at the click, a ZIP that failed to load once
 * failed on every press until the page was reloaded (review I-1).
 */
import JSZip from "jszip";
import { uniqueNames } from "@/utils/pdfFileName";

/** A ZIP of the files, each under its own name; `written` counts the files it holds. */
export async function zipPdfs(files: { name: string; blob: Blob }[]): Promise<{ zip: Blob; written: number }> {
  const zip = new JSZip();
  const unique = uniqueNames();
  for (const f of files) zip.file(unique(f.name), f.blob);
  const written = Object.values(zip.files).filter((f) => !f.dir).length;
  return { zip: await zip.generateAsync({ type: "blob" }), written };
}
