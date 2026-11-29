/**
 * The bill form's device copies as a test reads them: each form has a slot of its own, `gst_invoice_draft:<copyId>`,
 * beside the old slot `gst_invoice_draft` (the save key's root fix, src/utils/billCopies.ts).
 */
const SLOT = "gst_invoice_draft";
// A copy as the tests read it: whatever the form wrote, its fields read freely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Copy = Record<string, any>;

/** Every bill copy on the device, newest first. */
export function deviceCopies(): Copy[] {
  const found: Copy[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (name !== SLOT && !name?.startsWith(`${SLOT}:`)) continue;
    try {
      const data = JSON.parse(localStorage.getItem(name!) ?? "null");
      if (data && typeof data === "object") found.push(data);
    } catch { /* not a copy */ }
  }
  return found.sort((a, b) => String(b.savedAt ?? "").localeCompare(String(a.savedAt ?? "")));
}

/** The device's bill copy (the newest, if there are more), or null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const deviceCopy = (): any => deviceCopies()[0] ?? null;
