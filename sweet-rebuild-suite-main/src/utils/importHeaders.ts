/**
 * The file column an import field takes: first one named as the field's key, label or an alias, written any way;
 * failing that, the caller's own looser rule. The app's own backup names its product columns hsn_code and gst_tax_rate,
 * which matched neither, so a user mapped the rate by hand and it went in at a hundredth (A-28).
 */
export function findHeader(
  headers: string[],
  col: { key: string; label: string; aliases?: string[] },
  fallback?: (header: string) => boolean,
): string | undefined {
  const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const names = [col.key, col.label, ...(col.aliases ?? [])].map(flat);
  return headers.find((h) => names.includes(flat(h))) ?? (fallback ? headers.find(fallback) : undefined);
}
