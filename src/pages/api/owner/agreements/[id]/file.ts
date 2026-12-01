import type { APIRoute } from "astro";
import * as Effect from "effect/Effect";
import {
	agreementText,
	ownerCopyFailed,
	ownerCopyUnavailable,
} from "~/lib/agreement-access";
import { agreementHeaders } from "~/lib/agreement-host";
import { loggedAnswer } from "~/server/answers";
import { ownerSignedCopy } from "~/server/flows/owner-agreement-files";
import { runRoute } from "~/server/run";
import { bindingsOrUnavailable } from "~/server/services";

// GET /api/owner/agreements/[id]/file: the owner's download of an executed agreement's signed copy, on its flow
// (src/server/flows/owner-agreement-files.ts). A failed read, and a ready copy whose object is gone, are logged once and
// answer 500 "Signed copy unavailable. Contact Kazon." (B2, B8; the owner already knows the row exists, so a missing
// object is an unexpected store state, not the visitors' 404: judgment call J1).

export const prerender = false;

/** A failure on the site's side: the fixed 500, logged once. */
const failed = loggedAnswer(ownerCopyFailed.route, ownerCopyFailed.answer);

export const GET: APIRoute = async ({ locals, params }) => {
	if (!locals.owner)
		return new Response("Owner access required.", { status: 403 });

	const bindings = bindingsOrUnavailable(locals.runtime.env, [
		"MUSIC_DB",
		"AUDIO",
	]);

	if (!bindings.ok) return ownerCopyUnavailable();

	return runRoute(
		bindings.services,
		ownerSignedCopy(params.id ?? "").pipe(
			Effect.map(
				(bytes) =>
					new Response(bytes, {
						headers: {
							...agreementHeaders,
							"content-type": "application/pdf",
							"content-disposition":
								'attachment; filename="signed-agreement.pdf"',
							"x-content-type-options": "nosniff",
						},
					}),
			),
			Effect.catchTags({
				AgreementNotFound: () =>
					Effect.succeed(agreementText("Not found", 404)),
				CopyNotReady: (refusal) =>
					Effect.succeed(agreementText(refusal.say, 409)),
				CopyIntegrity: (refusal) =>
					Effect.succeed(agreementText(refusal.say, 503)),
				OwnerFileMissing: () =>
					failed(new Error("The ready copy's object is missing.")),
				OwnerFileReadFailed: (failure) => failed(failure.failure),
				AgreementStoreFailed: (failure) => failed(failure.failure),
				HashFailed: (failure) => failed(failure.failure),
			}),
		),
		ownerCopyFailed,
	);
};
