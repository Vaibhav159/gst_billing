/**
 * A pasted mobile number as its 10 digits (D-23): "+91 98765 43210", "919876543210" and "098765 43210" are one number.
 * The inputs cut the text to 10 characters before taking the digits, so "919876543210" became the wrong "9198765432",
 * saved and messaged on WhatsApp. Nothing else is cut: a number of another length is the form's to question.
 */
export function phoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

/**
 * Why a mobile number won't do, or null: an Indian mobile is 10 digits, the first 6 to 9 (review of G8, M9 and S6). The
 * import page's quick-add saved an 11-digit typo, and "0141 2345678", a landline, passed as 1412345678. A number on
 * file from before the check stays while it's unchanged.
 */
export function mobileProblem(mobile: string, onFile = ""): string | null {
  if (!mobile || mobile === onFile) return null;
  return /^[6-9]\d{9}$/.test(mobile) ? null : "Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.";
}
