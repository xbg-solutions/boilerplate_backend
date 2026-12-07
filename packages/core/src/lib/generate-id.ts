/**
 * Prefixed identifier generator — PII-safe, self-describing, collision-resistant.
 *
 * Format: `<prefix><15 random alphanumeric chars>`, alphabet `[A-Za-z0-9]`
 * (62 characters), ~89 bits of entropy in the body — ample for uniqueness and
 * unguessability. Rejection sampling avoids the modulo bias a naive `% 62`
 * would introduce.
 *
 * ─── Why prefixes at all ─────────────────────────────────────────────
 *
 * Firestore's auto-ids are random alphanumerics, which means a bare id tells
 * you nothing about what it identifies. Once ids cross service boundaries — an
 * account id handed to a product, an opportunity id mirrored into the
 * substrate — an unprefixed id in a log line or an error message cannot be
 * traced back to its type without guessing. A prefix makes every id
 * self-describing at the point you actually need it: in the middle of an
 * incident.
 *
 * ─── The registry ────────────────────────────────────────────────────
 *
 * Prefixes are allocated platform-wide, not per component, because several
 * components share a database and because ids travel between them. Two tiers:
 *
 * SINGLE LETTER (legacy — the space is effectively exhausted; do not allocate
 * new ones):
 *
 *   a  Account                    n  Note (build)
 *   u  User                       c  Checkpoint (build)
 *   o  Offer                      h  Support Thread (build; 't' taken)
 *   x  Session                    y  Support Reply (build; 'r' taken ad hoc)
 *   g  Contract (aGreement;       p  Project (build)
 *      'c' taken by Checkpoint)   b  Build Plan (build)
 *   j  Charge                     e  Build Plan Epic (build)
 *   i  Invoice                    t  Build Plan Ticket (build)
 *   l  Payable (liabiLity)        k  Build Plan Task (build; 't' taken)
 *   f  Product catalogue entry    d  Deliverable (build)
 *      (product oFFering)         s  Spec Entity (build)
 *   z  Event log envelope         m  Project Member (build)
 *
 * Only `q`, `v` and `w` were ever left, which is why the scheme below exists.
 *
 * MULTI-CHARACTER WITH A TRAILING UNDERSCORE (use this for everything new):
 *
 *   op_  Opportunity (fedi-CRM)
 *
 * The underscore is load-bearing, not decoration. The body alphabet is
 * `[A-Za-z0-9]`, so a bare two-letter prefix is ambiguous with a one-letter
 * prefix whose random body happens to start with the same character — `op8Kd…`
 * could be an Opportunity or an Offer. `_` is not in the alphabet, so `op_…`
 * cannot be confused with anything, and the namespace never runs out.
 *
 * Adding a type means adding a row here, in this file, so the allocation is
 * visible to every component at once. That is the entire point of it living in
 * the shared package rather than in whichever repo needed it first.
 *
 * Existing unprefixed ids stay valid. There is no migration: rewriting an id
 * means rewriting every reference to it, including rows in append-only audit
 * logs whose immutability is the reason they are trustworthy. Legacy ids are
 * recognisable precisely by having no prefix.
 */

import * as crypto from 'crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const BODY_LEN = 15;

// Accept only byte values below the largest clean multiple of the alphabet
// length: floor(256 / 62) * 62 = 248. Taking `byte % 62` over the full 0–255
// range would make the first 8 characters of the alphabet measurably more
// likely than the rest.
const REJECT_THRESHOLD = Math.floor(256 / ALPHABET.length) * ALPHABET.length;

/**
 * @param prefix A registered prefix from the table above — a legacy single
 *               letter, or a new-style `xx_`. Must be non-empty; an unprefixed
 *               id defeats the purpose and is rejected rather than silently
 *               produced.
 */
export function generateId(prefix: string): string {
  if (typeof prefix !== 'string' || prefix.length === 0) {
    throw new Error('generateId requires a non-empty prefix string');
  }

  const body: string[] = [];
  while (body.length < BODY_LEN) {
    // Over-draw so a run of rejected bytes rarely costs another syscall.
    const needed = BODY_LEN - body.length;
    const bytes = crypto.randomBytes(needed * 2);
    for (let i = 0; i < bytes.length && body.length < BODY_LEN; i++) {
      const b = bytes[i];
      if (b < REJECT_THRESHOLD) {
        body.push(ALPHABET[b % ALPHABET.length]);
      }
    }
  }

  return prefix + body.join('');
}

/** True if `id` carries the given prefix. Useful in guards and assertions. */
export function hasPrefix(id: string, prefix: string): boolean {
  return typeof id === 'string' && id.startsWith(prefix);
}
