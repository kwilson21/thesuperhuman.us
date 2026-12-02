import type { APIRoute } from "astro";
import {
	clientSoftwareProjectForSession,
	studioSessionFromRequest,
} from "~/lib/audio-client-access";
import { clientPortalEnabled } from "~/lib/client-portal";
import {
	softwareDecisionInput,
	postSoftwareReviewDecision,
} from "~/lib/software-project-messages";
import { musicRequest } from "~/lib/music-request";
import { classifyFailure, logUnexpected } from "~/server/failure";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, locals }) => {
	const json = <T>(body: T, status = 200) =>
		Response.json(body, {
			status,
			headers: { "cache-control": "private, no-store" },
		});

	const env = locals.runtime.env;

	if (!clientPortalEnabled(env)) return json({ ok: false }, 404);

	if (!env.MUSIC_DB) return json({ ok: false }, 503);
	const token = studioSessionFromRequest(request);

	if (!token) return json({ ok: false }, 401);

	if (
		!params.id ||
		!params.updateId ||
		!(await clientSoftwareProjectForSession(env.MUSIC_DB, token, params.id))
	)
		return json({ ok: false }, 404);
	const body = await musicRequest(request, 16000);

	if (body instanceof Response) return body;
	const parsed = softwareDecisionInput.safeParse(body);

	if (!parsed.success)
		return json(
			{
				ok: false,
				error:
					"Check the decision, named checks and notes (up to 2,000 characters).",
			},
			400,
		);

	try {
		const result = await postSoftwareReviewDecision(
			env.MUSIC_DB,
			params.id,
			token,
			params.updateId,
			parsed.data,
		);

		return json(result, result.status);
	} catch (error) {
		if (classifyFailure(error).kind !== "stale") {
			logUnexpected("/api/studio/software/[id]/reviews/[updateId]", error);

			return json(
				{
					ok: false,
					error:
						"Your decision could not be saved right now. Please try again.",
				},
				500,
			);
		}

		return json(
			{
				ok: false,
				error:
					"This review changed or already has a decision. Reload before trying again.",
			},
			409,
		);
	}
};
