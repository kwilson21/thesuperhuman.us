import type { APIRoute } from "astro";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
	nativeAgreementRoute,
	agreementRequest,
	nativeAgreementResponse,
} from "~/lib/agreement-request";
import {
	agreementJson,
	ownerRequestAgreementFailed,
	ownerRequestAgreementUnavailable,
} from "~/lib/agreement-access";
import { readOwnerAgreementAction } from "~/lib/agreement-owner-input";
import { siteOrigin } from "~/lib/site-origin.mjs";
import {
	liveAgreementMail,
	liveAgreementPacket,
} from "~/server/agreement-services";
import { loggedAnswer } from "~/server/answers";
import { ownerAgreementAction } from "~/server/flows/owner-request-agreement";
import { CHANGED_OR_FAILED } from "~/server/rules/agreement-countersign";
import { runRoute } from "~/server/run";
import { bindingsOrUnavailable } from "~/server/services";

// POST /api/owner/requests/[id]/agreement: the owner's actions on a request's agreements (countersign, abandon, end, hold,
// record a copy delivered outside the website, and the two retries), on their flows
// (src/server/flows/owner-request-agreement.ts and the action flows it calls). The front checks keep today's order: the
// owner, the database, the body, the action; then the program, whose every refusal is mapped here to today's answer and
// whose store, bucket, hash or mail failure is the route's fixed 500, logged once (docs/plans/2026-11-signing-conversion.md,
// section 5).

export const prerender = false;

/** A failure on the site's side: the fixed 500, logged once. */
const failed = loggedAnswer(
	ownerRequestAgreementFailed.route,
	ownerRequestAgreementFailed.answer,
);

/** A refusal with no sentence. */
const bare = (status: number) => () =>
	Effect.succeed(agreementJson({ ok: false }, status));

/** A refusal with its own sentence. */
const said = (status: number) => (refusal: { readonly say: string }) =>
	Effect.succeed(agreementJson({ ok: false, error: refusal.say }, status));

/** A refusal with the route's generic sentence. */
const changed = () =>
	Effect.succeed(agreementJson({ ok: false, error: CHANGED_OR_FAILED }, 409));

const post: APIRoute = async ({ request, locals, params }) => {
	const env = locals.runtime.env;

	if (!locals.owner) return agreementJson({ ok: false }, 403);

	const bindings = bindingsOrUnavailable(env, ["MUSIC_DB"]);

	if (!bindings.ok) return ownerRequestAgreementUnavailable();
	const body = await agreementRequest(request);

	if (body instanceof Response) return body;
	const parsed = readOwnerAgreementAction(body);

	if (!parsed.ok)
		return agreementJson(
			{ ok: false, error: "Complete the required confirmations." },
			400,
		);

	// The emails go out only when the mail is configured (a Resend key and a sender), as they always have.
	const withMail =
		env.RESEND_API_KEY && env.CONTACT_FROM_EMAIL
			? Context.merge(bindings.services, liveAgreementMail(env.RESEND_API_KEY))
			: bindings.services;

	const response = await runRoute(
		Context.merge(withMail, liveAgreementPacket(env)),
		ownerAgreementAction({
			// A missing or empty id matches no request, as an unknown one does (B3).
			requestId: params.id || null,
			action: parsed.value,
			actor: locals.owner.email,
			request,
			from: env.CONTACT_FROM_EMAIL ?? "",
			origin: siteOrigin(env.SITE_ORIGIN),
			now: () => new Date(),
			newId: () => crypto.randomUUID(),
		}).pipe(
			Effect.map((done) =>
				done === "countersigned"
					? // The copies are best effort: the documents are executed whatever they did, and the owner retries them.
						agreementJson({
							ok: true,
							message:
								"Signed by both parties. Copy preparation needs attention.",
						})
					: agreementJson({ ok: true }),
			),
			Effect.catchTags({
				// Countersign.
				OfferChanged: said(409),
				PendingChanged: changed,
				StoredDataRefused: changed,
				NameNotPrintable: changed,
				EvidenceTooLong: changed,
				RecipientMissing: changed,
				// Abandon.
				NoSentOffer: bare(409),
				PendingActionDiffers: said(409),
				DepositCounts: said(409),
				// End, hold, record a copy and the retries.
				AgreementNotFound: bare(404),
				NotEndable: bare(409),
				EndDateOutside: said(409),
				MsaInUse: said(409),
				DateDoesNotExist: changed,
				ArchiveClosed: changed,
				StaleAttemptUnconfirmed: said(409),
				StorageUnavailable: () =>
					Effect.succeed(ownerRequestAgreementUnavailable()),
				// Today the renderer's import is not a store call, so its failure gets the generic 409.
				RendererNotLoaded: changed,
				// A guard that raised, a row written first, or a row deleted since the read.
				GuardRefused: changed,
				AgreementStoreFailed: (failure) => failed(failure.failure),
				CopyPacketReadFailed: (failure) => failed(failure.failure),
				HashFailed: (failure) => failed(failure.failure),
				AgreementMailFailed: (failure) => failed(failure.failure),
			}),
		),
		// A defect (a bug) is the same fixed 500, logged once.
		ownerRequestAgreementFailed,
	);

	return nativeAgreementResponse(
		request,
		response,
		`/owner/requests/${params.id}`,
	);
};

export const POST = nativeAgreementRoute(
	post,
	(context) => `/owner/requests/${context.params.id}`,
);
