import type { APIRoute } from "astro";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import {
	previewAgreementRetention,
	applyAgreementRetention,
	type RetentionManifest,
} from "~/lib/agreement-retention";
import {
	nativeAgreementRoute,
	agreementRequest,
	nativeAgreementResponse,
} from "~/lib/agreement-request";
import {
	agreementJson,
	ownerAgreementsFailed,
	ownerAgreementsUnavailable,
} from "~/lib/agreement-access";
import { classifyFailure, logUnexpected } from "~/server/failure";
import {
	type OwnerAgreementsCommand,
	readOwnerAgreementsCommand,
} from "~/server/agreement-input";
import { loggedAnswer } from "~/server/answers";
import {
	cleanupAccess,
	previewTemplateText,
	publishTemplateVersion,
	readTemplateVersionOf,
	saveContractorConfig,
	saveSigningSetting,
} from "~/server/flows/agreement-templates";
import { LabelUsed, NOT_SAVED } from "~/server/rules/agreement-templates";
import { runRoute } from "~/server/run";
import { bindingsOrUnavailable } from "~/server/services";

// POST /api/owner/agreements: the owner's agreement settings. The front checks keep today's order: the owner, the
// database, the body (120,000 bytes), the command (Effect Schema, `readOwnerAgreementsCommand`); then the action's flow
// (src/server/flows/agreement-templates.ts), whose every refusal is mapped to today's answer and whose store or hash
// failure is the route's fixed 500, logged once as "Owner agreements" (docs/plans/2026-11-signing-conversion.md,
// section 5). The retention preview and apply keep today's code.

export const prerender = false;

/**
 * The command as the reader gives it. Where Zod threw (a version `Number()` cannot convert, which no JSON or form body
 * holds), the reader throws Effect's error with that error as its cause; the cause is thrown on, as Zod's was, so the line
 * Astro logs is today's (#410 item 2).
 */
function commandOf<Body>(body: Body) {
	try {
		return readOwnerAgreementsCommand(body);
	} catch (error) {
		throw error instanceof Error && Cause.isCause(error.cause)
			? Cause.squash(error.cause)
			: error;
	}
}

/** A failure on the site's side: the fixed 500, logged once. */
const failed = loggedAnswer(
	ownerAgreementsFailed.route,
	ownerAgreementsFailed.answer,
);

/** A refusal with its own sentence. */
const said = (status: number) => (refusal: { readonly say: string }) =>
	Effect.succeed(agreementJson({ ok: false, error: refusal.say }, status));

/** A guard that raised, or a version the page did not expect: today's 409. */
const notSaved = () =>
	Effect.succeed(agreementJson({ ok: false, error: NOT_SAVED }, 409));

/** A change the owner made: 200, or a form's 303 back to the agreements page. */
const done = (request: Request) =>
	nativeAgreementResponse(
		request,
		agreementJson({ ok: true }),
		"/owner/agreements",
	);

/** The settings' actions on their flows. */
const settings = (
	command: Exclude<
		OwnerAgreementsCommand,
		{ action: "retention-preview" | "retention-apply" }
	>,
	request: Request,
	actor: string,
	at: string,
) => {
	switch (command.action) {
		case "access-cleanup":
			return cleanupAccess({ now: () => new Date() }).pipe(
				Effect.map(() => done(request)),
			);
		case "setting":
			return saveSigningSetting({ enabled: command.enabled, at, actor }).pipe(
				Effect.map(() => done(request)),
			);
		case "config":
			return saveContractorConfig({
				values: command.values,
				expectedVersion: command.expectedCurrentVersion,
				at,
				actor,
			}).pipe(Effect.map(() => done(request)));
		case "template-version":
			return readTemplateVersionOf(command).pipe(
				Effect.map((answer) => agreementJson({ ok: true, ...answer })),
			);
		case "preview":
			return previewTemplateText(command).pipe(
				Effect.map((answer) => agreementJson({ ok: true, ...answer })),
			);
		case "publish":
			return publishTemplateVersion({
				...command,
				confirmed: command.confirmed,
				expectedVersion: command.expectedCurrentVersion,
				actor,
				now: () => new Date(),
				newId: () => crypto.randomUUID(),
			}).pipe(
				Effect.map((answer) =>
					nativeAgreementResponse(
						request,
						agreementJson({ ok: true, ...answer }),
						"/owner/agreements",
					),
				),
				// The label's index refused every try (a label read as free, then taken, three times): today's sentence.
				Effect.catchTags({
					SaveKeptChanging: () =>
						said(409)(
							new LabelUsed({
								versionLabel: command.versionLabel,
								kind: command.kind,
							}),
						),
				}),
			);
	}
};

const post: APIRoute = async ({ request, locals }) => {
	const env = locals.runtime.env;
	const db = env.MUSIC_DB;

	if (!locals.owner) return agreementJson({ ok: false }, 403);

	const bindings = bindingsOrUnavailable(env, ["MUSIC_DB"]);

	if (!bindings.ok || !db) return ownerAgreementsUnavailable();
	const body = await agreementRequest(request, 120000);

	if (body instanceof Response) return body;
	const parsed = commandOf(body);

	if (!parsed.ok)
		return agreementJson(
			{ ok: false, error: "Check required fields and limits." },
			400,
		);

	const c = parsed.value,
		at = new Date().toISOString(),
		actor = locals.owner.email;

	if (c.action !== "retention-preview" && c.action !== "retention-apply")
		return runRoute(
			bindings.services,
			Effect.gen(function* () {
				return yield* settings(c, request, actor, at);
			}).pipe(
				Effect.catchTags({
					TemplateRefused: said(409),
					NothingToPublish: said(409),
					LabelInvalid: said(409),
					LabelUsed: said(409),
					NotConfirmed: said(400),
					VersionNotFound: said(404),
					VersionChanged: notSaved,
					GuardRefused: notSaved,
					AgreementStoreFailed: (failure) => failed(failure.failure),
					HashFailed: (failure) => failed(failure.failure),
				}),
			),
			// A defect (a bug) is the same fixed 500, logged once.
			ownerAgreementsFailed,
		);

	try {
		if (!env.AUDIO || !env.AGREEMENT_RETENTION_BINDING_ID)
			return agreementJson(
				{ ok: false, error: "Retention storage identity is not configured." },
				503,
			);

		if (c.action === "retention-preview")
			return agreementJson({
				ok: true,
				manifest: await previewAgreementRetention(
					db,
					env.AUDIO,
					env.AGREEMENT_RETENTION_BINDING_ID,
				),
			});
		// SAFETY: c.manifest is unparsed input, but applyAgreementRetention throws before any delete unless the manifest's version, binding, age and array sizes pass and it matches a fresh scan.
		await applyAgreementRetention(
			db,
			env.AUDIO,
			env.AGREEMENT_RETENTION_BINDING_ID,
			c.manifest as RetentionManifest,
		);

		return nativeAgreementResponse(
			request,
			agreementJson({ ok: true }),
			"/owner/agreements",
		);
	} catch (error) {
		const failure = classifyFailure(error);

		if (failure.kind === "unexpected") logUnexpected("Owner agreements", error);

		return agreementJson(
			{
				ok: false,
				error:
					failure.kind === "sentence"
						? failure.say
						: "The agreement could not be saved.",
			},
			failure.kind === "unexpected" ? 500 : 409,
		);
	}
};

export const POST = nativeAgreementRoute(
	post,
	(context) => "/owner/agreements",
);
