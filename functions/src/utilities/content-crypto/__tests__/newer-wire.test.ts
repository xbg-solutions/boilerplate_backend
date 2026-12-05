/**
 * A wire NEWER than this reader — `enc:v4:` and up, `wrap:v2:` and up.
 *
 * The rule (accounts `01-content-key-custody.md` §4a): a primitive changes by wire version, never
 * by a setting, and the rollout is readers first, then writers. That only works if a reader that
 * predates a version refuses it BY NAME. Before this release:
 *
 *   - `enc:v4:` read as an ordinary string — called plaintext by the codec, counted as plaintext by
 *     every walk and census, and re-sealable as `enc:v3:` over `enc:v4:`;
 *   - `wrap:v2:` was DROPPED by the tolerant wrap parser, so its holder vanished and
 *     `planRecordErasure` could delete a record a partner still held.
 *
 * The erasure test below is the one that matters most: it is the fail-OPEN case.
 */

import type { BlobSite } from '../blob-codec';
import { openBlobNode } from '../blob-codec';
import type { DekHandle } from '../custodian';
import { isContentCryptoError } from '../errors';
import {
  ENC_PREFIX_V3,
  WRAP_PREFIX,
  decodeValue,
  decryptField,
  encryptField,
  isEncrypted,
  newerWireVersion,
  versionOf,
} from '../field-codec';
import {
  assertKeyWraps,
  hasWrap,
  holdersOf,
  isLastWrap,
  mintRecordKey,
  parseKeyWraps,
  unwrapRecordKey,
  wrapRecordKey,
} from '../record-key';
import type { KeyWraps, RecordRef, WrapEntry } from '../record-key';
import { KEY_BYTES, dekFromBytes } from '../secret';
import { planRecordErasure, planWraps } from '../wrap-patch';

const PRODUCT = 'collab';
const OWNER = 'acc_owner';
const PARTNER = 'acc_partner';
const project: RecordRef = { type: 'project', id: 'p_1', path: 'projects/p_1' };
const AT = '2026-12-05T00:00:00.000Z';
const NOW = () => new Date(AT);

/** A body shaped like base64, as any future wire's will be. Its bytes are never opened. */
const BODY = `${'Q'.repeat(16)}:${'R'.repeat(40)}:${'S'.repeat(22)}==`;
const ENC_V4 = `enc:v4:${BODY}`;
const WRAP_V2 = `wrap:v2:${BODY}`;

function dek(accountId: string, generation: number): DekHandle {
  return { generation, key: dekFromBytes(Buffer.alloc(KEY_BYTES, 0xb2), `${PRODUCT}/${accountId}@${generation}`) };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return isContentCryptoError(err) ? err.code : `not ours: ${String(err)}`;
  }
  return undefined;
}

const newerWrap = (gen = 1): WrapEntry => ({ gen, wrapped: WRAP_V2, at: AT });

describe('newerWireVersion — recognition', () => {
  it.each([
    ['enc:v4:' + BODY, { layer: 'enc', version: 4 }],
    ['enc:v12:' + BODY, { layer: 'enc', version: 12 }],
    ['wrap:v2:' + BODY, { layer: 'wrap', version: 2 }],
    ['wrap:v9:abc-_DEF', { layer: 'wrap', version: 9 }],
  ])('recognises %s', (value, expected) => {
    expect(newerWireVersion(value)).toEqual(expected);
  });

  it.each([
    ['a known content version, even malformed', 'enc:v3:' + BODY],
    ['the known wrap version', 'wrap:v1:' + BODY],
    ['an OLDER, never-written version', 'wrap:v0:' + BODY],
    ['a leading zero', 'enc:v04:' + BODY],
    ['whitespace in the body — a user typing a title', 'enc:v4: hello world'],
    ['an empty body', 'enc:v4:'],
    ['another layer word', 'seal:v4:' + BODY],
    ['a non-string', 4],
    ['an absurd version', 'enc:v9999999:' + BODY],
  ])('does not recognise %s', (_label, value) => {
    expect(newerWireVersion(value)).toBeNull();
  });
});

describe('content on a newer wire', () => {
  it('is encrypted, but undecodable and unversioned here', () => {
    expect(isEncrypted(ENC_V4)).toBe(true);
    expect(decodeValue(ENC_V4)).toBeNull();
    expect(versionOf(ENC_V4)).toBeNull();
  });

  it('a newer WRAP wire is not content', () => {
    expect(isEncrypted(WRAP_V2)).toBe(false);
  });

  it('decryptField refuses it as UNKNOWN_WIRE_VERSION, not as a malformed value', () => {
    const key = mintRecordKey(project);
    expect(codeOf(() => decryptField(key, 'projects/p_1.title', ENC_V4))).toBe('UNKNOWN_WIRE_VERSION');
  });

  it('openBlobNode refuses it as UNKNOWN_WIRE_VERSION, never as plaintext at a registered path', () => {
    const key = mintRecordKey(project);
    const site: BlobSite = { collection: 'results', docId: 'r_1', fieldPath: 'payload' };
    expect(codeOf(() => openBlobNode(key, 'results/r_1.payload', ENC_V4, site, 'strict')))
      .toBe('UNKNOWN_WIRE_VERSION');
  });

  it('still seals a user string that merely LOOKS like a newer wire, and opens it back', () => {
    // The seal path never consults `isEncrypted`: the codec seals what it is given.
    const key = mintRecordKey(project);
    const aad = 'projects/p_1.title';
    const sealed = encryptField(key, aad, ENC_V4);
    expect(sealed.startsWith(ENC_PREFIX_V3)).toBe(true);
    expect(decryptField(key, aad, sealed)).toBe(ENC_V4);
  });
});

describe('a wrap on a newer wire', () => {
  const recordKey = mintRecordKey(project);
  const ownerWrap = wrapRecordKey({ productId: PRODUCT, dek: dek(OWNER, 1), accountId: OWNER, record: project, recordKey, now: NOW });
  const wraps: KeyWraps = { [OWNER]: ownerWrap, [PARTNER]: newerWrap() };

  it('is KEPT by the tolerant parser, so its holder is still a holder', () => {
    const parsed = parseKeyWraps(wraps);
    expect(Object.keys(parsed).sort()).toEqual([OWNER, PARTNER]);
    expect(holdersOf(parsed)).toEqual([OWNER, PARTNER]);
    expect(hasWrap(parsed, PARTNER)).toBe(true);
    expect(isLastWrap(parsed, OWNER)).toBe(false);
  });

  it('is accepted by assertKeyWraps — a carried-through holder is a real holder', () => {
    expect(() => assertKeyWraps(wraps)).not.toThrow();
  });

  it('planRecordErasure does NOT erase a record whose partner holds a newer wrap (the fail-open case)', () => {
    const plan = planRecordErasure({ accountId: OWNER, records: [{ record: project, wraps }] });
    expect(plan.toErase).toHaveLength(0);
    expect(plan.surviving.map((v) => v.record.path)).toEqual([project.path]);
    expect(plan.surviving[0].holders).toEqual([OWNER, PARTNER]);
  });

  it('a record held ONLY on newer wraps is surviving, not an orphan', () => {
    const plan = planRecordErasure({
      accountId: OWNER,
      records: [{ record: project, wraps: { [OWNER]: newerWrap(), [PARTNER]: newerWrap() } }],
    });
    expect(plan.orphans).toHaveLength(0);
    expect(plan.surviving).toHaveLength(1);
  });

  it('unwrapRecordKey refuses it as UNKNOWN_WIRE_VERSION, not as a broken wrap', () => {
    expect(codeOf(() => unwrapRecordKey({
      productId: PRODUCT, dek: dek(PARTNER, 1), accountId: PARTNER, record: project, wrap: newerWrap(),
    }))).toBe('UNKNOWN_WIRE_VERSION');
  });

  const planFor = (desired: Record<string, DekHandle>) => planWraps({
    current: wraps,
    desired,
    recordKey,
    productId: PRODUCT,
    record: project,
    granularity: 'aggregate',
    actorAccountId: OWNER,
    scope: 'this-record',
    now: NOW,
  });

  it('planWraps leaves a newer wrap at the same generation untouched — no write, no downgrade', () => {
    const patch = planFor({ [OWNER]: dek(OWNER, 1), [PARTNER]: dek(PARTNER, 1) });
    expect(Object.keys(patch.update)).toEqual([]);
  });

  it('planWraps REFUSES to rewrap a newer wrap at an older version (a rotation by an old writer)', () => {
    expect(codeOf(() => planFor({ [OWNER]: dek(OWNER, 1), [PARTNER]: dek(PARTNER, 2) })))
      .toBe('UNKNOWN_WIRE_VERSION');
  });

  it('planWraps still REMOVES a newer wrap — a revocation is never blocked by a version', () => {
    const patch = planFor({ [OWNER]: dek(OWNER, 1) });
    expect(patch.update[`keyWraps.${PARTNER}`]).toEqual({ op: 'delete' });
    expect(patch.holdersAfter).toEqual([OWNER]);
  });

  it('the wrap this release writes is still the known prefix', () => {
    expect(ownerWrap.wrapped.startsWith(WRAP_PREFIX)).toBe(true);
  });
});
