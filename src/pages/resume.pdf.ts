import type { APIRoute } from "astro";

export const prerender = false;

async function serveResume(
	locals: App.Locals,
	headOnly: boolean,
): Promise<Response> {
	const store = locals.runtime?.env?.RESUME_STORE;

	if (!store) {
		return new Response("Resume PDF not uploaded yet.", {
			status: 404,
			headers: {
				"content-type": "text/plain; charset=utf-8",
				"cache-control": "no-store",
			},
		});
	}

	const pdf =
		(await store.get("pdf:public", "arrayBuffer")) ??
		(await store.get("pdf:general", "arrayBuffer"));

	if (!pdf) {
		return new Response("Resume PDF not uploaded yet.", {
			status: 404,
			headers: {
				"content-type": "text/plain; charset=utf-8",
				"cache-control": "no-store",
			},
		});
	}

	return new Response(headOnly ? null : pdf, {
		status: 200,
		headers: {
			"content-type": "application/pdf",
			"content-disposition": 'inline; filename="Kazon-Wilson-Resume.pdf"',
			"cache-control": "public, max-age=3600",
			"x-content-type-options": "nosniff",
		},
	});
}

export const GET: APIRoute = ({ locals }) => serveResume(locals, false);
export const HEAD: APIRoute = ({ locals }) => serveResume(locals, true);
