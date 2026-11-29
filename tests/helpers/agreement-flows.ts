// The signing area's packet and email flows (src/server/flows/agreement-packet.ts and agreement-messages.ts), run the
// way the owner route runs them, against a test env: the database, the bucket when the env has one, the mail when the
// env has a Resend key and a sender, and the packet service with the renderer a test hands in (pdf-lib's when none).
// They stand where today's `prepareAgreementArtifact`, `deliverAgreementCopies` and `deliverAgreementNotifications`
// (src/lib/agreement-artifacts.ts) and `countersignAgreements` (src/lib/software-agreements.ts) stood in the older tests,
// with the same arguments.
import type { APIContext } from "astro";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type {
	CanonicalJson,
	SigningCertificate,
} from "~/lib/agreement-artifacts";
import { siteOrigin } from "~/lib/site-origin.mjs";
import type { PacketAgreement } from "~/lib/software-agreements";
import type { SoftwareOffer } from "~/lib/software-offers";
import type { AgreementKind } from "~/lib/agreement-templates";
import { PreflightReadFailed } from "~/lib/agreement-pdf";
import {
	liveAgreementMail,
	liveAgreementPacket,
	livePacketPreflight,
	type PreflightInputs,
} from "~/server/agreement-services";
import { countersignAndStore } from "~/server/flows/agreement-countersign";
import {
	applyRetention,
	previewRetention,
} from "~/server/flows/agreement-retention";
import {
	cleanupAccess,
	publishTemplateVersion,
} from "~/server/flows/agreement-templates";
import {
	deliverCopies,
	deliverNotices,
} from "~/server/flows/agreement-messages";
import {
	preflightPacket,
	preparePacket,
	recoverStaleAttempt,
} from "~/server/flows/agreement-packet";
import type {
	NamedDocument,
	RequestOfferRow,
} from "~/server/rules/agreement-countersign";
import type { RetentionManifest } from "~/server/rules/agreement-retention";
import { LabelUsed } from "~/server/rules/agreement-templates";
import { AudioBucket, MusicDb } from "~/server/services";
import { GET as ownerCopyRoute } from "~/pages/api/owner/agreements/[id]/file";
import { partial } from "./doubles";
import type { TestRuntime } from "./runtime";

/** A renderer as the packet service calls it. */
export type PacketRender = (
	env: Env,
	documents: readonly PacketAgreement[],
	certificates: SigningCertificate[],
) => Promise<Uint8Array>;

/** The services the owner route gives the flows, from a test env. */
export function agreementServices(env: Env, render?: PacketRender) {
	// SAFETY: every test env these helpers are handed binds MUSIC_DB.
	const db = env.MUSIC_DB as D1Database;

	const packet = liveAgreementPacket(
		env,
		render ? async () => ({ renderAgreementPacket: render }) : undefined,
	);

	const base = Context.merge(Context.make(MusicDb, db), packet);

	const withBucket = env.AUDIO
		? Context.merge(base, Context.make(AudioBucket, env.AUDIO))
		: base;

	return env.RESEND_API_KEY && env.CONTACT_FROM_EMAIL
		? Context.merge(withBucket, liveAgreementMail(env.RESEND_API_KEY))
		: withBucket;
}

const clock = { now: () => new Date(), newId: () => crypto.randomUUID() };

/** Prepares the agreement's packet (`preparePacket`); rejects with what escapes it (no bucket, a failed claim). */
export const preparePacketOf = (env: Env, id: string, render?: PacketRender) =>
	Effect.runPromise(
		preparePacket({ agreementId: id, ...clock }).pipe(
			Effect.provideContext(agreementServices(env, render)),
		),
	);

/** Sends the agreement's pending copies (`deliverCopies`). */
export const deliverCopiesOf = (env: Env, id: string) =>
	Effect.runPromise(
		deliverCopies({
			agreementId: id,
			from: env.CONTACT_FROM_EMAIL ?? "",
			origin: siteOrigin(env.SITE_ORIGIN),
			...clock,
		}).pipe(Effect.provideContext(agreementServices(env))),
	);

/** Sends the agreement's pending, current signing notices (`deliverNotices`). */
export const deliverNoticesOf = (env: Env, id: string) =>
	Effect.runPromise(
		deliverNotices({
			agreementId: id,
			from: env.CONTACT_FROM_EMAIL ?? "",
			origin: siteOrigin(env.SITE_ORIGIN),
			...clock,
		}).pipe(Effect.provideContext(agreementServices(env))),
	);

/** The owner's recovery of a stale attempt (`recoverStaleAttempt`): whether it was recovered, as today's function answered. */
export const recoverAttemptOf = (
	db: D1Database,
	id: string,
	expectedAttempt: string,
	confirmedStale: boolean,
) =>
	Effect.runPromise(
		recoverStaleAttempt({
			agreementId: id,
			expectedAttempt,
			confirmedStale,
			now: () => new Date(),
		}).pipe(
			Effect.as(true),
			Effect.catchTags({
				StaleAttemptUnconfirmed: () => Effect.succeed(false),
			}),
			Effect.provideService(MusicDb, db),
		),
	);

/**
 * The owner's countersignature proper (`countersignAndStore`), on an offer the test says is sent with signing on, as
 * today's `countersignAgreements` took it from the route: answers the SOW's id, or rejects with an Error naming the
 * refusal (a defect rejects as itself). Nothing is prepared or sent.
 */
export const countersignOf = (
	db: D1Database,
	offer: Pick<
		SoftwareOffer,
		| "id"
		| "request_id"
		| "contractor_snapshot_json"
		| "recipient_email_snapshot"
		| "reused_msa_id"
	>,
	documents: readonly NamedDocument[],
	typedName: string,
	actor: string,
	request: Request,
) => {
	const sent: RequestOfferRow = {
		id: offer.id,
		request_id: offer.request_id,
		contractor_snapshot_json: offer.contractor_snapshot_json ?? null,
		recipient_email_snapshot: offer.recipient_email_snapshot ?? null,
		reused_msa_id: offer.reused_msa_id ?? null,
		status: "sent",
	};

	return Effect.runPromise(
		countersignAndStore(
			{ documents, typedName, actor, request, ...clock },
			{ offers: [sent], signingEnabled: 1 },
			sent,
		).pipe(
			Effect.mapError((refusal) => new Error(refusal._tag)),
			Effect.provideService(MusicDb, db),
		),
	);
};

/**
 * Publishes a template version (`publishTemplateVersion`, the flow POST /api/owner/agreements runs), confirmed, as today's
 * `publishTemplate` took it: answers the id, hash, version and label, or rejects with an Error whose message is the
 * refusal's sentence (the label race the route answers with `LabelUsed`'s), or its name when it has none.
 */
export const publishTemplateOf = (
	db: D1Database,
	kind: AgreementKind,
	text: string,
	expectedVersion: number,
	actor: string,
	label: { versionLabel: string; sourceRevision?: string | null },
) =>
	Effect.runPromise(
		publishTemplateVersion({
			kind,
			text,
			confirmed: true,
			versionLabel: label.versionLabel,
			sourceRevision: label.sourceRevision ?? undefined,
			expectedVersion,
			actor,
			...clock,
		}).pipe(
			Effect.catchTags({
				SaveKeptChanging: () =>
					Effect.fail(
						new LabelUsed({ versionLabel: label.versionLabel, kind }),
					),
			}),
			Effect.mapError(
				(refusal) => new Error("say" in refusal ? refusal.say : refusal._tag),
			),
			Effect.provideService(MusicDb, db),
		),
	);

/** The signing sessions and links 30 days past their end, deleted (`cleanupAccess`), as today's `cleanupAgreementAccess`. */
export const cleanupAccessOf = (db: D1Database) =>
	Effect.runPromise(
		cleanupAccess({ now: () => new Date() }).pipe(
			Effect.provideService(MusicDb, db),
		),
	);

/** A retention refusal or failure as today's code threw it: the store's or bucket's own rejection, else the sentence. */
const thrownAs = (
	failed: { readonly _tag: string } & (
		| { readonly say: string }
		| { readonly failure: unknown }
		| object
	),
) =>
	"failure" in failed
		? failed.failure
		: new Error("say" in failed ? failed.say : failed._tag);

/**
 * The retention preview (`previewRetention`, the flow POST /api/owner/agreements runs), with today's
 * `previewAgreementRetention` arguments: answers the manifest, or rejects as today's function did (a refusal's sentence,
 * or the store's or bucket's own rejection).
 */
export const previewRetentionOf = (
	db: D1Database,
	bucket: R2Bucket,
	binding: string,
	now = new Date(),
	scan?: { readonly cursor: string | null },
) =>
	Effect.runPromise(
		(scan
			? previewRetention({ binding, now, scan })
			: previewRetention({ binding, now })
		).pipe(
			Effect.mapError(thrownAs),
			Effect.provideContext(
				Context.make(MusicDb, db).pipe(Context.add(AudioBucket, bucket)),
			),
		),
	);

/** The retention apply (`applyRetention`), with today's `applyAgreementRetention` arguments, rejecting as it did. */
export const applyRetentionOf = (
	db: D1Database,
	bucket: R2Bucket,
	binding: string,
	manifest: CanonicalJson | RetentionManifest,
	now = new Date(),
) =>
	Effect.runPromise(
		applyRetention({
			binding,
			now,
			manifest,
			newId: () => crypto.randomUUID(),
		}).pipe(
			Effect.mapError(thrownAs),
			Effect.provideContext(
				Context.make(MusicDb, db).pipe(Context.add(AudioBucket, bucket)),
			),
		),
	);

/** The owner's download of a signed copy, through its route (GET /api/owner/agreements/[id]/file), signed in as the owner. */
export const ownerCopyOf = (env: TestRuntime["env"], id: string) =>
	ownerCopyRoute(
		partial<APIContext>({
			params: { id },
			request: new Request(
				`https://example.test/api/owner/agreements/${id}/file`,
			),
			locals: {
				owner: { email: "owner@example.test" },
				runtime: partial<TestRuntime>({ env }),
			},
		}),
	);

/**
 * The send's preflight (`preflightPacket`), with today's `preflightAgreementPacket` arguments, rejecting as it did: a read
 * that rejected as `PreflightReadFailed` with its failure, anything the templates or the renderer threw as itself, and a
 * refused packet with its sentence.
 */
export const preflightOf = (
	env: Env,
	inputs: PreflightInputs,
	reusedMsaId: string | null,
) =>
	Effect.runPromise(
		preflightPacket({ ...inputs, reusedMsaId }).pipe(
			Effect.catchTags({
				PreflightReadRejected: (rejected) =>
					Effect.fail(new PreflightReadFailed(rejected.failure)),
				AgreementStoreFailed: (rejected) =>
					Effect.fail(new PreflightReadFailed(rejected.failure)),
				PacketNotRendered: (refused) => Effect.fail(refused.failure),
				PreflightRefused: (refused) => Effect.fail(new Error(refused.say)),
				PreflightNotLoaded: () => Effect.fail(new Error("PreflightNotLoaded")),
			}),
			// SAFETY: every test env these helpers are handed binds MUSIC_DB.
			Effect.provideService(MusicDb, env.MUSIC_DB as D1Database),
			Effect.provideContext(livePacketPreflight(env)),
		),
	);
