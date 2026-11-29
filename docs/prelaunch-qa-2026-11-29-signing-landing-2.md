# Signing conversion, landing 2 (the client signing routes): release gate

Date: November 29, 2026
Repository: `kwilson21/thesuperhuman.us`
Pull request: [#429](https://github.com/kwilson21/thesuperhuman.us/pull/429), `claude/signing-landing-2` into `main`,
with the `conversion` label, merged at 22:15:40 UTC as `0085e26c` (head `f4ffaa5c`). It holds part 3 of
the signing area's conversion to Effect (`docs/plans/2026-11-signing-conversion.md`, section 8), built as five small
pull requests (#424 to #428) that each merged into it after their own review. Merge facts: recorded after the merge, in
the next pull request.
Target: production `https://thesuperhuman.us`
Decisions: Kazon Wilson (below). The work was done with Claude Code; Codex reviewed each small pull request.
Rollback revision: the revision of `main` before the merge, or `git revert -m 1` of the merge, which puts the client
routes back on today's code.

## Scope

Five live routes move from today's `src/lib` functions to Effect flows over the rules, store and services that landing
1 added (#408). Each must answer exactly as before.

- #424: `POST /api/offer/[token]/link` (the client asks for an emailed signing link), on `requestSigningLink`.
  `issueAgreementLink` and `reserveStudioAllowance` are deleted.
- #425: both verify pages (an emailed signing or archive link is opened and redeemed), on `redeemAgreementLink` through
  `src/server/redeem-page.ts`. `completeAgreementLink` is deleted.
- #426: `POST /api/offer/[token]/draft`, on `saveSigningFormDraft`, with the reads the draft, review and sign share
  (`src/server/flows/signing-front.ts`).
- #427: `GET` and `POST /api/offer/[token]/review`, on `readReviewDocument` and `reviewSigningDocuments`.
  `reviewAgreements`, `reviewOnce`, `otherRequestChangedClient` and `saveAgreementDraft` are deleted.
- #428: `POST /api/offer/[token]/sign`, on `signSigningDocuments`, with the signing notices through `deliverNotices`.
  `signAgreements`, `signingBatchRejected`, `sessionGuard` and `liveSigningGuard` are deleted.

No page markup, migration, binding or secret changes. The owner's agreement routes still run today's code until landing
3.

## Owner decisions

- Owner, 2026-11-12, 2026-11-14 and 2026-11-15: as in landing 1's record
  (`docs/prelaunch-qa-2026-11-23-signing-landing-1.md`).
- Owner, 2026-11-23, in conversation: three landings, one deploy each; the two route switches land "Separately".
- Owner, 2026-11-29, in conversation: "Let's finish this up quickly"; landing 1 "Merge it now"; and landings 2 and 3 may
  merge to `main` once Codex and the Claude Code reviewers find nothing blocking, the golden corpora are neutral and CI
  is green, without the owner's check of each small PR ("Yes, merge when clean").

## Reviews

Each small PR had Codex's code and security reviews and a focused Claude Code review against today's code.

| PR | Route | Found and fixed |
|---|---|---|
| #424 | signing link | none at review; the session gap below, fixed on #428's branch |
| #425 | verify pages | none |
| #426 | draft | Codex (P2, two): another offer's session was compared after its offer's live read (an outage there answered 500 instead of today's "no session"), and the clock was read after the session query instead of before |
| #427 | review | none (carries #426's fix) |
| #428 | sign | none (carries #426's fix) |

The fix (`137a87929` on #426, carried up by merges): `visitorSession` takes an optional offer id and refuses another
offer's session (`sessionOfOffer`) before that offer's live read, and the clock is read before the session query, as
today's `agreementSession` did. A fresh Claude Code review of the fix found the same gap on the signing link route
(#424's flow called `visitorSession` without the offer), fixed in `6942cd1e9` on #428's branch.
`tests/api/signing-session-read.test.ts` pins both on every route (14 cases); it passes on the pre-conversion code and
fails without the fixes. Non-blocking notes go to the follow-up issue.

One difference is kept, documented in #428 and #395 item 1: the sign flow draws every id before the sign rule decides,
where today fewer are drawn on four refusals. Ids are random, those refusals write nothing and answer as before, and the
success path draws exactly as today, so nothing observable changes.

## Checks

On the top of the stack (`claude/signing-client-05` at `6942cd1e9`):

- `pnpm run check`: 0 errors. `pnpm run lint` and `pnpm run format:check`: clean.
- The flows', rules', server, api, architecture, lib, security and pages tests: 254 files pass.
- Every golden corpus (`vitest run tests/golden`): 93 files, 9,842 passed.
- `pnpm run golden:neutral --all origin/main HEAD`: NEUTRAL, 82 fixtures and 9,471 cases; 7 fixtures differ in D1
  statements only (the re-pointed hooks and re-recorded fixtures of offer-link, agreements-link, offer-draft,
  offer-verify-page, agreements-verify-page, offer-review and offer-sign); no case added, removed or renamed.
- Each re-record is its own commit that changes only fixtures.

## Applicable Definition of Done

### 1 to 4. Content, search, accessibility, performance

- **N/A.** No page markup or asset changes; the verify pages render as before.

### 5. Forms and sensitive flows

- **PASS · Answers unchanged.** The golden corpora hold every recorded answer, email (Resend bodies and idempotency
  keys), R2 and KV operation, console line and table digest of the five routes; the session-read tests hold the two
  cases the corpora did not record.

### 6. Privacy, legal and measurement

- **N/A.** No change to what is stored, sent or measured.

### 7. Release and final QA

- **PASS · Checks and reviews.** Above.
- **PASS · CI before merge.** On #429's head `f4ffaa5c`, all 23 check runs succeeded, the golden neutrality workflow
  among them; Codex's code and security reviews of the whole landing found nothing.
- **PASS · CI on the merge revision.** All 21 check runs on `0085e26c` succeeded; `validate` at 22:21:01 UTC.
- **PASS · Production revision and live check.** The Workers build of `0085e26c` succeeded at 22:35:58 UTC. Live check
  at 23:05:32 UTC: `https://thesuperhuman.us/` answered 200, and `POST /api/offer/<an unknown token>/link` answered
  404 `{"ok":false,"error":"Website signing is off."}`, the answer recorded before the conversion while website signing
  is off.
- **N/A · Bindings, migrations.** None.

### 8. Private owner center

- **N/A.** No change; the owner routes switch in landing 3.

### Software agreement signing

- **N/A · Feature checks.** The signing behaviour is unchanged by design and held by the golden corpora; the feature's
  own checklist items were recorded when it shipped (`docs/prelaunch-qa-2026-09-30-software-signing.md`).

## Remaining work

- Done: the merge facts and live check above, recorded in landing 3's pull request.
- Landing 3: the owner agreement routes.
- The non-blocking notes in #410, #421 and the follow-up issue for this landing.
