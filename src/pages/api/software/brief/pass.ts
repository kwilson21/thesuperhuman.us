import type { APIRoute } from "astro";

export const prerender = false;

const retired = () =>
	Response.json(
		{
			ok: false,
			error: "This brief helper has been retired. Use /contact instead.",
		},
		{
			status: 410,
			headers: { "cache-control": "private, no-store" },
		},
	);

export const GET: APIRoute = retired;
export const POST: APIRoute = retired;
