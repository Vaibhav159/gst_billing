/**
 * Whether the server takes an e-mail address: Django's EmailValidator (5.2), ported (D-28, review S6). The forms'
 * "x@y.z" check let "a@b.c" through, which the server refuses (a top-level domain has two letters or more), as a raw
 * "email: Enter a valid email address.". src/utils/email.test.ts checks each verdict against Django's.
 *
 * Django's lookbehinds ("(?<!-)": a label doesn't end with a dash) are written as labels whose first and last
 * characters aren't dashes: Safari before 16.4 can't read a lookbehind, and the app runs in an iOS shell.
 *
 * Where it differs: a Turkish dotless ı or dotted İ in the part before the "@". Python's case-blind matching takes
 * them for i and I, so Django accepts them; JavaScript's ("iu") doesn't fold them, so this refuses them. The round-2
 * review fuzzed 30,000 strings against Django: all 127 differences were of that kind. The fields hold 255
 * characters, so the forms' boxes take no more (round-2 review S-1), though up to 320 pass here, as in Django.
 */

// The local part: a dot-atom, or a quoted string.
const ATOM = "[-!#$%&'*+/=?^_`{}|~0-9A-Z]+";
const USER = new RegExp(
  `^${ATOM}(?:\\.${ATOM})*$|${String.raw`^"(?:[\x01-\x08\x0b\x0c\x0e-\x1f!#-\[\]-\x7f]|\\[\x01-\x09\x0b\x0c\x0e-\x7f])*"$`}`,
  "iu",
);
// A host of labels (letters of any script, digits, inner dashes), then a top-level domain of letters, or punycode.
const CHAR = String.raw`[a-z¡-￿0-9]`;
const LABEL = String.raw`${CHAR}(?:[a-z¡-￿0-9-]{0,61}${CHAR})?`;
const TLD = String.raw`(?:[a-z¡-￿][a-z¡-￿-]{0,61}[a-z¡-￿]|xn--[a-z0-9]{1,59})`;
const DOMAIN = new RegExp(String.raw`^${LABEL}(?:\.${LABEL})*\.${TLD}$`, "iu");
const LITERAL = /^\[([A-F0-9:.]+)\]$/i;
const ALLOWED = ["localhost"];

/** Python's ipaddress.IPv4Address: four decimal parts, 0-255, no leading zero. */
function isIPv4(text: string): boolean {
  const parts = text.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255 && (p === "0" || p[0] !== "0"));
}

/** Django's is_valid_ipv6_address: at most 39 characters, and Python's ipaddress.IPv6Address takes it. */
function isIPv6(text: string): boolean {
  if (text.length > 39) return false;
  const parts = text.split(":");
  if (parts.length < 3) return false;
  if (parts[parts.length - 1].includes(".")) {
    // An IPv4 tail is two hextets.
    if (!isIPv4(parts.pop()!)) return false;
    parts.push("0", "0");
  }
  if (parts.length > 9) return false;
  let skip: number | null = null;
  for (let i = 1; i < parts.length - 1; i++) {
    if (parts[i]) continue;
    if (skip !== null) return false; // one "::" only
    skip = i;
  }
  let hi: number;
  let lo: number;
  if (skip !== null) {
    hi = skip;
    lo = parts.length - skip - 1;
    if (!parts[0] && --hi) return false; // a leading ":" only as part of "::"
    if (!parts[parts.length - 1] && --lo) return false; // a trailing one likewise
    if (8 - (hi + lo) < 1) return false;
  } else {
    if (parts.length !== 8 || !parts[0] || !parts[7]) return false;
    hi = 8;
    lo = 0;
  }
  const hextets = [...parts.slice(0, hi), ...(lo ? parts.slice(-lo) : [])];
  return hextets.every((h) => /^[0-9a-f]{1,4}$/i.test(h));
}

export function isEmail(value: string): boolean {
  // Its length in characters, as Python counts them.
  if (!value || !value.includes("@") || [...value].length > 320) return false;
  const at = value.lastIndexOf("@");
  const user = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (!USER.test(user)) return false;
  if (ALLOWED.includes(domain) || DOMAIN.test(domain)) return true;
  const literal = LITERAL.exec(domain);
  return !!literal && (isIPv4(literal[1]) || isIPv6(literal[1]));
}
