// The owner's downloads (docs/plans/2026-11-signing-conversion.md, section 3, "owner-agreement-files.ts"): an agreement
// attachment of a request (GET /api/owner/requests/[id]/agreement-attachments) and an executed agreement's signed copy
// (GET /api/owner/agreements/[id]/file), each in the order the route has always kept. The owner already knows the row
// exists, so an object that is gone is an unexpected store state, answered as the route's logged 500 (B8, J1), not the
// visitors' 404.
// - The attachment: the row by its id and the request's id (`ownerAttachmentFound`: 404 without one), then its object.
// - The signed copy: the agreement, its copy row, then its object's bytes and their digest, each decided by `ownerCopy`
//   (src/server/rules/agreement-download.ts), which names the next fact to read.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { hashBytes } from "../../lib/agreement-artifacts";
import { hashing } from "../agreement-services";
import {
	readOwnerAttachment,
	readOwnerCopy,
	readSignedCopy,
} from "../agreement-store";
import { ownerAttachmentFound, ownerCopy } from "../rules/agreement-download";
import { AudioBucket } from "../services";

/** The bucket read of an owner's download rejected. The route logs `failure` once and answers its fixed 500. */
export class OwnerFileReadFailed extends Data.TaggedError(
	"OwnerFileReadFailed",
)<{ readonly failure: unknown }> {}

/** The row names an object the bucket does not hold: the route logs it once and answers its fixed 500 (B8). */
export class OwnerFileMissing extends Data.TaggedError("OwnerFileMissing") {}

const bucketRead = <A>(run: () => Promise<A>) =>
	Effect.tryPromise({
		try: run,
		catch: (failure) => new OwnerFileReadFailed({ failure }),
	});

/** The attachment's object, for the owner. */
export const ownerAttachmentFile = (request: {
	/** The `attachment` query value, or null without one. */
	readonly attachmentId: string | null;
	/** The route's request id, or null without one. */
	readonly requestId: string | null;
}) =>
	Effect.gen(function* () {
		const bucket = yield* AudioBucket;

		const found = yield* readOwnerAttachment(
			request.attachmentId,
			request.requestId,
		).pipe(Effect.flatMap((row) => ownerAttachmentFound.decide(null, row)));

		const object = yield* bucketRead(() => bucket.get(found.object_key));

		if (object === null) return yield* Effect.fail(new OwnerFileMissing());

		return object;
	});

/** The signed copy's bytes, for the owner. */
export const ownerSignedCopy = (id: string) =>
	Effect.gen(function* () {
		const bucket = yield* AudioBucket;
		const agreement = yield* readOwnerCopy(id);

		yield* ownerCopy.decide(null, { agreement });

		const copy = yield* readSignedCopy(id);
		const step = yield* ownerCopy.decide(null, { agreement, copy });

		// SAFETY: with its copy read and passed, `ownerCopy` names the object's bytes to read next.
		const { pdf_key: key } = step as { readonly pdf_key: string };

		const object = yield* bucketRead(() => bucket.get(key));

		if (object === null) return yield* Effect.fail(new OwnerFileMissing());

		const bytes = yield* bucketRead(() => object.arrayBuffer());
		const bytesSha256 = yield* hashing(() => hashBytes(bytes));

		yield* ownerCopy.decide(null, { agreement, copy, bytesSha256 });

		return bytes;
	});
