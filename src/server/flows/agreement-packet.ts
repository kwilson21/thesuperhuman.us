// An executed agreement's signed copy, its PDF packet (docs/plans/2026-11-signing-conversion.md, section 3,
// "agreement-packet.ts"), as today's `prepareAgreementArtifact` (src/lib/agreement-artifacts.ts) made it, and the owner's
// recovery of a stale attempt, as `recoverAgreementRendering` did.
//
// `preparePacket`: with no bucket, `StorageUnavailable` before anything is drawn or read; then an attempt id and the time
// drawn, the packet row read and `packetClaimable`, and the claim (A15): nothing more when it is not claimed. From then
// on every failure is the packet's own: the documents (the agreement, then the MSA it names, each only while executed),
// each document's certificate reads in turn (its template's source revision and label, its signatures), the certificates
// (`AgreementPacket.certify`), the stored packet under the certified key, the packet (`AgreementPacket.render`), the
// puts (the packet unless it was stored, its certificate, its manifest, each document's text), the two readbacks, and
// READY by attempt with its event (A16). A failure there is logged with today's line ("Agreement artifact preparation
// failed:", the error's name and its message, "Invalid JSON." for a SyntaxError) and the attempt is marked failed with the
// step it reached (render, storage or readback), so `preparePacket` then succeeds, as today's function returned. What
// escapes is what escaped today: `StorageUnavailable`, and a failed claim read, claim or FAIL write.
//
// `recoverStaleAttempt`: the packet row read, `packetRecoverable` (nothing when the owner named no attempt), and the
// recovery's compare-and-set (A17), whose write that changes no row is the same refusal.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { hashBytes } from "../../lib/agreement-artifacts";
import {
	AgreementPacket,
	type CertificateReads,
	PacketPreflight,
	type PreflightInputs,
	certificateReadsNeeded,
	hashing,
	type StoredPacketBytes,
} from "../agreement-services";
import {
	claimPacket,
	markPacketFailed,
	markPacketReady,
	type PacketFailedAt,
	readDocumentSignatures,
	readPacketClaim,
	readPacketDocuments,
	readPreflightMsa,
	readTemplateLabel,
	readTemplateSourceRevision,
	recoverPacket,
} from "../agreement-store";
import {
	packetClaimable,
	packetRecoverable,
	preflightFits,
	preflightOriginal,
	StaleAttemptUnconfirmed,
} from "../rules/agreement-packet";
import { AudioBucket } from "../services";

/** No bucket is bound: today's preparation throws before it claims ("Storage unavailable."). */
export class StorageUnavailable extends Data.TaggedError(
	"StorageUnavailable",
) {}

/** A bucket call of the packet rejected; `failure` is the rejection, whose name and message the packet's line prints. */
class PacketBucketFailed extends Data.TaggedError("PacketBucketFailed")<{
	readonly failure: unknown;
}> {}

/** What today's preparation threw by itself (`new Error(...)`): the line prints "Error" and this message. */
class PacketIncomplete extends Data.TaggedError("PacketIncomplete")<{
	readonly problem: "Not executed." | "Missing MSA." | "Readback mismatch.";
}> {}

/** The step a packet attempt has reached, moved as it goes, which a failure is recorded at (today's `errorCode`). */
type ReachedStep = { step: PacketFailedAt };

/** The name and message today's line prints for what it caught (artifacts.ts:327-338). */
function packetFailureLine<Failure>(failure: Failure) {
	return [
		failure instanceof Error ? failure.name : "UnknownError",
		failure instanceof SyntaxError
			? "Invalid JSON."
			: failure instanceof Error
				? failure.message
				: "Unknown failure.",
	];
}

const logged = <Failure>(failure: Failure) =>
	Effect.sync(() =>
		console.error(
			"Agreement artifact preparation failed:",
			...packetFailureLine(failure),
		),
	);

export type PacketRequest = {
	/** The agreement whose packet is prepared. */
	readonly agreementId: string;
	/** The time, read at each point the preparation reads it. */
	readonly now: () => Date;
	/** A new id: the attempt's, then the ready event's. */
	readonly newId: () => string;
};

const bucketCall = <A>(run: () => Promise<A>) =>
	Effect.tryPromise({
		try: run,
		catch: (failure) => new PacketBucketFailed({ failure }),
	});

/** The digest of bytes, as today's `hashBytes`; a rejection is the packet's failure. */
const digest = (bytes: ArrayBuffer | Uint8Array) =>
	hashing(() => hashBytes(bytes));

/**
 * The packet's work after its claim, in today's order; `reached` is moved to the step each failure is recorded at, as
 * today's `errorCode` was.
 */
const preparedAfterClaim = (
	request: PacketRequest,
	attempt: string,
	bucket: R2Bucket,
	reached: ReachedStep,
) =>
	Effect.gen(function* () {
		const packet = yield* AgreementPacket;
		const id = request.agreementId;

		const read = yield* readPacketDocuments(id);

		if ("missing" in read)
			return yield* Effect.fail(
				new PacketIncomplete({ problem: read.missing }),
			);

		const documents = read.documents;

		const reads: CertificateReads[] = [];

		// Each document in turn: a template row only where its stored values lack the revision or the label, as today.
		for (const document of documents) {
			const needed = certificateReadsNeeded(document);

			reads.push({
				sourceRevision: needed.sourceRevision
					? yield* readTemplateSourceRevision(document.template_id)
					: null,
				label: needed.label
					? yield* readTemplateLabel(document.template_id)
					: null,
				signatures: yield* readDocumentSignatures(document.id),
			});
		}

		const certified = yield* packet.certify(id, documents, reads);

		const existing = yield* bucketCall(() => bucket.get(certified.key));

		const stored: StoredPacketBytes | null = existing
			? {
					bytes: new Uint8Array(
						yield* bucketCall(() => existing.arrayBuffer()),
					),
					sha256: existing.customMetadata?.sha256,
				}
			: null;

		const rendered = yield* packet.render(documents, certified, stored);

		reached.step = "storage";

		if (!rendered.alreadyStored)
			yield* bucketCall(() =>
				bucket.put(certified.key, rendered.bytes, {
					httpMetadata: { contentType: "application/pdf" },
					customMetadata: { sha256: rendered.pdfHash },
				}),
			);

		yield* bucketCall(() =>
			bucket.put(certified.certificateKey, certified.certificate, {
				httpMetadata: { contentType: "application/json" },
				customMetadata: { sha256: certified.certificateHash },
			}),
		);

		yield* bucketCall(() =>
			bucket.put(certified.manifestKey, rendered.manifest),
		);

		for (const document of documents)
			yield* bucketCall(() =>
				bucket.put(
					`agreements/${document.id}/${document.text_sha256}.txt`,
					document.canonical_text,
				),
			);

		reached.step = "readback";

		const readback = yield* bucketCall(() => bucket.get(certified.key));

		const certificateReadback = yield* bucketCall(() =>
			bucket.get(certified.certificateKey),
		);

		const intact =
			readback !== null &&
			(yield* digest(yield* bucketCall(() => readback.arrayBuffer()))) ===
				rendered.pdfHash &&
			certificateReadback !== null &&
			(yield* digest(
				yield* bucketCall(() => certificateReadback.arrayBuffer()),
			)) === certified.certificateHash;

		if (!intact)
			return yield* Effect.fail(
				new PacketIncomplete({ problem: "Readback mismatch." }),
			);

		const readyAt = request.now().toISOString();
		const eventId = request.newId();

		yield* markPacketReady(id, {
			attempt,
			pdfKey: certified.key,
			pdfSha256: rendered.pdfHash,
			certificateKey: certified.certificateKey,
			certificateSha256: certified.certificateHash,
			manifest: rendered.manifest,
			bytes: rendered.bytes.length,
			readyAt,
			eventId,
			eventAt: request.now().toISOString(),
		});
	});

/** Prepares the agreement's packet, when it can be claimed (see above). */
export const preparePacket = (request: PacketRequest) =>
	Effect.gen(function* () {
		const bucket = yield* Effect.serviceOption(AudioBucket);

		if (Option.isNone(bucket))
			return yield* Effect.fail(new StorageUnavailable());

		const attempt = request.newId();
		const at = request.now();

		const claim = yield* readPacketClaim(request.agreementId).pipe(
			Effect.flatMap((facts) => packetClaimable.decide({ attempt, at }, facts)),
		);

		if (Option.isNone(claim)) return;

		if (!(yield* claimPacket(request.agreementId, claim.value))) return;

		const reached: ReachedStep = { step: "render" };

		// Every failure after the claim is the packet's own: logged once with today's line, then the attempt failed.
		const failed = <Failure>(failure: Failure) =>
			logged(failure).pipe(
				Effect.andThen(
					markPacketFailed(request.agreementId, attempt, reached.step),
				),
			);

		yield* preparedAfterClaim(request, attempt, bucket.value, reached).pipe(
			Effect.catchTags({
				AgreementStoreFailed: (cause) => failed(cause.failure),
				PacketNotRendered: (cause) => failed(cause.failure),
				PacketBucketFailed: (cause) => failed(cause.failure),
				HashFailed: (cause) => failed(cause.failure),
				PacketIncomplete: (cause) => failed(new Error(cause.problem)),
			}),
		);
	});

export type RecoveryRequest = {
	readonly agreementId: string;
	/** The attempt the owner saw rendering; none asks for no recovery. */
	readonly expectedAttempt: string | undefined;
	readonly confirmedStale: boolean;
	readonly now: () => Date;
};

/** The owner's recovery of a stale attempt before a retry: nothing without one named, else recovered or refused. */
export const recoverStaleAttempt = (request: RecoveryRequest) =>
	Effect.gen(function* () {
		const recovery = yield* readPacketClaim(request.agreementId).pipe(
			Effect.flatMap((facts) =>
				packetRecoverable.decide(
					{
						expectedAttempt: request.expectedAttempt,
						confirmedStale: request.confirmedStale,
						now: request.now(),
					},
					facts,
				),
			),
		);

		if (Option.isNone(recovery)) return;

		if (!(yield* recoverPacket(request.agreementId, recovery.value)))
			return yield* Effect.fail(new StaleAttemptUnconfirmed());
	});

/**
 * The send's preflight of the packet a signed offer will make (today's `preflightAgreementPacket`): the module loaded, the
 * sample MSA and SOW the templates make, the original MSA in the template MSA's place when the offer reuses one
 * (`preflightOriginal`), the sample packet rendered with the widest certificates and its reads marked, and its size with
 * the room the signer evidence needs (`preflightFits`). The offers area's AgreementPreflight
 * (src/server/offers-services.ts) answers its failures: a read that rejected is its PacketReadFailed, anything else a
 * packet that is not ready.
 */
export const preflightPacket = (
	inputs: PreflightInputs & { readonly reusedMsaId: string | null },
) =>
	Effect.gen(function* () {
		const preflight = yield* PacketPreflight;

		yield* preflight.load;

		const documents = yield* preflight.documents(inputs);

		if (inputs.reusedMsaId) {
			const original = yield* readPreflightMsa(inputs.reusedMsaId);

			yield* preflightOriginal.decide(null, { original });

			if (original !== null) documents[0] = original;
		}

		const bytes = yield* preflight.render(documents);

		yield* preflightFits.decide(null, { bytes: bytes.length });
	});
