import type { Invoice } from "./mockData";
import { formatMoney } from "./money";

/** wa.me wants country code + number, digits only. Indian mobiles are 10 digits. */
export function whatsappNumber(phone?: string | null): string {
  const digits = (phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return "91" + digits;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  if (digits.length === 11 && digits.startsWith("0")) return "91" + digits.slice(1);
  return digits;
}

/**
 * The words that go with the PDF the print page's WhatsApp sends, the one way a bill goes on WhatsApp (B-16): the bill
 * page's WhatsApp and the phone list's Share sent these words alone, with no PDF. The amount to the paisa and the date
 * as dd-mm-yyyy, as the bill prints them. Deliberately carries no link: the print route is behind login, so a recipient
 * who tapped the old link hit a login wall.
 */
export function invoiceShareText(invoice: Invoice): string {
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(invoice.invoice_date || "") || [];
  const date = y ? ` of ${d}-${m}-${y}` : "";
  return `Invoice ${invoice.invoiceNumber}${date} - ${formatMoney(invoice.total)} — Please find the PDF attached.`;
}
