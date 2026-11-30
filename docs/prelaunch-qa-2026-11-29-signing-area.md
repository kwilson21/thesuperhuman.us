# Signing conversion, landing 3 (the owner agreement routes): release gate

Date: November 29, 2026
Repository: `kwilson21/thesuperhuman.us`
Pull request: [#438](https://github.com/kwilson21/thesuperhuman.us/pull/438), `claude/signing-landing-3` into `main`,
with the `conversion` label, merged at 23:49:04 UTC as `ca4141b3` (head `8b66bcd6`). It holds part 4 of the signing
area's conversion to Effect (`docs/plans/2026-11-signing-conversion.md`, section 8), built as seven small pull requests
(#430 to #436) that each merged into it after their own review. With it, the whole signing area runs on Effect.
Target: production `https://thesuperhuman.us`
Decisions: Kazon Wilson (below). The work was done with Claude Code; Codex reviewed each small pull request.
Rollback revision: the revision of `main` before the merge, or `git revert -m 1` of the merge, which puts the owner
routes back on today's code. The client routes stay on landing 2's code either way.

## Scope

The owner's agreement routes move from today's `src/lib` functions to Effect flows over the rules, store and services
that landing 1 added (#408). Each must answer exactly as before.

- #430: the packet flow (`preparePacket`, `recoverStaleAttempt`), `deliverCopies` and `resetMessages`, and the two
  retry actions of `POST /api/owner/requests/[id]/agreement` on them. `recoverAgreementRendering` and
  `deliverAgreementNotifications` are deleted.
- #431: countersign on `countersignAgreement`. `countersignAgreements`, `reusedMsaGuard`, `signatureInsert`,
  `prepareAgreementArtifact` and `deliverAgreementCopies` are deleted.
- #432: abandon, end, hold and record a copy on their flows; with it the whole request agreement route runs on flows.
  `closeObsoleteAgreementNotifications` and the route's own SQL are deleted.
- #433: six actions of `POST /api/owner/agreements` (preview, publish, template version, the contractor's details, the
  signing setting, access clean-up), with the route's command read by Effect Schema; no Zod remains in it.
  `publishTemplate`, `templateVersion`, `compareWithPrevious` and `cleanupAgreementAccess` are deleted.
- #434: retention preview and apply. `src/lib/agreement-retention.ts` is deleted.
- #435: the agreement attachment upload and download (`PUT` and `GET /api/owner/requests/[id]/agreement-attachments`)
  and the signed copy download (`GET /api/owner/agreements/[id]/file`). `src/lib/agreement-download.ts` is deleted.
- #436: the send preflight (the offers area's `AgreementPreflight`) on the packet flow's `preflightPacket`.
  `preflightAgreementPacket` is deleted.

No page markup, migration, binding or secret changes. The owner's sign-in check (`src/middleware.ts`) is unchanged.

## Owner decisions

- Owner, 2026-11-12, 2026-11-14 and 2026-11-15: as in landing 1's record
  (`docs/prelaunch-qa-2026-11-23-signing-landing-1.md`).
- Owner, 2026-11-23, in conversation: three landings, one deploy each; the two route switches land "Separately".
- Owner, 2026-11-29, in conversation: "Let's finish this up quickly"; landings 2 and 3 may merge to `main` once Codex and
  the Claude Code reviewers find nothing blocking, the golden corpora are neutral and CI is green, without the owner's
  check of each small PR ("Yes, merge when clean").

## Reviews

Each small PR had Codex's code and security reviews and a Claude Code review against today's code (one reviewer for
#430 to #432, one for #433 to #436).

| PR | Actions | Found and fixed |
|---|---|---|
| #430 | the two retries, the packet and the copies | none (Codex's P2 on reading `SITE_ORIGIN` before the program is configuration only; #437) |
| #431 | countersign | none (Codex's three P1s traced: a refused guard is not retried today either; the re-record was already its own commit; the route is whole by #432) |
| #432 | abandon, end, hold, record a copy | a formatting error in `src/server/flows/owner-request-agreement.ts` (CI's quality job), fixed in `e9d06b466` and merged up |
| #433 | templates, contractor's details, setting, access clean-up | none |
| #434 | retention preview and apply | Claude: the manifest's age was read before the check that its agreements are a list, so a `created_at` that cannot become text answered 500 where today answers 409; fixed in `ebf05fcb8`, with a test that fails without it |
| #435 | the upload and the two downloads | none |
| #436 | the send preflight | Codex: the reused MSA's eligibility was decided in SQL; now the store reads it by id and `preflightOriginal` decides, held to today's filtered read on sqlite (`86896b6b9`, hook `2045564b8`, re-record `cc3613aac`, test `7658c1a1b`) |

A fresh Claude Code review of both fixes on the stack's top (`8cdb75255`) found nothing blocking. It recorded probe
corpora on `main` and compared them with `golden:neutral`: 19 manifests, including those whose `created_at` cannot
become text, and 9 interleavings that change the reused MSA just before the preflight reads it. All were neutral. The
rule before the first fix was not neutral on exactly the four manifests with no list. Codex's other findings on #433
and #436 asked for re-records in commits of their own, which they already were. Non-blocking notes are in #437.

## Checks

On the top of the stack (`claude/signing-owner-07`):

- Before the review fixes, at `c89d3cc0d`: `pnpm test`, 454 files, 16,639 passed.
- After them, at `8cdb75255`: `pnpm run check` 0 errors; `pnpm run lint` and `pnpm run format:check` clean; the rules,
  flows, api, server, architecture and lib tests and the fixed corpora pass; CI ran the full suite on each PR's head.
- `pnpm run golden:neutral --all origin/main HEAD` at `8cdb75255`: NEUTRAL, 82 fixtures and 9,471 cases; 19 fixtures
  differ in D1 statements only (the
  re-pointed hooks and re-recorded fixtures of the eight owner agreements corpora, the eight request agreement corpora,
  the three attachment and file corpora, and the offer-send signing corpus); no case added, removed or renamed.
- Each re-record is its own commit that changes only fixtures.

## Known differences

Recorded in #436:

- An event id's UNIQUE or NOT NULL failure in a countersign or abandon batch, or a UNIQUE failure in publish on
  anything but the label, now answers the route's fixed 500 where today answers 409. None can be reached: the ids are
  random UUIDs, and in publish the version guard rules out a clash.
- A failure while reading or hashing an uploaded body, or hashing an owner copy, now answers the fixed 500 with its log
  line rather than a bare 500. Only the body's read can fail, when the owner's browser drops the upload midway; the
  browser never receives the answer, so only the log line differs.

One reachable difference found while building was fixed: a foreign-key failure in the countersign or abandon batch (an
agreement deleted between the read and the batch) answers today's 409, and golden cases hold it (#431).

## Applicable Definition of Done

### 1 to 4. Content, search, accessibility, performance

- **N/A.** No page markup or asset changes.

### 5. Forms and sensitive flows

- **PASS · Answers unchanged.** The golden corpora hold every recorded answer, email (Resend bodies and idempotency
  keys), R2 and KV operation, console line and table digest of the owner routes and the send preflight.

### 6. Privacy, legal and measurement

- **N/A.** No change to what is stored, sent or measured. Retention deletes the same rows and objects, in the same
  order, as today (#434's corpora).

### 7. Release and final QA

- **PASS · Checks and reviews.** Above.
- **PASS · CI before merge.** On #438's head `8b66bcd6`, all 20 check runs succeeded, the golden neutrality workflow
  among them; Codex's code and security reviews of the whole landing found nothing.
- **PASS · CI on the merge revision.** All 19 check runs on `ca4141b3` succeeded; `validate` at 23:57:52 UTC.
- **PASS · Production revision and live check.** The Workers build of `ca4141b3` succeeded at 23:50:38 UTC. Live check
  at 23:58:04 to 23:58:18 UTC: `https://thesuperhuman.us/` answered 200; `GET /api/owner/agreements/<an unknown
  id>/file` and `POST /api/owner/agreements` without sign-in each answered 302 to Cloudflare Access's sign-in, before
  the Worker, as before; and the client's `POST /api/offer/<an unknown token>/link` answered 404
  `{"ok":false,"error":"Website signing is off."}`, as at landing 2's check. The owner routes themselves need the
  owner's sign-in, so the golden corpora are their evidence.
- **N/A · Bindings, migrations.** None.

### 8. Private owner center

- **PASS · Access unchanged.** Every owner route still sits behind `src/middleware.ts`'s owner check, which this landing
  does not touch, and the routes' own owner checks answer as before: the two wire corpora record a visitor, a client
  session and no owner each refused with 403.

### Software agreement signing

- **N/A · Feature checks.** The signing behaviour is unchanged by design and held by the golden corpora; the feature's
  own checklist items were recorded when it shipped (`docs/prelaunch-qa-2026-09-30-software-signing.md`).

## Remaining work

- Done: the merge facts and live check above, recorded in a pull request of their own.
- The non-blocking notes in #410, #421 and #437.
- Next in the conversion plan: the discount pull requests 3 to 5.
