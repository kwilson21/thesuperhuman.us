import type { APIRoute } from "astro";
import { forbidden, isAllowedOrigin } from "~/server/public-form";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
	if (!isAllowedOrigin(request.headers.get("origin"))) return forbidden();

	return Response.json(
		{
			ok: false,
			error:
				"Resume requests are no longer needed. Download directly at /resume.pdf.",
		},
		{
			status: 410,
			headers: {
				"cache-control": "private, no-store",
				"x-robots-tag": "noindex, nofollow",
			},
		},
	);
};
