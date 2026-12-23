// The rule for a written reason: the same as the server's (writtenReason in src/server/http.ts), so that
// a button is enabled exactly when the server will take the text. No React, no three.js.

// Word puts these into text, Arabic text above all, and nobody sees them: the three direction marks and
// the vertical tab. They are dropped before anything is judged.
const DROPPED = /[\u200e\u200f\u061c\v]/g;
// Other control characters except newline and tab, halves of surrogate pairs, and marks that show text in another order.
const REFUSED = /[^\P{Cc}\n\t]|[\p{Cs}\p{Bidi_Control}]/u;
// Some letters and symbols are blank by design: the Hangul fillers and the empty Braille pattern.
const VISIBLE = /(?![\p{Default_Ignorable_Code_Point}\u2800])[\p{L}\p{N}\p{P}\p{S}]/gu;

/** At least 3 characters that can be seen and at most 300 characters in all (an emoji counts as one). */
export function reasonOk(raw: string): boolean {
  const text = raw.replace(DROPPED, '');
  const reason = text.trim();
  return !REFUSED.test(text) && (reason.match(VISIBLE)?.length ?? 0) >= 3 && [...reason].length <= 300;
}
