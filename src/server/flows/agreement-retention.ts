// The owner's retention preview and apply (POST /api/owner/agreements, actions retention-preview and retention-apply;
// docs/plans/2026-11-signing-conversion.md, section 3), as today's `previewAgreementRetention` and
// `applyAgreementRetention` (src/lib/agreement-retention.ts) made them: every D1 read and batch and every R2 operation in
// today's order, each decision a rule's (src/server/rules/agreement-retention.ts, whose head lists them), the time an input.
//
// The preview: the scan and the chosen agreements' full rows (`retentionEligible`, `retentionRetiring`); for each, its
// objects listed and read (`listedObject`), each attachment its manifest names looked up (`objectsToDelete`), its row's
// hash and its offer's projects; the unattached PDFs (`unattachedToDelete`); then the bounded orphan scan of the attachment
// prefix (`scanCursor` from the saved marker, unless the apply runs it from the reviewed cursor; `orphanCandidate`,
// `orphanUnreferenced`, `orphanFound`), the marker moved on (`markerAfterPreview`), and the manifest (`retentionManifest`).
// The apply: the manifest checked (`manifestUsable`), a fresh preview from the reviewed cursor (`manifestFresh`), the
// reviewed manifest's hash; per agreement its archive closed (A25), its objects deleted (`objectUnchanged`), its rows
// retired (A25) with a receipt, and the clients no agreement names deleted; per unattached PDF its row read
// (`unattachedRowKept`) and its object (`unattachedUnchanged`), the row deleted (A25) and the object deleted, the row put
// back when the bucket refuses; per orphan (`orphanStillOld`, `orphanUnchanged`) its reservation (A25) and delete; and
// the marker moved on (`markerAfterApply`).
//
// Today's three catches are kept by name: an unreadable marker (MarkerUnreadable) restarts the scan; a failed listing with
// a saved cursor, outside an apply, is listed again from the first page once (BucketListFailed); a refused object delete
// of an unattached PDF puts its row back, then fails as it did (BucketDeleteFailed).
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
	type CanonicalJson,
	canonicalJson,
	hashBytes,
} from "../../lib/agreement-artifacts";
import type { JsonValue } from "../../lib/json-value";
import { hashOfferToken } from "../../lib/software-offers";
import { hashing } from "../agreement-services";
import {
	BucketDeleteFailed,
	BucketListFailed,
	closeRetiringArchive,
	deleteUnattachedRow,
	deleteUnusedClients,
	MarkerUnreadable,
	readOfferReferences,
	readOrphanReferences,
	readProjectEvidence,
	readRetainedAgreements,
	readRetentionFacts,
	readSharedReferences,
	readUnattachedFacts,
	readUnattachedRow,
	reserveOrphan,
	restoreUnattachedRow,
	type RetainedAgreement,
	retireAgreementRows,
} from "../agreement-store";
import {
	type AgreementScan,
	agreementPrefix,
	ATTACHMENT_PREFIX,
	type AttachmentEntry,
	listedObject,
	manifestFresh,
	manifestUsable,
	type MarkerRead,
	markerAfterApply,
	markerAfterPreview,
	ORPHAN_CURSOR_KEY,
	ORPHAN_LIMIT,
	type OrphanAttachment,
	objectsToDelete,
	objectUnchanged,
	orphanCandidate,
	orphanFound,
	orphanStillOld,
	orphanUnchanged,
	orphanUnreferenced,
	type References,
	type RetentionManifest,
	type RetiringAgreement,
	retentionEligible,
	retentionManifest,
	retentionRetiring,
	type StoredObject,
	scanCursor,
	unattachedRowKept,
	unattachedToDelete,
	unattachedUnchanged,
} from "../rules/agreement-retention";
import { AudioBucket } from "../services";

/** A bucket read or put of retention rejected. The route logs `failure` once and answers its fixed 500. */
export class RetentionBucketFailed extends Data.TaggedError(
	"RetentionBucketFailed",
)<{ readonly failure: unknown }> {}

/** A retiring agreement's stored attachment manifest is not JSON. The route logs `failure` once and answers its 500. */
export class ManifestUnreadable extends Data.TaggedError("ManifestUnreadable")<{
	readonly failure: unknown;
}> {}

const bucketCall = <A>(run: () => Promise<A>) =>
	Effect.tryPromise({
		try: run,
		catch: (failure) => new RetentionBucketFailed({ failure }),
	});

/** The digest of an object's bytes, as today's `hashBytes`; null when the object is gone. */
const digestOf = (object: R2ObjectBody | null) =>
	Effect.gen(function* () {
		if (object === null) return null;

		const bytes = yield* bucketCall(() => object.arrayBuffer());

		return yield* hashing(() => hashBytes(bytes));
	});

/** The items of a stored attachment manifest, parsed as today's preview parses them. */
const attachmentsOf = (text: string) =>
	Effect.try({
		// SAFETY: attachment_manifest_json is JSON.stringify of the validated attachments the review writes (or [] for an MSA), so each item has a key and a sha256 string, as today's preview read it.
		try: () => JSON.parse(text) as AttachmentEntry[],
		catch: (failure) => new ManifestUnreadable({ failure }),
	});

/** The cursor marker as read: absent, read with its body parsed, or unreadable (its body or its JSON failed). */
const readMarker = (bucket: R2Bucket) =>
	Effect.gen(function* () {
		const marker = yield* bucketCall(() => bucket.get(ORPHAN_CURSOR_KEY));

		if (marker === null) return { kind: "absent" } satisfies MarkerRead;

		return yield* Effect.tryPromise({
			try: async (): Promise<MarkerRead> => ({
				kind: "read",
				etag: marker.etag,
				// SAFETY: JSON.parse gives a JSON value; `MarkerRead` holds it as one.
				saved: JSON.parse(
					new TextDecoder().decode(await marker.arrayBuffer()),
				) as JsonValue,
			}),
			catch: () => new MarkerUnreadable(),
		}).pipe(
			Effect.catchTags({
				MarkerUnreadable: () =>
					Effect.succeed({
						kind: "unreadable",
						etag: marker.etag,
					} satisfies MarkerRead),
			}),
		);
	});

/**
 * Lists the attachment prefix's page that starts at `cursor`, with today's options: the scan names its cursor (undefined
 * for the first page), and the retry after a failed listing names none.
 */
const listAttachments = (
	bucket: R2Bucket,
	cursor: string | null,
	retry = false,
) =>
	Effect.tryPromise({
		try: () =>
			retry
				? bucket.list({ prefix: ATTACHMENT_PREFIX, limit: ORPHAN_LIMIT })
				: bucket.list({
						prefix: ATTACHMENT_PREFIX,
						limit: ORPHAN_LIMIT,
						cursor: cursor ?? undefined,
					}),
		catch: (failure) => new BucketListFailed({ failure }),
	});

/** One retiring agreement as the preview reads it: its objects, then its row's hash and its offer's projects. */
const scanAgreement = (
	bucket: R2Bucket,
	row: RetainedAgreement,
	retiring: readonly RetiringAgreement[],
	attachments: readonly AttachmentEntry[],
) =>
	Effect.gen(function* () {
		const listed: StoredObject[] = [];
		let cursor: string | undefined;

		do {
			const page = yield* Effect.tryPromise({
				try: () => bucket.list({ prefix: agreementPrefix(row.id), cursor }),
				catch: (failure) => new BucketListFailed({ failure }),
			});

			for (const object of page.objects) {
				const digest = yield* digestOf(
					yield* bucketCall(() => bucket.get(object.key)),
				);

				listed.push(
					yield* listedObject.decide({ key: object.key }, { digest }),
				);
			}

			cursor = page.truncated ? page.cursor : undefined;
		} while (cursor);

		// Each attachment's references, read in turn as today's two lookups read them.
		const named: References["agreements"][number][] = [];
		const pinned: References["offers"][number][] = [];

		for (const attachment of attachments) {
			named.push(
				...(yield* readSharedReferences(
					retiring.map((agreement) => agreement.id),
					attachment.key,
				)),
			);
			pinned.push(...(yield* readOfferReferences(attachment.key)));
		}

		const references: References = { agreements: named, offers: pinned };

		const objects = yield* objectsToDelete.decide(
			{ id: row.id },
			{ retiring, listed, references },
		);

		// The whole row as read, every column, hashed as today's preview hashed it.
		const rowHash = yield* hashing(() => hashOfferToken(canonicalJson(row)));
		const projectEvidence = yield* readProjectEvidence(row.offer_id);

		return {
			row,
			rowHash,
			projectEvidence,
			objects,
		} satisfies AgreementScan;
	});

/** The preview's request: the bucket, the storage binding, the time, and (for the apply) the reviewed cursor. */
export type PreviewRequest = {
	readonly binding: string;
	readonly now: Date;
	/** The apply's scan: from the reviewed cursor, with no marker read or moved. */
	readonly scan?: { readonly cursor: string | null };
};

/** The retention manifest: what may be deleted now. */
export const previewRetention = (request: PreviewRequest) =>
	Effect.gen(function* () {
		const bucket = yield* AudioBucket;
		const { now, scan } = request;

		const facts = yield* readRetentionFacts();
		const chosen = yield* retentionEligible.decide({ now }, facts);
		const rows = yield* readRetainedAgreements(chosen);

		const kept = yield* retentionRetiring.decide(
			{ now, chosen },
			{ ...facts, rows },
		);

		// SAFETY: `retentionRetiring` keeps only rows `readRetainedAgreements` read, which are full rows.
		const full = kept as readonly RetainedAgreement[];

		// Each retiring agreement's attachments, parsed first (today's shared-attachment owners), then again for its scan.
		const retiring: RetiringAgreement[] = [];

		for (const row of full)
			retiring.push({
				id: row.id,
				attachments: yield* attachmentsOf(row.attachment_manifest_json),
			});

		const agreements: AgreementScan[] = [];

		for (const row of full)
			agreements.push(
				yield* scanAgreement(
					bucket,
					row,
					retiring,
					yield* attachmentsOf(row.attachment_manifest_json),
				),
			);

		const unattached = yield* readUnattachedFacts().pipe(
			Effect.flatMap((read) => unattachedToDelete.decide({ now }, read)),
		);

		let from = scan
			? scan.cursor
			: yield* readMarker(bucket).pipe(
					Effect.flatMap((marker) => scanCursor.decide(null, { marker })),
				);

		const listing = yield* listAttachments(bucket, from).pipe(
			Effect.catchTags({
				// A damaged or expired saved cursor: today's preview lists again from the first page, once.
				BucketListFailed: (failed) => {
					if (from === null || scan) return Effect.fail(failed);
					from = null;

					return listAttachments(bucket, null, true);
				},
			}),
		);

		const orphans: OrphanAttachment[] = [];

		for (const object of listing.objects) {
			const step = yield* orphanCandidate.decide(
				{ now },
				{ object, found: orphans.length },
			);

			if (step === "stop") break;

			if (step === "skip") continue;

			const fetch = yield* readOrphanReferences(object.key).pipe(
				Effect.flatMap((read) =>
					orphanUnreferenced.decide({ key: object.key }, read),
				),
			);

			if (Option.isNone(fetch)) continue;

			const digest = yield* digestOf(
				yield* bucketCall(() => bucket.get(object.key)),
			);

			const orphan = yield* orphanFound.decide({ object }, { digest });

			if (Option.isSome(orphan)) orphans.push(orphan.value);
		}

		const nextCursor = listing.truncated ? listing.cursor : null;

		const marker = yield* markerAfterPreview.decide(
			{ reviewed: scan !== undefined, nextCursor },
			{ found: orphans.length },
		);

		if (Option.isSome(marker)) {
			const { key, body } = marker.value;

			yield* bucketCall(() => bucket.put(key, body));
		}

		return yield* retentionManifest.decide(
			{ now, binding: request.binding, scanCursor: from, nextCursor },
			{ agreements, unattached, orphans },
		);
	});

/** The apply of a manifest the owner reviewed (any JSON value the request sent). */
export const applyRetention = (request: {
	readonly binding: string;
	readonly now: Date;
	readonly manifest: CanonicalJson;
	/** A new id: each retired agreement's receipt, then its event. */
	readonly newId: () => string;
}) =>
	Effect.gen(function* () {
		const bucket = yield* AudioBucket;
		const { now, manifest } = request;

		const usable = yield* manifestUsable.decide(
			{ now, binding: request.binding },
			{ manifest },
		);

		const fresh: RetentionManifest = yield* previewRetention({
			binding: request.binding,
			now,
			scan: { cursor: usable.cursor },
		});

		const apply = yield* manifestFresh.decide(null, {
			sent: usable.sent,
			fresh,
		});

		const manifestHash = yield* hashing(() =>
			hashOfferToken(canonicalJson(manifest)),
		);

		const at = now.toISOString();

		for (const item of apply.agreements) {
			yield* closeRetiringArchive(item, at);

			// Fail closed: an interrupted delete leaves the retained record and receipt for the owner to recover.
			for (const object of item.objects) {
				const digest = yield* digestOf(
					yield* bucketCall(() => bucket.get(object.key)),
				);

				const { key } = yield* objectUnchanged.decide({ object }, { digest });

				yield* Effect.tryPromise({
					try: () => bucket.delete(key),
					catch: (failure) => new BucketDeleteFailed({ failure }),
				});
			}

			const receiptId = request.newId();

			yield* retireAgreementRows(item, {
				at,
				manifestHash,
				receiptId,
				eventId: request.newId(),
			});
			yield* deleteUnusedClients();
		}

		for (const entry of apply.unattached) {
			const row = yield* readUnattachedRow(entry.id).pipe(
				Effect.flatMap((stored) =>
					unattachedRowKept.decide({ entry }, { row: stored }),
				),
			);

			const digest = yield* digestOf(
				yield* bucketCall(() => bucket.get(entry.key)),
			);

			const deleting = yield* unattachedUnchanged.decide(
				{ entry, now },
				{ digest },
			);

			yield* deleteUnattachedRow(entry, deleting.cutoff);

			if (deleting.deleteObject)
				yield* Effect.tryPromise({
					try: () => bucket.delete(entry.key),
					catch: (failure) => new BucketDeleteFailed({ failure }),
				}).pipe(
					// Keep a retryable metadata row when storage refuses the delete, then fail as today.
					Effect.catchTags({
						BucketDeleteFailed: (refused) =>
							restoreUnattachedRow(row).pipe(
								Effect.andThen(Effect.fail(refused)),
							),
					}),
				);
		}

		for (const orphan of apply.orphans) {
			const { key } = yield* orphanStillOld.decide({ now }, { orphan });

			const digest = yield* digestOf(yield* bucketCall(() => bucket.get(key)));

			yield* orphanUnchanged.decide({ orphan }, { digest });
			yield* reserveOrphan(key);
			yield* Effect.tryPromise({
				try: () => bucket.delete(key),
				catch: (failure) => new BucketDeleteFailed({ failure }),
			});
		}

		const marker = yield* markerAfterApply.decide(
			{ reviewedCursor: usable.cursor, nextCursor: apply.nextCursor },
			{ marker: yield* readMarker(bucket) },
		);

		if (Option.isSome(marker)) {
			const { key, body, onlyIf } = marker.value;

			yield* bucketCall(() => bucket.put(key, body, { onlyIf }));
		}
	});
