/**
 * Emoji in a party's, product's or note's name printed on the bill's PDF as junk ("=•" for 💍, W-4 of the breaker
 * walkthrough): the PDF's Times fonts have none. They are left out of the PDF's text, the rest kept as typed. The
 * screen keeps them, and Hindi stays as it is (the owner: no font for it).
 */
import { describe, expect, it } from "vitest";
import { withoutEmoji, withoutEmojiDeep } from "./pdfText";

describe("withoutEmoji", () => {
  it("leaves the emoji out, and tidies only the spaces where it was", () => {
    expect(withoutEmoji("Ring 💍 House")).toBe("Ring House");
    expect(withoutEmoji("💍 Ring House")).toBe("Ring House");
    expect(withoutEmoji("Ring House 💍")).toBe("Ring House");
    expect(withoutEmoji("Ring💍House")).toBe("RingHouse");
    expect(withoutEmoji("Ring  House 💍💎 Gold")).toBe("Ring  House Gold");
    // No space is left before punctuation where the emoji stood (an address: "12 Bapu Bazaar 🏠, Udaipur").
    expect(withoutEmoji("12 Bapu Bazaar 🏠, Udaipur")).toBe("12 Bapu Bazaar, Udaipur");
    expect(withoutEmoji("Gold Ring 💍.")).toBe("Gold Ring.");
    expect(withoutEmoji("(Gold 💍) Ring")).toBe("(Gold) Ring");
  });

  it("takes whole emoji: joined ones, skin tones, flags, keycaps and the presentation selector", () => {
    expect(withoutEmoji("Family 👨‍👩‍👧 Jewellers")).toBe("Family Jewellers");
    expect(withoutEmoji("Thanks 🙏🏽")).toBe("Thanks");
    expect(withoutEmoji("India 🇮🇳 Gold")).toBe("India Gold");
    expect(withoutEmoji("Love ❤️ Gold")).toBe("Love Gold");
    expect(withoutEmoji("No. 1️⃣ Shop")).toBe("No. 1 Shop");
  });

  it("keeps what the PDF prints: Hindi, ₹, ©, ® and ™, line breaks, and a name with no emoji as it is", () => {
    for (const text of ["राम ज्वेलर्स", "Rs ₹1,000", "Tanishq® Gold™ ©2026", "12 Bazaar\nUdaipur", "  as typed  "]) {
      expect(withoutEmoji(text)).toBe(text);
    }
    expect(withoutEmoji("Shop 💍\nUdaipur")).toBe("Shop\nUdaipur");
  });
});

describe("withoutEmojiDeep", () => {
  it("does every string of a bill, its lines' too, and leaves the rest alone", () => {
    const bill = { name: "Asha 💍", total: 1030, items: [{ productName: "Ring 💎", qty: 1 }], note: null };
    expect(withoutEmojiDeep(bill)).toEqual({ name: "Asha", total: 1030, items: [{ productName: "Ring", qty: 1 }], note: null });
    expect(bill.name).toBe("Asha 💍");
  });
});
