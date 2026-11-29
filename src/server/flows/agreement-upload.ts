// The owner's upload of an agreement attachment (PUT /api/owner/requests/[id]/agreement-attachments;
// docs/plans/2026-11-signing-conversion.md, section 3), in the order the route has always kept, each decision a stage of
// src/server/rules/agreement-upload.ts: the signing setting and the query, type and body (`uploadQuery`); the body read
// within 10 MiB and its first bytes (`uploadBytes`); pdf-lib's page count (`PdfCheck`, `uploadPages`); the new id, the
// digest and the time; the object put; the request read (`acceptAttachment`: RequestNotFound, RequestClosed); and the
// batch (A24, the insert), whose raised guard is not retried: the request is read again and `refusedUpload` answers.
// After every refusal or failure past the put, the object is deleted unless its row was saved, as today; a failure of
// that check or delete is ignored by name, as today's inner catch ignored it.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { hashBytes } from "../../lib/agreement-artifacts";
import { readBodyWithin } from "../../lib/audio-project-uploads";
import { hashing, PdfCheck } from "../agreement-services";
import {
	insertAttachment,
	readAttachmentSaved,
	readSigningEnabled,
	readUploadRequest,
} from "../agreement-store";
import {
	ATTACHMENT_LIMIT_BYTES,
	acceptAttachment,
	attachmentKey,
	refusedUpload,
	uploadBytes,
	uploadPages,
	uploadQuery,
} from "../rules/agreement-upload";
import { AudioBucket } from "../services";

/** The bucket refused the attachment's put. The route logs `failure` once and answers its fixed 500. */
export class AttachmentPutFailed extends Data.TaggedError(
	"AttachmentPutFailed",
)<{ readonly failure: unknown }> {}

/** The bucket refused to delete an object after a refused upload (ignored by name). */
class AttachmentDeleteFailed extends Data.TaggedError(
	"AttachmentDeleteFailed",
) {}

export type UploadRequest = {
	/** The route's request id, or "" when it names none (which no request has). */
	readonly requestId: string;
	/** The URL's search parameters, by name. */
	readonly query: Readonly<Record<string, string>>;
	readonly contentType: string | null;
	readonly body: ReadableStream<Uint8Array> | null;
	/** The owner's email. */
	readonly owner: string;
	readonly now: () => Date;
	readonly newId: () => string;
};

/** What the owner's page is answered with: the attachment as stored. */
export type UploadedAttachment = {
	readonly filename: string;
	readonly version: string;
	readonly date: string;
	readonly sha256: string;
	readonly key: string;
	readonly bytes: number;
};

/** The object is deleted unless its row was saved; a failure of the check or the delete leaves it, as today. */
const removeObject = (bucket: R2Bucket, id: string, key: string) =>
	Effect.gen(function* () {
		if (yield* readAttachmentSaved(id)) return;

		yield* Effect.tryPromise({
			try: () => bucket.delete(key),
			catch: () => new AttachmentDeleteFailed(),
		});
	}).pipe(
		Effect.catchTags({
			AgreementStoreFailed: () => Effect.void,
			AttachmentDeleteFailed: () => Effect.void,
		}),
	);

/** The upload; answers the attachment as stored. */
export const uploadAttachment = (request: UploadRequest) =>
	Effect.gen(function* () {
		const bucket = yield* AudioBucket;

		const query = yield* readSigningEnabled().pipe(
			Effect.flatMap((setting) =>
				uploadQuery.decide(
					{
						query: request.query,
						contentType: request.contentType,
						hasBody: request.body !== null,
					},
					setting,
				),
			),
		);

		// SAFETY: `uploadQuery` refused unless there is a body. A body that fails while it is read is a defect, the route's
		// fixed 500 (today the handler threw there).
		const body = request.body as ReadableStream<Uint8Array>;

		const bytes = yield* Effect.promise(() =>
			readBodyWithin(body, ATTACHMENT_LIMIT_BYTES),
		).pipe(Effect.flatMap((read) => uploadBytes.decide({ bytes: read }, null)));

		const pages = yield* (yield* PdfCheck).pages(new Uint8Array(bytes));

		yield* uploadPages.decide({ pages }, null);

		const id = request.newId();
		const key = attachmentKey(id);
		const sha256 = yield* hashing(() => hashBytes(bytes));
		const at = request.now();

		/** Deletes the object unless its row was saved, then fails as the step before did. */
		const refused = <E>(failure: E) =>
			removeObject(bucket, id, key).pipe(Effect.andThen(Effect.fail(failure)));

		yield* Effect.tryPromise({
			try: () =>
				bucket.put(key, bytes, {
					httpMetadata: { contentType: "application/pdf" },
					customMetadata: { sha256 },
				}),
			catch: (failure) => new AttachmentPutFailed({ failure }),
		}).pipe(
			Effect.catchTags({ AttachmentPutFailed: (failed) => refused(failed) }),
		);

		const row = yield* readUploadRequest(request.requestId).pipe(
			Effect.flatMap((stored) =>
				acceptAttachment.decide(
					{
						id,
						requestId: request.requestId,
						query,
						sha256,
						bytes: bytes.byteLength,
						at,
						owner: request.owner,
					},
					stored,
				),
			),
			Effect.catchTags({
				RequestNotFound: (refusal) => refused(refusal),
				RequestClosed: (refusal) => refused(refusal),
				AgreementStoreFailed: (failed) => refused(failed),
			}),
		);

		yield* insertAttachment(row).pipe(
			Effect.catchTags({
				AgreementStoreFailed: (failed) => refused(failed),
				// The guard raised: the request read again says why, from its kind alone, as today.
				GuardRefused: () =>
					removeObject(bucket, id, key).pipe(
						Effect.andThen(readUploadRequest(request.requestId)),
						Effect.flatMap((stored) => refusedUpload.decide(null, stored)),
					),
			}),
		);

		return {
			filename: query.filename,
			version: query.version,
			date: query.date,
			sha256,
			key,
			bytes: bytes.byteLength,
		} satisfies UploadedAttachment;
	});
