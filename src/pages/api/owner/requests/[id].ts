import type { APIRoute } from "astro";
import { z } from "astro/zod";
import { offerSendingMessage } from "~/lib/software-offers";
import { raisedByJsonGuard } from "~/server/guarded-save";
import {
	changeOwnerRequest,
	projectStartedMessage,
	projectIncompleteMessage,
	signedAgreementPendingMessage,
} from "~/lib/owner-requests";
import { logUnexpected } from "~/server/failure";
import { readJsonWithin } from "~/server/bounded-body";

export const prerender = false;

/** A failed owner request action; message is set only for the known conflict messages. */
type RequestFailure = { ok: false; message?: string };

const openDepositMessage =
	"Void the open deposit invoice in Stripe first, then send the new offer.";

const knownConflictMessages = new Set([
	"Request changed while it was being updated.",
	"Invalid request transition.",
	"Invalid request actor.",
	"Private note is too long.",
	offerSendingMessage,
	projectStartedMessage,
	projectIncompleteMessage,
	signedAgreementPendingMessage,
	openDepositMessage,
]);

const surfacedConflictMessages = new Set([
	offerSendingMessage,
	projectStartedMessage,
	projectIncompleteMessage,
	signedAgreementPendingMessage,
	openDepositMessage,
]);

const commandSchema = z.discriminatedUnion("action", [
	z.object({
		action: z.enum(["review", "resolve", "reopen", "withdraw"]),
		expectedUpdatedAt: z.string().optional(),
	}),
	z.object({
		action: z.literal("note"),
		note: z.string().trim().max(1000),
		expectedUpdatedAt: z.string().optional(),
	}),
]);

export const POST: APIRoute = async ({ params, request, locals }) => {
	if (!locals.owner) return Response.json({ ok: false }, { status: 403 });

	if (!locals.runtime.env.MUSIC_DB || !params.id)
		return Response.json({ ok: false }, { status: 503 });

	const read = await readJsonWithin(request, 8192);

	if (!read.ok) return Response.json({ ok: false }, { status: read.status });

	const parsed = commandSchema.safeParse(read.value);

	if (!parsed.success) return Response.json({ ok: false }, { status: 400 });

	try {
		const requestRecord = await changeOwnerRequest(
			locals.runtime.env.MUSIC_DB,
			{ id: params.id, actor: locals.owner.email, ...parsed.data },
		);

		return Response.json(
			{ ok: true, request: requestRecord },
			{ headers: { "cache-control": "private, no-store" } },
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : "";

		if (message === "Request not found.") {
			return Response.json(
				{ ok: false },
				{ status: 404, headers: { "cache-control": "private, no-store" } },
			);
		}

		if (
			knownConflictMessages.has(message) ||
			(error instanceof Error && raisedByJsonGuard(error))
		) {
			const failure: RequestFailure = { ok: false };

			if (surfacedConflictMessages.has(message)) failure.message = message;

			return Response.json(failure, {
				status: 409,
				headers: { "cache-control": "private, no-store" },
			});
		}

		logUnexpected("POST /api/owner/requests/[id]", error);

		return Response.json(
			{ ok: false },
			{ status: 500, headers: { "cache-control": "private, no-store" } },
		);
	}
};
