# `@xbg.solutions/utils-content-crypto`

The shared crypto a product does its own content encryption with, over a data key it fetches
from **a custodian it nominates**.

## Who holds the key? You do — this package does not care

**This package contains no network code and no custodian.** It defines a four-method port,
`DekSource`, and ships no implementation of it, deliberately and permanently. What sits
behind that port is the consumer's decision: an HTTP service, a cloud KMS, a secrets
manager, a file in development. The package never learns which.

That is worth saying at the top because the prose below it used to assume the answer. This
package was written alongside XBG's own custody service and its docblocks say "Accounts"
where they mean "the custodian" — accurate for the install it was written in, and misleading
for every other. **A consumer went looking for a service it did not need and could not
reach** (reported 2026-09-17). Where you still see "Accounts" in a docblock, read "whatever
you put behind `DekSource`"; XBG's happens to be a service called Accounts.

### Implementing a `DekSource`

Four methods, and the contract matters more than the transport:

```ts
interface DekSource {
  getCurrentDek(accountId: string): Promise<DekHandle>;   // the WRITE path; MAY mint generation 1
  getDek(accountId: string, generation: number): Promise<DekHandle>;  // NEVER mints
  currentGeneration(accountId: string): Promise<number>;
  evict(accountId: string): void;                          // in-process, synchronous
}
```

- `accountId` is **whatever your product calls the key-holder** — an account, a tenant, an
  organisation, an installation. The package treats it as an opaque string and binds it into
  the AAD; it does not mean XBG's Accounts.
- **`getDek` must never mint.** A custodian that mints on a read silently makes every value
  under the missing generation permanently unreadable while reporting success.
- Build the handle with `dekHandleFromBase64`, which exists so a product can implement this
  port without reaching inside the package.
- Wrap it in `cachingDekSource` — `createContentCrypto` accepts only the branded
  `CachedDekSource`, because **the TTL is the revocation window**.
- Classify your failures. Grace covers UNAVAILABILITY and never REFUSAL: a custodian that is
  down may be waited out, a key that was destroyed may not.

XBG's own implementation of this port is roughly 200 lines in each consuming product. It is
not in this package and never will be.

---

Phase A of XBG's content-encryption programme. The plan, which describes that install's
custody arrangements specifically, is
`accounts.xbg.solutions/__docs__/01-content-key-custody.md`.

All twenty-three modules exist and the barrel is **135 values**, asserted as an equality
rather than a subset by `src/__tests__/index.test.ts`. The gates went in first, before the
code they constrain (build order, step 1), and they are still what holds the shape: the
barrel equality, the generated mirror, and `scripts/check-mirror.js`.

Each product supplies three things and nothing else: its **field registry**, its
**traversal**, and a **`KeyScope`** config. Neither the registry nor the traversal is ever
generalised into this package.

**Names, because an early draft of the plan used one for two things.** `KeyCustodian` is
**the custodian service** — in XBG's install that is Accounts, built in Phase B and living in
that repo; in yours it is whatever you nominate. This package's read-side
port is **`DekSource`**, and **`CachedDekSource`** is the branded decorator
`cachingDekSource` returns — the only thing `createContentCrypto` accepts, because the TTL
*is* the revocation window. Nothing here calls the port a custodian: the façade option and
the property on `ContentCrypto` are both **`dekSource`**, which is what the type already
said and what the field now says too.

## Three ways this package differs from the house shape, and why

The manifest is JSON and cannot hold a comment, so the reasons live here.

> **Now at `0.3.0`, and all seven consumers are on it** — Accounts, collab, Morph, sf-mapper,
> build, fedi-CRM and **input**, which joined the programme on 2026-11-02 and is not among the
> five the prose below anticipated.
>
> The version notes are the running record of why each bump happened; **0.2.0** and **0.3.0**
> are appended at the end of the list and together closed phase G. The `0.1.x` reasoning in the
> next paragraph is exactly why both were MINORS rather than patches: on the 0.x line a minor
> is the breaking bump, and each removed public surface.

- **`"version": "0.1.x"`, not `3.x`.** Every other package sits on the 3.x line and moved
  onto it together, so a major here is a line-wide event: 25 packages republished, five
  consumer repos upgraded in step. Publishing a package with zero consumers and no
  production data on that line means its first real-data correction becomes a 4.0.0 dragging
  twenty-four unrelated packages along — or, much worse, does not, and ships as a minor
  because the alternative was too expensive. Under caret semantics `^0.1.0` resolves
  `>=0.1.0 <0.2.0`, so **a minor bump is breaking**, which is the honest contract for a wire
  format that freezes on first write. It joins the 3.x line at the first line-wide publish
  after collab's Phase C is live on real data, and not before.

  **0.1.1** adds `dekHandleFromBase64` and nothing else. It is the door key material comes in
  through, and it went in because there was no door: a product's `DekSource` has to return a
  `DekHandle`, and no export on the barrel produced the `AccountDek` inside one. Found in
  collab's Phase C against the published 0.1.0, which is exactly the correction the 0.x line
  exists to absorb — under caret semantics a patch is the additive bump and a minor is the
  breaking one.

  **0.1.2** fixes a silent-plaintext bug, and it is the one this package exists to not have.
  Every plainness test asked `constructor === Object`, which is false for three unrelated
  things: a plain object from **another realm** (`structuredClone` under Jest, a `vm`
  context — its `Object` is a different function), a **null-prototype** object, and a **class
  instance**. The first two are documents. `walkDoc` skipped all three, so `encryptDoc`
  returned the document UNCHANGED and reported success, and the caller stored the plaintext
  it was holding — in STRICT mode, with no error. Reported by a consumer who found it through
  a test double and guarded on their own side; the guard belongs here.

  The fix is not "widen the test", because the three cases are not one case. The first two are
  now walked. The third is now **refused** with a `VALIDATION_ERROR` naming the class, because
  a Firestore `FieldValue` is a class instance and walking one would mangle a sentinel — which
  is what the original strictness was protecting, and it still is. Silence was never the third
  option. Leniency did not forgive it either: `reads: 'lenient'` forgave plaintext at a
  registered path, not a document that cannot be walked. (The mode itself was deleted at
  0.3.0 — see the version notes below. The refusal described here is unaffected: it was never
  a function of strictness.)

  The same realm-sensitive test sat at a blob root and inside a blob (`blob-codec.ts`,
  `blob-json.ts`). Those failed LOUDLY — `BLOB_ENCODE_FAILED`, never stored plaintext — so that
  half was a wrong refusal rather than a leak, and both now ask the PROTOTYPE whose constructor
  is named `Object` instead of testing identity against this realm's. A class instance inside a
  blob is still refused and still named.

  A patch, not a minor: no wire format moved, nothing already sealed reads differently, and
  every call that worked still works. What changed is that two calls which silently did
  nothing now do their job, and one which silently did nothing now throws.

  **0.1.4** adds the blob `PathSpec` so a collection's paths need not share one ceiling.

  **0.2.0 — phase G, part one (2026-11-04). The legacy surface is deleted.**
  `legacy-readers.ts` (305 lines), `migrateDoc`, `MigratedDoc` and `LegacyScope` are gone.
  They existed for collab's 279 v1/v2 values and nothing else, and collab's walk finished
  2026-09-13.

  A MINOR, which on this line is the breaking bump, and that is the honest shape: twelve
  barrel exports came off and the export-count assertion went **136 → 124**, its first ever
  decrease. The precondition was verified rather than assumed — zero `enc:v1:`/`enc:v2:`
  across collab's 685 documents, zero legacy `x-collab-*` object envelopes, and no consumer
  referencing a single legacy export.

  Two things fell out. **`KEY_OF` went** — a `WeakMap<object, RecordKey>` whose only reader
  was `migrateDoc`, which needed a session's key from outside the session; with no such
  operation the escape hatch had no caller, so `close()`'s promise that nothing holds the key
  afterwards is now structural. And `decodeValue` still RECOGNISES the v1/v2 wires on purpose:
  recognition is the parser, not the reader, so a stray legacy value fails `WRONG_KEY_LAYER`
  rather than reading as an ordinary string — and removing recognition would flip
  `isEncrypted()` for it, which is subtler than deleting a function.

  **0.3.0 — phase G, part two (2026-11-07). The `lenient` read mode is deleted.**
  `ReadStrictness` is now a one-member union, `'strict'`, kept as a type for the same reason
  `AadTightness` is kept at `'tight'`: loosening it must be a visible change somebody reviews.
  Both validators REFUSE `'lenient'` with the reason rather than coercing it — a product still
  declaring it asked for a behaviour that no longer exists, and coercion would surface at the
  first unsealed value instead of at the line that asked.

  48 references, but only TWO behavioural branches: one line each in `doc-codec.openStringValue`
  and `blob-codec.openBlobNode`. There is now no path through either codec that returns an
  unsealed value, which is the phase-G milestone itself — while the mode existed, "this store
  is fully encrypted" was a matter of configuration, and a lenient read of a plaintext value is
  indistinguishable from a correct one.

  **One behaviour genuinely changed, so check this if you call `openBlobNode` twice.** Leniency
  made it idempotent BY CONSTRUCTION, because an already-opened payload is a plain object that
  the plaintext row returned untouched. Under strict reads, opening twice THROWS
  `CONTENT_PLAINTEXT_AT_REGISTERED_PATH` on the second pass. That is correct — a caller opening
  the same value twice has lost track of whether it holds plaintext — but it is the one way
  0.3.0 is not a pure no-op.

  Across seven consumer repos, both releases together needed exactly **one** change: a
  sf-mapper test asserting `CONTENT_SCOPE.legacy` was `null`.

  **0.3.3 — a newer wire is refused by name (2026-12-05). A PATCH: a no-op on live data.**
  The groundwork for ever changing a primitive. The answer to "should there be a
  post-quantum option" is no — everything here is symmetric AES-256, which is
  already PQ-adequate (accounts `01` §4a) — but if a primitive ever does change, it
  changes by **wire version, readers first**, and a reader that predates the
  version must refuse it rather than misread it. Before 0.3.3 it could not:

  - **`wrap:v2:` was dropped by the tolerant parser**, so its holder vanished and
    `planRecordErasure` could delete a record a partner still held. That was the
    one fail-open. A newer wrap is now kept as a holder, `unwrapRecordKey` refuses
    it as `UNKNOWN_WIRE_VERSION`, and `planWraps` refuses to rewrap it at v1 while
    still allowing it to be removed.
  - **`enc:v4:` read as plaintext.** It is now `isEncrypted` — so a walk will not
    seal `enc:v3:` over it — and every content reader refuses it as
    `UNKNOWN_WIRE_VERSION`.

  The release that WRITES a new wire must therefore wait until every consumer is on
  0.3.3 or later. `newerWireVersion` documents the shape a future wire must keep.

  **0.3.2 — `planRecordErasure` (2026-11-11). A PATCH: one new export, nothing changed.**
  The erase sweep's classification — *last man standing* — as a pure planner.

  It is here for one reason: **five products were about to carry their own copy.**
  The rule is three lines over `isLastWrap` and `holdersOf`, both of which were
  already exported, so the temptation was to leave it in each product. The cost of
  one copy differing is deleting somebody else's record, or failing to delete a
  departed client's — and the programme has already paid for a hand-copied rule
  once, when fedi-CRM's placement sat in two walks with a docblock saying they
  must agree, drifted, and produced a one-way door.

  The product still supplies the records and performs the deletes; this decides
  only WHICH. Two things it deliberately does not do:

  - **It never asks whether a record can be READ.** Two destroyed account keys
    leave a record unreadable with a non-empty wrap set, and a destroy can be
    followed by a regenerate — so sweeping on unreadability deletes everything the
    moment one key is destroyed. See `isUnreachable`'s own note.
  - **It never looks at an ownership field.** A record still wrapped for a partner
    survives its owner's shred, because it is also somebody else's record.

  A malformed or empty wrap set is classified as an ORPHAN rather than thrown on:
  a key protecting nothing is a bug to find, not corruption to refuse on.

  **0.3.1 — `planDrain` gains `supersededBefore` (2026-11-09). A PATCH, deliberately.** On this
  line a patch is the additive bump, and this adds one optional argument: the planner behaves
  exactly as before when it is absent, so `^0.3.0` consumers pick it up with no code change at
  all. Only a caller that wants the guard passes it.

  It exists because **a backup un-drains.** Erasing a wrap makes content unreadable only while no
  copy of that wrap can be restored, so an install with a backup window cannot honestly drain
  inside it — the write would report an erasure it has not performed. Supply the instant the
  window opens and the drain is refused unless the generation stopped being current before it.

  Three details that are the whole design:

  - **The clock is the NEXT generation's `createdAt`.** A generation stops being current when its
    successor is minted. `retiredAt` cannot serve, because `planDrain` is what sets it.
  - **Only `through` is checked**, because it is the youngest generation in the drain — everything
    below it was superseded earlier, so one comparison covers the set.
  - **An absent or undated successor is REFUSED, not allowed.** The age is then unknowable, and an
    operation that erases wraps fails closed.

  The number stays out of the package on purpose: an install with no backups may drain
  immediately and correctly, and which of those an install is cannot be known from here. XBG's own
  window is 28 days, which is the retention on its Firestore backup schedules.

- **An `exports` map — the first in this repo.** The reason is the `./testing` subpath, not
  opacity: it keeps the in-memory `KeyStore` out of the barrel's type surface. The plan is
  right that a subpath export is not a security boundary, so `testing.ts`'s real boundary is
  a **runtime throw** inside a deployed function, which works identically in both trees. All
  five consumers compile at `moduleResolution: node16`, under which an `exports` map is
  authoritative and TypeScript will not fall back to `types` — so every condition carries
  `types` first. `"./package.json"` is exported because npm and some bundlers read it
  through the specifier and a closed map breaks them.

- **`"dependencies": {}` and `"peerDependencies": {}`, declared explicitly.** Empty rather
  than absent, because `scripts/check-mirror.js` assertion (5) reads them and because the
  emptiness is a property of the design: the package knows nothing about Firestore, Cloud
  Storage or KMS and must not learn. The only non-relative imports permitted anywhere in the
  tree are `node:crypto`, `node:zlib`, `node:util` and `node:stream`. If you find you need a
  dependency, that is a conversation, not an edit.

`tsconfig.json` also diverges — `node16`/`node16` and two extra strictness flags — and that
one is a JSONC file, so the reasons are in the file itself.

## The mirror is generated

`functions/src/utilities/content-crypto/` is a **byte-identical generated copy** of `src/`,
for this package and no other in the repo.

```
npm run mirror:check   # rides in on `npm test`, and runs in CI
npm run mirror:sync    # the repair. Hooked to nothing, on purpose
```

Editing the mirror by hand is a CI failure, and `mirror:sync` deletes such an edit rather
than merging it. The package tree is the source; the mirror is an artefact that happens to
be committed, because the functions tree has no build step that could generate it.
