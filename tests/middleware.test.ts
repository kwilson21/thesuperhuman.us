import type { APIContext, MiddlewareNext } from "astro";
import { describe, it, expect, vi } from "vitest";
import { createOnRequest, onRequest as realOnRequest } from "~/middleware";
import { securityHeaders } from "~/lib/security-headers";
import { double } from "./helpers/doubles";
import { fakeLocals } from "./helpers/runtime";

const verifyOwnerAccess = vi.fn<Parameters<typeof createOnRequest>[0]>(
	async () => null,
);

const onRequest = createOnRequest(verifyOwnerAccess);

function makeContext(url: string, hostHeader?: string) {
	const u = new URL(url);
	const headers = new Headers();

	if (hostHeader) headers.set("host", hostHeader);

	return double<APIContext>({
		url: u,
		request: new Request(url, { headers }),
		locals: fakeLocals({ SITE_ORIGIN: "https://thesuperhuman.us" }),
		rewrite: vi.fn<APIContext["rewrite"]>(async (target) => {
			const rewritten = new URL(
				target instanceof Request ? target.url : target,
				u,
			);

			return new Response("rewritten:" + rewritten.pathname, { status: 200 });
		}),
	});
}

/** The response a middleware call returns. The handler returns a Response on every path these tests reach. */
function responseOf(value: Response | void): Response {
	if (value instanceof Response) return value;

	throw new Error("middleware returned no response");
}

/** onRequest with its response narrowed to a Response. */
async function run(
	context: APIContext,
	next: MiddlewareNext,
): Promise<Response> {
	return responseOf(await onRequest(context, next));
}

function expectSecurityHeaders(
	response: Response,
	overrides: Record<string, string> = {},
) {
	for (const [name, value] of Object.entries({
		...securityHeaders,
		...overrides,
	}))
		expect(response.headers.get(name)).toBe(value);
}

describe("middleware.onRequest", () => {
	it("fails the build when an owner route is accidentally prerendered", async () => {
		const ctx = makeContext("https://thesuperhuman.us/owner");
		ctx.isPrerendered = true;
		await expect(onRequest(ctx, vi.fn())).rejects.toThrow(
			"Owner routes must be server-rendered",
		);
	});
	it("fails the build when a studio route is accidentally prerendered", async () => {
		const ctx = makeContext(
			"https://thesuperhuman.us/studio/projects/request-1",
		);

		ctx.isPrerendered = true;
		await expect(onRequest(ctx, vi.fn())).rejects.toThrow(
			"Studio routes must be server-rendered",
		);
	});
	it("rejects unauthenticated owner routes without exposing a cacheable response", async () => {
		verifyOwnerAccess.mockResolvedValueOnce(null);
		const ctx = makeContext("https://thesuperhuman.us/owner/requests");
		const next = vi.fn(async () => new Response("private content"));
		const response = await run(ctx, next);
		expect(response.status).toBe(403);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
		expect(next).not.toHaveBeenCalled();
	});

	it("passes verified owner identity to routes and marks their responses private", async () => {
		verifyOwnerAccess.mockResolvedValueOnce({
			email: "owner@example.com",
		});
		const ctx = makeContext("https://thesuperhuman.us/owner");
		const next = vi.fn(async () => new Response("private content"));
		const response = await run(ctx, next);
		expect(ctx.locals.owner).toEqual({ email: "owner@example.com" });
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
	});

	it("protects owner mutation APIs with the same verified identity", async () => {
		verifyOwnerAccess.mockResolvedValueOnce({
			email: "owner@example.com",
		});
		const ctx = makeContext("https://thesuperhuman.us/api/owner/audience");
		ctx.request = new Request(ctx.url, {
			method: "POST",
			headers: {
				origin: "https://thesuperhuman.us",
				"content-type": "application/json",
			},
			body: "{}",
		});

		const next = vi.fn(
			async () => new Response(ctx.locals.owner?.email ?? "missing"),
		);

		const response = await run(ctx, next);
		expect(await response.text()).toBe("owner@example.com");
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});

	it("rejects cross-site JSON owner mutations while leaving Stripe webhook paths public", async () => {
		verifyOwnerAccess.mockResolvedValueOnce({
			email: "owner@example.com",
		});

		const owner = makeContext(
			"https://thesuperhuman.us/api/owner/requests/request-1/payment",
		);

		owner.request = new Request(owner.url, {
			method: "POST",
			headers: {
				origin: "https://evil.example",
				"content-type": "application/json",
			},
			body: "{}",
		});
		expect((await run(owner, async () => new Response("next"))).status).toBe(
			403,
		);

		const webhook = makeContext("https://thesuperhuman.us/api/stripe/webhook");
		webhook.request = new Request(webhook.url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		const next = vi.fn(async () => new Response("webhook"));
		expect(await (await run(webhook, next)).text()).toBe("webhook");
		expect(next).toHaveBeenCalled();
	});

	it("rejects cross-site owner approval form submissions", async () => {
		verifyOwnerAccess.mockResolvedValueOnce({ email: "owner@example.com" });

		const context = makeContext(
			"https://thesuperhuman.us/owner/resume-approve",
		);

		context.request = new Request(context.url, {
			method: "POST",
			headers: {
				origin: "https://attacker.example",
				"content-type": "application/x-www-form-urlencoded",
			},
			body: "id=fictional-token",
		});
		const next = vi.fn(async () => new Response("should not reach the route"));
		const response = await run(context, next);

		expect(response.status).toBe(403);
		expect(next).not.toHaveBeenCalled();
	});

	it("protects future owner APIs by namespace", async () => {
		verifyOwnerAccess.mockResolvedValueOnce(null);
		const ctx = makeContext("https://thesuperhuman.us/api/owner/campaigns");
		const next = vi.fn(async () => new Response("private content"));
		expect((await run(ctx, next)).status).toBe(403);
		expect(next).not.toHaveBeenCalled();
	});

	it("keeps studio pages private and rejects cross-site studio mutations", async () => {
		const page = makeContext(
			"https://thesuperhuman.us/studio/projects/request-1",
		);

		const pageResponse = await run(
			page,
			async () => new Response("private project"),
		);

		expect(pageResponse.headers.get("cache-control")).toBe("private, no-store");
		expect(pageResponse.headers.get("x-robots-tag")).toBe("noindex, nofollow");

		const api = makeContext("https://thesuperhuman.us/api/studio/session");
		api.request = new Request(api.url, {
			method: "POST",
			headers: {
				origin: "https://evil.example",
				"content-type": "application/json",
			},
			body: "{}",
		});
		const next = vi.fn(async () => new Response("accepted"));
		expect((await run(api, next)).status).toBe(403);
		expect(next).not.toHaveBeenCalled();
	});

	it("accepts a same-origin form post that a no-referrer page sends with Origin null, and nothing else", async () => {
		// Under `Referrer-Policy: no-referrer` (the agreement, offer and studio pages) a browser sends a native form post
		// with `Origin: null`; its `Sec-Fetch-Site` still says `same-origin`, and a page cannot set that header.
		const attempt = async (
			path: string,
			headers: Record<string, string>,
			type = "application/x-www-form-urlencoded",
		) => {
			const ctx = makeContext("https://thesuperhuman.us" + path);
			ctx.request = new Request(ctx.url, {
				method: "POST",
				headers: { "content-type": type, ...headers },
				body: type.includes("json") ? "{}" : "key=fictional",
			});
			const next = vi.fn(async () => new Response("reached the route"));
			const response = await run(ctx, next);

			return { status: response.status, reached: next.mock.calls.length > 0 };
		};

		const sameOrigin = { origin: "null", "sec-fetch-site": "same-origin" };

		const refused: Record<string, string>[] = [
			{ origin: "null" },
			{ origin: "null", "sec-fetch-site": "cross-site" },
			{ origin: "null", "sec-fetch-site": "same-site" },
			{ origin: "null", "sec-fetch-site": "none" },
			{ origin: "https://evil.example", "sec-fetch-site": "same-origin" },
			{ "sec-fetch-site": "same-origin" },
		];

		// The emailed links' Continue forms and every other native form post.
		for (const path of ["/agreements/verify", "/offer/tok/verify"]) {
			expect(await attempt(path, sameOrigin)).toEqual({
				status: 200,
				reached: true,
			});

			for (const headers of refused)
				expect(await attempt(path, headers)).toEqual({
					status: 403,
					reached: false,
				});
		}

		// The studio's own check, for a JSON action as well as a form.
		expect(
			await attempt("/api/studio/session", sameOrigin, "application/json"),
		).toEqual({
			status: 200,
			reached: true,
		});

		for (const headers of refused)
			expect(
				await attempt("/api/studio/session", headers, "application/json"),
			).toEqual({
				status: 403,
				reached: false,
			});

		// A form-typed post to the studio's actions passes both its check and the form check.
		expect(await attempt("/api/studio/session", sameOrigin)).toEqual({
			status: 200,
			reached: true,
		});

		for (const headers of refused)
			expect(await attempt("/api/studio/session", headers)).toEqual({
				status: 403,
				reached: false,
			});

		// The owner's check, with a verified owner.
		verifyOwnerAccess.mockResolvedValue({ email: "owner@example.com" });

		try {
			expect(
				await attempt("/api/owner/audience", sameOrigin, "application/json"),
			).toEqual({
				status: 200,
				reached: true,
			});

			for (const headers of refused)
				expect(
					await attempt("/api/owner/audience", headers, "application/json"),
				).toEqual({
					status: 403,
					reached: false,
				});

			// A form-typed post to the owner's actions passes both its check and the form check.
			expect(await attempt("/api/owner/audience", sameOrigin)).toEqual({
				status: 200,
				reached: true,
			});

			for (const headers of refused)
				expect(await attempt("/api/owner/audience", headers)).toEqual({
					status: 403,
					reached: false,
				});
		} finally {
			verifyOwnerAccess.mockResolvedValue(null);
		}
	});

	it("allows only originless, cookieless native OAuth form exchanges through the form guard", async () => {
		const attempt = async (
			path: string,
			headers: Record<string, string> = {},
			method = "POST",
			origin = "https://thesuperhuman.us",
		) => {
			const ctx = makeContext(origin + path);
			ctx.request = new Request(ctx.url, {
				method,
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					...headers,
				},
			});

			return await run(ctx, async () => new Response("next"));
		};

		expect((await attempt("/api/publication/token")).status).toBe(200);

		const rejectedHeaders: Record<string, string>[] = [
			{ origin: "https://evil.example" },
			{ origin: "null" },
			{ cookie: "session=x" },
			{ "sec-fetch-site": "cross-site" },
		];

		for (const headers of rejectedHeaders) {
			expect((await attempt("/api/publication/token", headers)).status).toBe(
				403,
			);
		}

		expect((await attempt("/api/publication/token", {}, "PUT")).status).toBe(
			403,
		);
		expect(
			(
				await attempt(
					"/api/publication/token",
					{},
					"POST",
					"https://audio.thesuperhuman.us",
				)
			).status,
		).toBe(403);

		for (const path of [
			"/api/publication/authorize",
			"/api/contact",
			"/api/publication/token/",
		]) {
			expect((await attempt(path)).status).toBe(403);
			expect(
				(await attempt(path, { origin: "https://thesuperhuman.us" })).status,
			).toBe(200);
		}
	});

	it("passes through for the software host", async () => {
		const ctx = makeContext("https://thesuperhuman.us/", "thesuperhuman.us");
		const next = vi.fn(async () => new Response("next", { status: 200 }));
		const res = await run(ctx, next);
		expect(next).toHaveBeenCalled();
		expect(ctx.rewrite).not.toHaveBeenCalled();
		expect(await res.text()).toBe("next");
	});

	it("rewrites root on the audio host", async () => {
		const ctx = makeContext(
			"https://audio.thesuperhuman.us/",
			"audio.thesuperhuman.us",
		);

		const next = vi.fn(async () => new Response("next", { status: 200 }));
		await onRequest(ctx, next);
		expect(ctx.rewrite).toHaveBeenCalledWith("/audio/");
		expect(next).not.toHaveBeenCalled();
	});

	it("rewrites /about on the audio host", async () => {
		const ctx = makeContext(
			"https://audio.thesuperhuman.us/about",
			"audio.thesuperhuman.us",
		);

		const next = vi.fn(async () => new Response("next", { status: 200 }));
		await onRequest(ctx, next);
		expect(ctx.rewrite).toHaveBeenCalledWith("/audio/about");
	});

	it("does not rewrite /api/* on the audio host", async () => {
		const ctx = makeContext(
			"https://audio.thesuperhuman.us/api/audio-inquiry",
			"audio.thesuperhuman.us",
		);

		const next = vi.fn(async () => new Response("next", { status: 200 }));
		await onRequest(ctx, next);
		expect(ctx.rewrite).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalled();
	});

	it("falls back to URL.host when the Host header is missing", async () => {
		const ctx = makeContext("https://audio.thesuperhuman.us/", undefined);
		const next = vi.fn(async () => new Response("next", { status: 200 }));
		await onRequest(ctx, next);
		expect(ctx.rewrite).toHaveBeenCalledWith("/audio/");
	});
});

it("keeps dynamic Worker previews out of search results", async () => {
	const ctx = makeContext("https://preview.example.workers.dev/audio/start");

	const response = await run(ctx, async () => new Response("preview"));

	expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");

	const production = await run(
		makeContext("https://thesuperhuman.us/audio/start"),
		async () => new Response("live"),
	);

	expect(production.headers.has("x-robots-tag")).toBe(false);
});

it("marks offers unavailable or available private and redirects the audio host to the main host", async () => {
	const response = await run(
		makeContext("https://thesuperhuman.us/offer/opaque"),
		async () => new Response("unavailable", { status: 404 }),
	);

	expect(response.status).toBe(404);
	expect(response.headers.get("cache-control")).toBe("private, no-store");
	expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
	const next = vi.fn();

	const audio = await run(
		makeContext("https://audio.thesuperhuman.us/offer/opaque"),
		next,
	);

	expect(audio.status).toBe(302);
	expect(audio.headers.get("location")).toBe(
		"https://thesuperhuman.us/offer/opaque",
	);
	expect(next).not.toHaveBeenCalled();
});

it("keeps isolated preview offer paths on their local origin", async () => {
	const next = vi.fn(async () => new Response("offer"));

	const response = await run(
		makeContext("https://preview.example.workers.dev/offer/opaque"),
		next,
	);

	expect(response.status).toBe(200);
	expect(next).toHaveBeenCalledOnce();
	expect(response.headers.has("location")).toBe(false);
});

it.each([
	"/studio/software/example",
	"/api/studio/software/example/updates/update/visual",
])(
	"keeps software route %s private on success and unavailability",
	async (path) => {
		for (const status of [200, 404]) {
			const response = await run(
				makeContext("https://thesuperhuman.us" + path),
				async () => new Response("private", { status }),
			);

			expect(response.headers.get("cache-control")).toBe("private, no-store");
			expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
		}
	},
);

it("keeps archive one-time link landing private and uncacheable", async () => {
	const response = await run(
		makeContext("https://thesuperhuman.us/agreements/verify?key=synthetic"),
		async () => new Response("expired"),
	);

	expect(response.headers.get("cache-control")).toBe("private, no-store");
	expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
});

it.each([
	"/api/agreements/link",
	"/api/agreements/packet/file",
	"/api/offer/token/link",
	"/api/offer/token/sign",
])(
	"refuses noncanonical hosts before agreement handlers for %s",
	async (path) => {
		for (const [origin, host] of [
			["https://preview.example", undefined],
			["https://thesuperhuman.us", "foreign.example"],
		] as const) {
			const ctx = makeContext(origin + path, host),
				next = vi.fn();

			expect((await run(ctx, next)).status).toBe(404);
			expect(next).not.toHaveBeenCalled();
		}
	},
);

it.each(["/api/offer/token/link", "/api/agreements/link"])(
	"uses the effective canonical origin for %s",
	async (path) => {
		for (const origin of [undefined, "http://127.0.0.1:4321"]) {
			for (const host of [
				"https://thesuperhuman.us",
				"http://127.0.0.1:4321",
				"https://foreign.example",
			]) {
				const ctx = makeContext(host + path);
				ctx.locals.runtime.env.SITE_ORIGIN = origin;
				const next = vi.fn(async () => new Response("next"));
				const response = await run(ctx, next);
				expect(response.status).toBe(
					host === (origin ?? "https://thesuperhuman.us") ? 200 : 404,
				);
			}
		}
	},
);

it("adds the _headers security headers to HTML pages", async () => {
	const next = vi.fn(
		async () =>
			new Response("<!doctype html>", {
				headers: { "content-type": "text/html" },
			}),
	);

	expectSecurityHeaders(
		await run(makeContext("https://thesuperhuman.us/"), next),
	);
});

it("adds the _headers security headers to API JSON", async () => {
	const response = await run(
		makeContext("https://thesuperhuman.us/api/work-feed"),
		async () => Response.json({ ok: true }),
	);

	expectSecurityHeaders(response);
});

it("keeps owner 403 responses private and adds the _headers security headers", async () => {
	verifyOwnerAccess.mockResolvedValueOnce(null);

	const response = await run(
		makeContext("https://thesuperhuman.us/owner/requests"),
		vi.fn(),
	);

	expect(response.status).toBe(403);
	expect(response.headers.get("cache-control")).toBe("private, no-store");
	expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
	expectSecurityHeaders(response);
});

it("keeps studio pages on no-referrer and adds the other _headers security headers", async () => {
	const response = await run(
		makeContext("https://thesuperhuman.us/studio/projects/request-1"),
		async () => new Response("private project"),
	);

	expectSecurityHeaders(response, { "referrer-policy": "no-referrer" });
});

it("keeps the agreement no-referrer policy on early noncanonical host 404s", async () => {
	const response = await run(
		makeContext(
			"https://thesuperhuman.us/api/agreements/link",
			"foreign.example",
		),
		vi.fn(),
	);

	expect(response.status).toBe(404);
	expectSecurityHeaders(response, { "referrer-policy": "no-referrer" });
});

it("keeps a referrer policy that a route set on purpose", async () => {
	const next = vi.fn(
		async () =>
			new Response("consent", {
				headers: { "Referrer-Policy": "same-origin" },
			}),
	);

	const response = await run(
		makeContext("https://thesuperhuman.us/api/publication/authorize"),
		next,
	);

	expectSecurityHeaders(response, { "referrer-policy": "same-origin" });
});

it("adds the _headers security headers to audio host rewrites", async () => {
	const response = await run(
		makeContext(
			"https://audio.thesuperhuman.us/about",
			"audio.thesuperhuman.us",
		),
		vi.fn(),
	);

	expect(await response.text()).toBe("rewritten:/audio/about");
	expectSecurityHeaders(response);
});

it("adds the _headers security headers to audio host offer redirects", async () => {
	const response = await run(
		makeContext("https://audio.thesuperhuman.us/offer/opaque"),
		vi.fn(),
	);

	expect(response.status).toBe(302);
	expectSecurityHeaders(response);
});

it("adds the _headers security headers to redirects returned by routes", async () => {
	const response = await run(
		makeContext("https://thesuperhuman.us/"),
		async () => Response.redirect("https://thesuperhuman.us/next", 302),
	);

	expect(response.status).toBe(302);
	expect(response.headers.get("location")).toBe(
		"https://thesuperhuman.us/next",
	);
	expectSecurityHeaders(response);
});

// The real onRequest, with the real Cloudflare Access check. A missing token is refused before any network call, and a
// malformed token fails to decode before any key is fetched, so these need no network and no signing key.
describe("middleware.onRequest with the real owner check", () => {
	const accessEnv = {
		SITE_ORIGIN: "https://thesuperhuman.us",
		OWNER_ACCESS_TEAM_DOMAIN: "https://owner.example.cloudflareaccess.com",
		OWNER_ACCESS_AUD: "audience",
		OWNER_EMAIL: "owner@example.com",
	};

	function realContext(path: string, token?: string) {
		const url = `https://thesuperhuman.us${path}`;
		const headers = new Headers();

		if (token !== undefined) headers.set("cf-access-jwt-assertion", token);

		return double<APIContext>({
			url: new URL(url),
			request: new Request(url, { headers }),
			locals: fakeLocals(accessEnv),
			rewrite: vi.fn<APIContext["rewrite"]>(),
		});
	}

	const protectedPaths = [
		"/owner",
		"/owner/requests",
		"/owner/resume-approve",
		"/api/owner",
		"/api/owner/campaigns",
	];

	it.each(protectedPaths)(
		"refuses %s without an access token",
		async (path) => {
			const next = vi.fn(async () => new Response("private content"));
			const response = responseOf(await realOnRequest(realContext(path), next));

			expect(response.status).toBe(403);
			expect(response.headers.get("cache-control")).toBe("private, no-store");
			expect(next).not.toHaveBeenCalled();
		},
	);

	it.each(protectedPaths)("refuses %s with a malformed token", async (path) => {
		const next = vi.fn(async () => new Response("private content"));

		const response = responseOf(
			await realOnRequest(realContext(path, "not-a-jwt"), next),
		);

		expect(response.status).toBe(403);
		expect(next).not.toHaveBeenCalled();
	});

	it("passes an unprotected path through without a token", async () => {
		const next = vi.fn(async () => new Response("public content"));

		const response = responseOf(
			await realOnRequest(realContext("/about"), next),
		);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("public content");
		expect(next).toHaveBeenCalledOnce();
	});
});

describe("main-to-audio 301 isolation redirects", () => {
	it("permanently isolates studio routes on audio.thesuperhuman.us and artist routes on music.thesuperhuman.us", async () => {
		const next = vi.fn(async () => new Response("ok"));

		for (const [url, expected] of [
			["https://thesuperhuman.us/audio", "https://audio.thesuperhuman.us/"],
			["https://thesuperhuman.us/audio/", "https://audio.thesuperhuman.us/"],
			[
				"https://thesuperhuman.us/audio/releases?utm_source=x",
				"https://music.thesuperhuman.us/?utm_source=x",
			],
			[
				"https://www.thesuperhuman.us/music/old-news",
				"https://music.thesuperhuman.us/music/old-news",
			],
			[
				"https://audio.thesuperhuman.us/releases",
				"https://music.thesuperhuman.us/",
			],
			[
				"https://audio.thesuperhuman.us/music/old-news",
				"https://music.thesuperhuman.us/music/old-news",
			],
			[
				"https://music.thesuperhuman.us/portfolio",
				"https://audio.thesuperhuman.us/portfolio",
			],
			[
				"https://music.thesuperhuman.us/services",
				"https://audio.thesuperhuman.us/services",
			],
			[
				"https://audio.thesuperhuman.us/privacy",
				"https://thesuperhuman.us/privacy",
			],
			[
				"https://music.thesuperhuman.us/privacy",
				"https://thesuperhuman.us/privacy",
			],
		] as const) {
			const ctx = makeContext(url);
			const res = await run(ctx, next);
			expect(res.status, url).toBe(301);
			expect(res.headers.get("location"), url).toBe(expected);
			expectSecurityHeaders(res);
		}

		expect(next).not.toHaveBeenCalled();
	});

	it("does not redirect-loop when music.thesuperhuman.us/ rewrites internally to /audio/releases", async () => {
		const next = vi.fn(async () => new Response("releases catalog"));

		const reentrantRewrite: APIContext["rewrite"] = async (target) => {
			const pathname =
				target instanceof Request
					? new URL(target.url).pathname
					: target instanceof URL
						? target.pathname
						: target;

			const url = new URL(pathname, "https://music.thesuperhuman.us");

			const innerContext: APIContext = {
				...makeContext(url.href, "music.thesuperhuman.us"),
				url,
				originPathname: "/",
				rewrite: async () => {
					throw new Error("unexpected nested rewrite");
				},
			};

			return run(innerContext, next);
		};

		const outerUrl = new URL("https://music.thesuperhuman.us/");

		const outerContext: APIContext = {
			...makeContext(outerUrl.href, "music.thesuperhuman.us"),
			url: outerUrl,
			originPathname: "/",
			rewrite: reentrantRewrite,
		};

		const res = await run(outerContext, next);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("releases catalog");
		expect(next).toHaveBeenCalledOnce();
	});

	it("still 301-redirects direct visits to music.thesuperhuman.us/audio/releases", async () => {
		const next = vi.fn(async () => new Response("ok"));
		const url = new URL("https://music.thesuperhuman.us/audio/releases");

		const ctx = {
			...makeContext(url.href, "music.thesuperhuman.us"),
			url,
			originPathname: "/audio/releases",
		};

		const res = await run(ctx, next);
		expect(res.status).toBe(301);
		expect(res.headers.get("location")).toBe("https://music.thesuperhuman.us/");
		expect(next).not.toHaveBeenCalled();
	});

	it("still 301-redirects direct non-trailing-slash visits when Astro appends a trailing slash to originPathname", async () => {
		const next = vi.fn(async () => new Response("ok"));

		for (const [href, originPathname, expected] of [
			[
				"https://audio.thesuperhuman.us/releases",
				"/releases/",
				"https://music.thesuperhuman.us/",
			],
			[
				"https://thesuperhuman.us/audio/services",
				"/audio/services/",
				"https://audio.thesuperhuman.us/services",
			],
			[
				"https://thesuperhuman.us/audio",
				"/audio/",
				"https://audio.thesuperhuman.us/",
			],
			[
				"https://music.thesuperhuman.us/audio/releases",
				"/audio/releases/",
				"https://music.thesuperhuman.us/",
			],
		] as const) {
			const url = new URL(href);

			const ctx = {
				...makeContext(url.href, url.host),
				url,
				originPathname,
			};

			const res = await run(ctx, next);
			expect(res.status, href).toBe(301);
			expect(res.headers.get("location"), href).toBe(expected);
		}

		expect(next).not.toHaveBeenCalled();
	});

	it("redirects /offer/* from music.thesuperhuman.us to the main site", async () => {
		const next = vi.fn(async () => new Response("ok"));

		const res = await run(
			makeContext("https://music.thesuperhuman.us/offer/opaque"),
			next,
		);

		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe(
			"https://thesuperhuman.us/offer/opaque",
		);
		expect(next).not.toHaveBeenCalled();
	});

	it("leaves media file endpoints, local QA hosts, workers.dev, and /api/* untouched", async () => {
		for (const url of [
			"https://thesuperhuman.us/audio/file/hero.mp3",
			"https://thesuperhuman.us/music/file/id/master",
			"http://localhost:4321/audio/releases",
			"https://preview.example.workers.dev/audio",
			"https://thesuperhuman.us/api/audio-intake",
		]) {
			const next = vi.fn(async () => new Response("ok"));
			const ctx = makeContext(url);
			const res = await run(ctx, next);
			expect(res.status, url).toBe(200);
		}
	});
});
