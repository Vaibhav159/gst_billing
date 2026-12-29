/**
 * A part of the app loaded only when it's needed (D-21) that can't load fails the same way on every try in that page:
 * the browser keeps the failed module, so pressing again sends nothing. The words say to reload (review I-1).
 */
import { describe, expect, it } from "vitest";
import { isPartLoadFailure, loadPart, PartLoadError } from "./loadPart";

const reload = "Couldn't load part of the app (no connection, or it was just updated). Reload the page, then try again.";

describe("loadPart (review I-1)", () => {
  it("hands back the part when it loads", async () => {
    await expect(loadPart(() => Promise.resolve({ downloadReconExcel: "a function" }))).resolves.toEqual({ downloadReconExcel: "a function" });
  });

  it.each([
    ["Chrome and Edge", "Failed to fetch dynamically imported module: https://gst.example/assets/generateReconExcel-BrR_INj1.js"],
    ["Safari", "Importing a module script failed."],
    ["Firefox", "error loading dynamically imported module: https://gst.example/assets/generateReconExcel-BrR_INj1.js"],
  ])("says to reload when %s can't load it", async (_browser, words) => {
    const failed = loadPart(() => Promise.reject(new TypeError(words)));
    await expect(failed).rejects.toBeInstanceOf(PartLoadError);
    await expect(failed).rejects.toThrow(reload);
  });

  it("says to reload for a part Vite reported it couldn't load, whatever the words", async () => {
    const error = new Error("The network connection was lost.");
    window.dispatchEvent(Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload: error }));
    await expect(loadPart(() => Promise.reject(error))).rejects.toThrow(reload);
  });

  it("passes on any other failure as it was", async () => {
    const error = new Error("Sheet name cannot contain : \\ / ? * [ ]");
    await expect(loadPart(() => Promise.reject(error))).rejects.toBe(error);
    expect(isPartLoadFailure(error)).toBe(false);
  });
});
