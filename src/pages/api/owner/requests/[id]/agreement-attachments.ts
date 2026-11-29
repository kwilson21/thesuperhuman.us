import type { APIRoute } from "astro";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
	agreementJson,
	attachmentUploadFailed,
	attachmentUploadUnavailable,
	ownerAttachmentFailed,
	ownerAttachmentUnavailable,
} from "~/lib/agreement-access";
import { agreementHeaders } from "~/lib/agreement-host";
import { livePdfCheck } from "~/server/agreement-services";
import { loggedAnswer } from "~/server/answers";
import { uploadAttachment } from "~/server/flows/agreement-upload";
import { ownerAttachmentFile } from "~/server/flows/owner-agreement-files";
import { runRoute } from "~/server/run";
import { bindingsOrUnavailable } from "~/server/services";

// PUT and GET /api/owner/requests/[id]/agreement-attachments: the owner's upload of an agreement attachment, and its
// download, on their flows (src/server/flows/agreement-upload.ts and owner-agreement-files.ts). The front checks keep
// today's order (the owner, the database and the bucket, for the upload the Origin); every refusal is mapped to today's
// answer, and a store, bucket or hash failure is the route's fixed 500, logged once
// (docs/plans/2026-11-signing-conversion.md, section 5).

export const prerender = false;

/** The upload's failure on the site's side: the fixed 500, logged once. */
const uploadFailed = loggedAnswer(
	attachmentUploadFailed.route,
	attachmentUploadFailed.answer,
);

/** A refusal with no sentence. */
const bare = (status: number) => () =>
	Effect.succeed(agreementJson({ ok: false }, status));

/** A refusal with its own sentence. */
const said = (status: number) => (refusal: { readonly say: string }) =>
	Effect.succeed(agreementJson({ ok: false, error: refusal.say }, status));

export const PUT: APIRoute = async ({ locals, request, params, url }) => {
	const env = locals.runtime.env;

	if (!locals.owner) return agreementJson({ ok: false }, 403);

	const bindings = bindingsOrUnavailable(env, ["MUSIC_DB", "AUDIO"]);

	if (!bindings.ok) return attachmentUploadUnavailable();

	if (request.headers.get("origin") !== url.origin)
		return agreementJson({ ok: false }, 403);

	return runRoute(
		Context.merge(bindings.services, livePdfCheck()),
		uploadAttachment({
			// A missing or empty id matches no request, as an unknown one does (B3).
			requestId: params.id ?? "",
			query: Object.fromEntries(url.searchParams),
			contentType: request.headers.get("content-type"),
			body: request.body,
			owner: locals.owner.email,
			now: () => new Date(),
			newId: () => crypto.randomUUID(),
		}).pipe(
			Effect.map((attachment) => agreementJson({ ok: true, attachment })),
			Effect.catchTags({
				SigningOff: bare(404),
				UploadRefused: (refusal) =>
					said(refusal.problem === "size" ? 413 : 400)(refusal),
				PdfUnreadable: said(400),
				// pdf-lib that cannot be loaded is an unavailable dependency, today's 503 with the same sentence.
				PdfLibUnavailable: () =>
					Effect.succeed(
						agreementJson(
							{
								ok: false,
								error:
									"The PDF could not be validated. Use a supported PDF or sign outside the website.",
							},
							503,
						),
					),
				RequestNotFound: bare(404),
				RequestClosed: said(409),
				AttachmentPutFailed: (failure) => uploadFailed(failure.failure),
				AgreementStoreFailed: (failure) => uploadFailed(failure.failure),
				HashFailed: (failure) => uploadFailed(failure.failure),
			}),
		),
		// A defect (a bug) is the same fixed 500, logged once.
		attachmentUploadFailed,
	);
};

/** The download's failure on the site's side: the fixed 500, logged once. */
const downloadFailed = loggedAnswer(
	ownerAttachmentFailed.route,
	ownerAttachmentFailed.answer,
);

export const GET: APIRoute = async ({ locals, params, url }) => {
	const env = locals.runtime.env;

	if (!locals.owner) return new Response("Forbidden", { status: 403 });

	// A missing binding is a known unavailable dependency, answered before any read (B3).
	const bindings = bindingsOrUnavailable(env, ["MUSIC_DB", "AUDIO"]);

	if (!bindings.ok) return ownerAttachmentUnavailable();

	return runRoute(
		bindings.services,
		ownerAttachmentFile({
			attachmentId: url.searchParams.get("attachment"),
			requestId: params.id ?? null,
		}).pipe(
			Effect.map(
				(object) =>
					new Response(object.body, {
						headers: {
							...agreementHeaders,
							"content-type": "application/pdf",
							"content-disposition":
								'attachment; filename="agreement-attachment.pdf"',
							"x-content-type-options": "nosniff",
						},
					}),
			),
			Effect.catchTags({
				AttachmentNotFound: () =>
					Effect.succeed(new Response("Not found", { status: 404 })),
				// The owner knows the row exists, so an object that is gone is an unexpected store state, not a 404 (B8, J1).
				OwnerFileMissing: () =>
					downloadFailed(new Error("The attachment's object is missing.")),
				OwnerFileReadFailed: (failure) => downloadFailed(failure.failure),
				AgreementStoreFailed: (failure) => downloadFailed(failure.failure),
			}),
		),
		ownerAttachmentFailed,
	);
};
