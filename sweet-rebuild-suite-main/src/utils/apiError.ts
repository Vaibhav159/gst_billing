/**
 * Format an error from an `api.*` call (axios) into a human-readable message
 * that surfaces the actual backend response, not generic "Something went wrong".
 *
 * Handles:
 * - DRF validation errors: { field: ["msg"] }
 * - DRF detail: { detail: "msg" }
 * - Custom error: { error: "msg" } / { message: "msg" }
 * - Plain string body
 * - Network errors (no response)
 */
export function formatApiError(err: any, fallback = "Something went wrong"): string {
  if (!err) return fallback;
  // Network error — no response from server
  if (!err.response) {
    return err.message || fallback;
  }
  const { status, data } = err.response;
  if (typeof data === "string") {
    // Detect Django debug HTML / generic HTML and pull out the actual exception
    if (data.startsWith("<!DOCTYPE") || data.includes("<html") || data.includes("<pre class=\"exception_value\"")) {
      // Try Django's <pre class="exception_value">...
      const m = data.match(/<pre[^>]*class="exception_value"[^>]*>([\s\S]*?)<\/pre>/i);
      if (m) {
        const text = m[1].replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/gi, " ").trim();
        return `[${status}] ${text.slice(0, 300)}`;
      }
      // Try <title>
      const t = data.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (t) {
        return `[${status}] Server error — ${t[1].replace(/\s+/g, " ").trim().slice(0, 200)}`;
      }
      return `[${status}] Server returned an HTML error page. Check the server logs.`;
    }
    return `[${status}] ${data.slice(0, 400)}`;
  }
  if (!data || typeof data !== "object") return `[${status}] ${err.message || fallback}`;

  // DRF detail
  if (typeof data.detail === "string") return data.detail;
  // Custom error / message field
  if (typeof data.error === "string") return data.error;
  if (typeof data.message === "string") return data.message;
  // Array of errors
  if (Array.isArray(data.errors)) return data.errors.slice(0, 3).map(String).join("; ");
  // DRF field errors: { field: ["msg1", "msg2"], ... }
  const fieldErrors: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (Array.isArray(v)) {
      fieldErrors.push(`${k}: ${v.join(", ")}`);
    } else if (typeof v === "string") {
      fieldErrors.push(`${k}: ${v}`);
    }
  }
  if (fieldErrors.length) return fieldErrors.slice(0, 3).join(" | ");
  // Last resort — dump JSON
  try {
    return JSON.stringify(data).slice(0, 300);
  } catch {
    return `[${status}] ${err.message || fallback}`;
  }
}

/**
 * Status code as a short tag, e.g. "(401)" or "(network)".
 */
export function errorTag(err: any): string {
  if (!err) return "";
  if (!err.response) return "(network)";
  return `(${err.response.status})`;
}

/** The first message in a DRF field error, however deep: `{ lines: [{ quantity: ["…"] }] }` gives "…". */
function firstText(value: unknown): string | null {
  if (typeof value === "string") return value;
  for (const v of Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : []) {
    const text = firstText(v);
    if (text) return text;
  }
  return null;
}

/**
 * A refusal in the server's words, without the field's name a validation error carries: "note_date: A credit note
 * can't be dated after today" read as code (R2-F15). Anything else is formatApiError's.
 */
export function refusalWords(err: unknown, fallback = "Something went wrong"): string {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  const plain = !!data && typeof data === "object" && !Array.isArray(data)
    && !["detail", "error", "message"].some((key) => typeof (data as Record<string, unknown>)[key] === "string");
  return (plain && firstText(data)) || formatApiError(err, fallback);
}
