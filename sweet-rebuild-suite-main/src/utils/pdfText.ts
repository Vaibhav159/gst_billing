/**
 * Text as a PDF prints it (W-4 of the breaker walkthrough). The PDFs set their text in the built-in Times fonts, which
 * have no emoji: 💍 in a party's or product's name printed as "=•". Each emoji is left out, with the spaces where it
 * was tidied, and the rest kept as typed. The screen keeps them. Hindi stays as it is: the owner wants no font for it.
 */

// A pictograph, or a flag's letter; ©, ® and ™ are in the fonts and stay. With its marks (skin tone, presentation
// selector, keycap, a flag's tags), and the pictographs a joiner makes one of; a mark left on its own after a digit.
const PICT = String.raw`(?:(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])`;
const MARK = String.raw`(?:[\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]|\uFE0E|\uFE0F|\u20E3)`;
const EMOJI = String.raw`(?:${PICT}${MARK}*(?:\u200D${PICT}${MARK}*)*|${MARK}+)`;
// A run of them, with the spaces on either side.
const RUN = new RegExp(String.raw`[ \t]*(?:${EMOJI})+[ \t]*`, "gu");

const lineBreak = (ch: string | undefined) => ch === undefined || ch === "\n" || ch === "\r";
// Punctuation that takes no space before it: "Bazaar 🏠, Udaipur" reads "Bazaar, Udaipur".
const closing = (ch: string | undefined) => ch !== undefined && /[,.;:!?)\]}]/.test(ch);

/** `text` without its emoji: one space where one stood between words, none at either end of a line or before punctuation. */
export function withoutEmoji(text: string): string {
  return text.replace(RUN, (run: string, at: number, whole: string) =>
    !lineBreak(whole[at - 1]) && !lineBreak(whole[at + run.length]) && !closing(whole[at + run.length]) && /[ \t]/.test(run) ? " " : "");
}

/** A copy of `value` with every string in it through withoutEmoji, however deep: a bill's names, lines and notes. */
export function withoutEmojiDeep<T>(value: T): T {
  if (typeof value === "string") return withoutEmoji(value) as T;
  if (Array.isArray(value)) return value.map(withoutEmojiDeep) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, withoutEmojiDeep(v)])) as T;
  }
  return value;
}
