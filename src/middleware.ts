import type { APIContext, MiddlewareNext } from "astro";
import {
	canonicalAgreementRequest,
	agreementHeaders,
} from "~/lib/agreement-host";
import { defineMiddleware } from "astro:middleware";
import {
	isAudioHost,
	isMusicHost,
	mainAudioRedirect,
	mainSitePath,
	rewritePathForHost,
} from "~/lib/host-routing";
import { verifyOwnerAccess } from "~/lib/owner-access";
import { withSecurityHeaders } from "~/lib/security-headers";
import { fromThisSite } from "~/lib/same-origin";

const ownerPrivateHeaders = {
	"cache-control": "private, no-store",
	"x-robots-tag": "noindex, nofollow",
};

const studioPrivateHeaders = {
	"cache-control": "private, no-store",
	"x-robots-tag": "noindex, nofollow",
};

function withOwnerHeaders(response: Response) {
	for (const [name, value] of Object.entries(ownerPrivateHeaders))
		response.headers.set(name, value);

	return response;
}

type VerifyOwner = typeof verifyOwnerAccess;

async function handle(
	context: APIContext,
	next: MiddlewareNext,
	verifyOwner: VerifyOwner,
): Promise<Response> {
	const { request, url } = context;

	const ownerPage =
		url.pathname === "/owner" || url.pathname.startsWith("/owner/");

	const ownerApi =
		url.pathname === "/api/owner" || url.pathname.startsWith("/api/owner/");

	const ownerBoundary = ownerPage || ownerApi;

	const studioPage =
		url.pathname === "/studio" || url.pathname.startsWith("/studio/");

	const studioApi =
		url.pathname === "/api/studio" || url.pathname.startsWith("/api/studio/");

	const offerPage = url.pathname.startsWith("/offer/");

	const agreementBoundary =
		url.pathname === "/agreements" ||
		url.pathname.startsWith("/agreements/") ||
		url.pathname.startsWith("/api/agreements/") ||
		url.pathname.startsWith("/api/offer/");

	if (
		!context.isPrerendered &&
		(url.pathname.startsWith("/api/agreements/") ||
			url.pathname.startsWith("/api/offer/")) &&
		!canonicalAgreementRequest(context.locals.runtime.env, request)
	)
		return new Response(null, { status: 404, headers: agreementHeaders });

	const studioBoundary =
		studioPage || studioApi || offerPage || agreementBoundary;

	if (context.isPrerendered && ownerPage)
		throw new Error("Owner routes must be server-rendered.");

	if (context.isPrerendered && studioPage)
		throw new Error("Studio routes must be server-rendered.");

	if (!context.isPrerendered && ownerBoundary) {
		const owner = await verifyOwner(request, context.locals.runtime.env);

		if (!owner)
			return new Response("Owner access required.", {
				status: 403,
				headers: ownerPrivateHeaders,
			});
		context.locals.owner = owner;
	}

	if (
		!context.isPrerendered &&
		ownerApi &&
		!["GET", "HEAD", "OPTIONS"].includes(request.method) &&
		!fromThisSite(request, url.origin)
	) {
		return new Response(
			`Cross-site ${request.method} owner actions are forbidden`,
			{ status: 403, headers: ownerPrivateHeaders },
		);
	}

	if (
		!context.isPrerendered &&
		studioApi &&
		!["GET", "HEAD", "OPTIONS"].includes(request.method) &&
		!fromThisSite(request, url.origin)
	) {
		return new Response("Cross-site studio actions are forbidden", {
			status: 403,
			headers: studioPrivateHeaders,
		});
	}

	// OAuth clients exchange codes/PKCE or refresh tokens without browser Origin.
	// The token endpoint does not authenticate using cookies.
	const tokenExchange =
		url.origin === "https://thesuperhuman.us" &&
		url.pathname === "/api/publication/token" &&
		request.method === "POST" &&
		!request.headers.has("origin") &&
		!request.headers.has("cookie") &&
		(!request.headers.has("sec-fetch-site") ||
			request.headers.get("sec-fetch-site") === "none") &&
		request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
			"application/x-www-form-urlencoded";

	if (
		!context.isPrerendered &&
		!["GET", "HEAD", "OPTIONS"].includes(request.method) &&
		!tokenExchange
	) {
		const type = request.headers.get("content-type");

		const formLike =
			!type ||
			[
				"application/x-www-form-urlencoded",
				"multipart/form-data",
				"text/plain",
			].some((formType) => type.toLowerCase().includes(formType));

		if (formLike && !fromThisSite(request, url.origin)) {
			return new Response(
				`Cross-site ${request.method} form submissions are forbidden`,
				{ status: 403 },
			);
		}
	}

	const host = context.isPrerendered
		? context.url.host
		: (context.request.headers.get("host") ?? context.url.host);

	if (offerPage && (isAudioHost(host) || isMusicHost(host))) {
		return new Response(null, {
			status: 302,
			headers: {
				...studioPrivateHeaders,
				location: mainSitePath(host, url.pathname),
			},
		});
	}

	// Skip production host-alias redirects during internal Astro rewrites (e.g. music.thesuperhuman.us/ -> /audio/releases),
	// otherwise the re-entrant middleware pass redirects the rewritten destination back onto itself.
	// Normalize trailing slashes because Astro's setOriginPathname() appends one under build.format: "directory".
	const normalizePath = (path: string) => path.replace(/\/+$/, "") || "/";

	const isInternalRewrite =
		Boolean(context.originPathname) &&
		normalizePath(context.originPathname) !==
			normalizePath(context.url.pathname);

	if (!context.isPrerendered && !isInternalRewrite) {
		const target = mainAudioRedirect(host, context.url.pathname);

		if (target) {
			return new Response(null, {
				status: 301,
				headers: { location: `${target}${url.search}` },
			});
		}
	}

	const rewritten = rewritePathForHost(host, context.url.pathname);

	if (rewritten) {
		const response = await context.rewrite(rewritten);

		return ownerBoundary ? withOwnerHeaders(response) : response;
	}

	const response = await next();

	if (url.hostname.endsWith(".workers.dev"))
		response.headers.set("x-robots-tag", "noindex, nofollow");

	if (ownerBoundary) return withOwnerHeaders(response);

	if (studioBoundary) {
		response.headers.set("referrer-policy", "no-referrer");

		for (const [name, value] of Object.entries(studioPrivateHeaders))
			response.headers.set(name, value);
	}

	return response;
}

/** The middleware with its owner check supplied. Astro runs `onRequest` below, which uses the Cloudflare Access check. */
export function createOnRequest(verifyOwner: VerifyOwner) {
	return defineMiddleware(async (context, next) =>
		withSecurityHeaders(await handle(context, next, verifyOwner)),
	);
}

export const onRequest = createOnRequest(verifyOwnerAccess);
