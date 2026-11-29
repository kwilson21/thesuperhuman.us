// The signing area's packet and email flows (src/server/flows/agreement-packet.ts and agreement-messages.ts), run the
// way the owner route runs them, against a test env: the database, the bucket when the env has one, the mail when the
// env has a Resend key and a sender, and the packet service with the renderer a test hands in (pdf-lib's when none).
// They stand where today's `prepareAgreementArtifact`, `deliverAgreementCopies` and `deliverAgreementNotifications`
// (src/lib/agreement-artifacts.ts) and `countersignAgreements` (src/lib/software-agreements.ts) stood in the older tests,
// with the same arguments.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { SigningCertificate } from "~/lib/agreement-artifacts";
import { siteOrigin } from "~/lib/site-origin.mjs";
import type { PacketAgreement } from "~/lib/software-agreements";
import type { SoftwareOffer } from "~/lib/software-offers";
import {
	liveAgreementMail,
	liveAgreementPacket,
} from "~/server/agreement-services";
import { countersignAndStore } from "~/server/flows/agreement-countersign";
import {
	deliverCopies,
	deliverNotices,
} from "~/server/flows/agreement-messages";
import {
	preparePacket,
	recoverStaleAttempt,
} from "~/server/flows/agreement-packet";
import type {
	NamedDocument,
	RequestOfferRow,
} from "~/server/rules/agreement-countersign";
import { AudioBucket, MusicDb } from "~/server/services";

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
