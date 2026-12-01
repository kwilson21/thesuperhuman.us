// The signing area's emails, sent once a legal write has committed (docs/plans/2026-11-signing-conversion.md, section 3,
// "agreement-messages.ts"). Best effort: a failure here never changes what the write answered, and the caller ignores
// each by name (countersign, the sign route) or answers it with its fixed 500 (the owner's retries).
//
// `deliverNotices` sends an agreement's two signing notices, as today's `deliverAgreementNotifications`
// (src/lib/agreement-artifacts.ts) does: nothing when the mail is not configured (no Resend key or sender), before any
// read; then the agreement's request and receipt (`noticeAgreementFound`: nothing when the agreement is gone); then for
// each kind in order, an attempt id and the time drawn, the notice and its agreement read (`noticeClaimable`), the claim
// (A19, a compare-and-set answering the address), the mail with its idempotency key, and the outcome by attempt
// (`messageOutcome`: an uncertain answer writes nothing).
//
// `deliverCopies` sends each party a copy of the signed agreement, as today's `deliverAgreementCopies` does: the ready
// packet read, then nothing without one naming an object or without the mail or the bucket (`copyPacketReady`); the
// object read, then nothing when it is gone or over 25 MiB, and its bytes, then nothing when their digest is not the
// packet's (`copyPacketIntact`); then for each party in order, its signature (`copySigned`: skipped before anything is
// drawn when it has none), an attempt id and the time, the copy and its agreement read (`copyClaimable`), the claim
// (A18), the mail with the packet attached and its idempotency key, and the outcome with its event by attempt.
//
// `resetMessages` is the owner's retry-copy reset: the agreement's copies and notices read, then each table's reset
// (A20) with its own time, decided by `messagesToReset` and written by today's statement, whose own condition re-checks
// each row. The rules are in src/server/rules/agreement-messages.ts.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { hashBytes } from "../../lib/agreement-artifacts";
import { AgreementMail, hashing, mailAttachment } from "../agreement-services";
import {
	claimCopy,
	claimNotice,
	readCopyArtifact,
	readCopyClaim,
	readMessages,
	readNoticeAgreement,
	readNoticeClaim,
	readReceiptId,
	recordCopyOutcome,
	recordNoticeOutcome,
	resetCopies,
	resetNotices,
} from "../agreement-store";
import {
	COPY_ROLES,
	copyClaimable,
	copyMessage,
	copyPacketIntact,
	copyPacketReady,
	copySigned,
	messageOutcome,
	messagesToReset,
	NOTICE_KINDS,
	noticeAgreementFound,
	noticeClaimable,
	noticeMessage,
} from "../rules/agreement-messages";
import { AudioBucket } from "../services";

/** The bucket's read of the packet a copy attaches rejected. The caller logs `failure` once, or ignores it by name. */
export class CopyPacketReadFailed extends Data.TaggedError(
	"CopyPacketReadFailed",
)<{ readonly failure: unknown }> {}

export type NoticesRequest = {
	/** The agreement the notices are about (the SOW). */
	readonly agreementId: string;
	/** The sender (env.CONTACT_FROM_EMAIL). */
	readonly from: string;
	/** The site origin the owner's link points at. */
	readonly origin: string;
	/** The time, read at each point the delivery needs it. */
	readonly now: () => Date;
	/** A new attempt id, one per kind, drawn before its claim. */
	readonly newId: () => string;
};

/** Sends the agreement's signing notices that are pending and current; the mail service is optional (see above). */
export const deliverNotices = (request: NoticesRequest) =>
	Effect.gen(function* () {
		const configured = yield* Effect.serviceOption(AgreementMail);

		if (Option.isNone(configured)) return;

		const id = request.agreementId;

		const found = yield* readNoticeAgreement(id).pipe(
			Effect.flatMap((row) => noticeAgreementFound.decide(null, row)),
		);

		if (Option.isNone(found)) return;

		for (const kind of NOTICE_KINDS) {
			const attempt = request.newId();
			const at = request.now();

			const claim = yield* readNoticeClaim(id, kind).pipe(
				Effect.flatMap((facts) =>
					noticeClaimable.decide({ attempt, at }, facts),
				),
			);

			if (Option.isNone(claim)) continue;

			const email = yield* claimNotice(id, kind, claim.value);

			if (email === null) continue;

			const words = noticeMessage(kind, found.value, request.origin);

			const outcome = yield* configured.value.send(
				{
					from: request.from,
					to: [email],
					subject: words.subject,
					text: words.text,
				},
				`agreement-${id}-${kind}`,
			);

			const settled = yield* messageOutcome.decide(
				{ mail: outcome, at: request.now() },
				null,
			);

			if (Option.isSome(settled))
				yield* recordNoticeOutcome(id, kind, attempt, settled.value);
		}
	});

export type CopiesRequest = {
	/** The agreement whose copies go out. */
	readonly agreementId: string;
	/** The sender (env.CONTACT_FROM_EMAIL). */
	readonly from: string;
	/** The site origin the archive's link points at. */
	readonly origin: string;
	/** The time, read at each point the delivery needs it. */
	readonly now: () => Date;
	/** A new id: each party's attempt, then its outcome's event. */
	readonly newId: () => string;
};

const packetRead = <A>(run: () => Promise<A>) =>
	Effect.tryPromise({
		try: run,
		catch: (failure) => new CopyPacketReadFailed({ failure }),
	});

/** Sends each party's copy of the signed agreement that is pending; the mail and the bucket are optional (see above). */
export const deliverCopies = (request: CopiesRequest) =>
	Effect.gen(function* () {
		const id = request.agreementId;
		const mail = yield* Effect.serviceOption(AgreementMail);
		const bucket = yield* Effect.serviceOption(AudioBucket);

		const packet = yield* readCopyArtifact(id).pipe(
			Effect.flatMap((row) =>
				copyPacketReady.decide(
					{ configured: Option.isSome(mail) && Option.isSome(bucket) },
					row,
				),
			),
		);

		if (Option.isNone(packet) || Option.isNone(mail) || Option.isNone(bucket))
			return;

		const { pdf_key: key, pdf_sha256: expected } = packet.value;
		const object = yield* packetRead(() => bucket.value.get(key));

		const present = yield* copyPacketIntact.decide(
			{ expected },
			object === null ? null : { size: object.size },
		);

		if (Option.isNone(present) || object === null) return;

		const bytes = new Uint8Array(yield* packetRead(() => object.arrayBuffer()));

		const sha256 = yield* hashing(() => hashBytes(bytes));

		const intact = yield* copyPacketIntact.decide(
			{ expected },
			{ size: object.size, sha256 },
		);

		if (Option.isNone(intact)) return;

		for (const role of COPY_ROLES) {
			const signed = yield* readReceiptId(id, role).pipe(
				Effect.flatMap((signature) => copySigned.decide(null, { signature })),
			);

			if (Option.isNone(signed)) continue;

			const attempt = request.newId();
			const at = request.now();

			const claim = yield* readCopyClaim(id, role).pipe(
				Effect.flatMap((facts) =>
					copyClaimable.decide(
						{ attempt, at },
						{ ...facts, signature: signed.value },
					),
				),
			);

			if (Option.isNone(claim)) continue;

			const email = yield* claimCopy(id, role, claim.value);

			if (email === null) continue;

			const words = copyMessage(signed.value.receipt_id, request.origin);

			const outcome = yield* mail.value.send(
				{
					from: request.from,
					to: [email],
					subject: words.subject,
					text: words.text,
					attachments: [mailAttachment("signed-agreement.pdf", bytes)],
				},
				`agreement-${id}-${role}-${expected}`,
			);

			const settled = yield* messageOutcome.decide(
				{ mail: outcome, at: request.now() },
				null,
			);

			if (Option.isNone(settled)) continue;

			const eventId = request.newId();

			yield* recordCopyOutcome(id, role, {
				attempt,
				settled: settled.value,
				eventId,
				occurredAt: request.now().toISOString(),
			});
		}
	});

export type ResetRequest = {
	readonly agreementId: string;
	/** The owner confirmed that a send still marked sending did not go out. */
	readonly confirmedNotSent: boolean;
	/** The time, read once for each table's reset, as today's two statements each read it. */
	readonly now: () => Date;
};

/** The owner's reset of the agreement's failed (and confirmed stale) copies and current notices, back to pending. */
export const resetMessages = (request: ResetRequest) =>
	Effect.gen(function* () {
		const read = yield* readMessages(request.agreementId);

		const copies = yield* messagesToReset.decide(
			{ confirmedNotSent: request.confirmedNotSent, now: request.now() },
			{ copies: read.copies },
		);

		yield* resetCopies(request.agreementId, copies);

		const notices = yield* messagesToReset.decide(
			{ confirmedNotSent: request.confirmedNotSent, now: request.now() },
			{ notices: read.notices, agreement: read.agreement },
		);

		yield* resetNotices(request.agreementId, notices);
	});
