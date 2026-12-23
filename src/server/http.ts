// Small things every route uses: errors, security headers and JSON schema helpers.
import type { BlockReason } from '../shared/types';

/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  status: number;
  reasons?: BlockReason[];
  constructor(status: number, message: string, reasons?: BlockReason[]) {
    super(message);
    this.status = status;
    this.reasons = reasons;
  }
}

export const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self' blob:; " +
    "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
};

/** A schema for an object that rejects unknown keys. */
export const object = (properties: Record<string, object>, required: string[] = []) =>
  ({ type: 'object', additionalProperties: false, properties, required });

export const integer = (minimum: number, maximum = 2147483647, fallback?: number) =>
  ({ type: 'integer', minimum, maximum, ...(fallback === undefined ? {} : { default: fallback }) });

/** Pattern for text that PostgreSQL can hold: no U+0000 and no half of a surrogate pair. */
export const STORABLE = '^[^\\0\\p{Cs}]*$';

// Word puts these into text, Arabic text above all, and nobody sees them: the three direction marks and the vertical tab.
const DROPPED = /[\u200e\u200f\u061c\v]/g;
// Other control characters except newline and tab, halves of surrogate pairs, and marks that show text in another order.
const REFUSED = /[^\P{Cc}\n\t]|[\p{Cs}\p{Bidi_Control}]/u;
// Some letters and symbols are blank by design: the Hangul fillers and the empty Braille pattern.
const VISIBLE = /(?![\p{Default_Ignorable_Code_Point}\u2800])[\p{L}\p{N}\p{P}\p{S}]/gu;

/**
 * A reason as it is stored: without invisible marks, trimmed, at most 300 characters, at least 3 of them visible. Call
 * it before the engine changes: a reason that the database refuses would stop the clock.
 */
export function writtenReason(raw = ''): string {
  const text = raw.replace(DROPPED, '');
  if (REFUSED.test(text)) throw new HttpError(400, 'The reason holds control characters. Type it again without them.');
  const reason = text.trim();
  if ((reason.match(VISIBLE)?.length ?? 0) < 3 || [...reason].length > 300) {
    throw new HttpError(400, 'Write a reason with at least 3 visible characters and at most 300.');
  }
  return reason;
}

export const DEPT_CODES = ['ER', 'RAD', 'OPD', 'OR', 'ICU', 'LAB', 'MED', 'SDU', 'ISO', 'SUR', 'PSY', 'PHA'];
export const idParams = object({ id: integer(1) }, ['id']);
