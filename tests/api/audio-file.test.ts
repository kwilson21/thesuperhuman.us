import type { APIContext } from "astro";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { double, partial } from "../helpers/doubles";
import type { TestRuntime } from "../helpers/runtime";
import { byteRange, bytesStream } from "../helpers/r2";
import { clearSuppliedEntries, supplyEntries } from "../helpers/astro-content";
import { GET, HEAD } from "~/pages/audio/file/[slug]";

// The audio-tracks collection has no files in this repository, so the test gives it its entries through the
// astro:content helper's seam. The route still reads them with getCollection.
beforeEach(() => {
	supplyEntries("audio-tracks", [
		{
			id: "private-software",
			collection: "audio-tracks",
			data: { file: "software/request/update/visual.png" },
		},
		{
			id: "slow-burn",
			collection: "audio-tracks",
			data: { file: "tracks/slow-burn.mp3" },
		},
	]);
});

afterEach(() => clearSuppliedEntries());

type Meta = { etag?: string; uploaded?: Date };

function makeR2(body = new Uint8Array([1, 2, 3, 4, 5]), size = 5, m?: Meta) {
	return double<R2Bucket>({
		head: vi.fn(async (_key: string) => partial<R2Object>({ size, ...m })),
		get: vi.fn(async (_key: string, opts?: R2GetOptions) => {
			const range = byteRange(opts?.range);

			if (range) {
				const slice = body.slice(range.offset, range.offset + range.length);

				return partial<R2ObjectBody>({
					body: bytesStream(slice),
					size,
					range,
					...m,
				});
			}

			return partial<R2ObjectBody>({
				body: bytesStream(body),
				size,
				...m,
			});
		}),
	});
}

type CtxOpts = RequestInit & Meta;

function makeContext(slug: string, rangeHeader?: string, opts?: CtxOpts) {
	const headers = new Headers(opts?.headers);

	if (rangeHeader) headers.set("range", rangeHeader);
	const audio = makeR2(undefined, undefined, opts);

	return partial<APIContext>({
		params: { slug },
		request: new Request(`https://audio.thesuperhuman.us/file/${slug}`, {
			...opts,
			headers,
		}),
		locals: partial<APIContext["locals"]>({
			runtime: partial<TestRuntime>({
				env: partial<TestRuntime["env"]>({ AUDIO: audio }),
			}),
		}),
	});
}

describe("GET /audio/file/[slug]", () => {
	it("streams the full file when no Range header is sent", async () => {
		const res = await GET(makeContext("slow-burn"));
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("audio/mpeg");
		expect(res.headers.get("accept-ranges")).toBe("bytes");
		expect(res.headers.get("cache-control")).toBe(
			"public, max-age=3600, s-maxage=3600",
		);
	});

	it("returns 404 for an unknown slug", async () => {
		const res = await GET(makeContext("unknown"));
		expect(res.status).toBe(404);
	});

	it("honours a Range header with 206 and Content-Range", async () => {
		const res = await GET(makeContext("slow-burn", "bytes=1-3"));
		expect(res.status).toBe(206);
		expect(res.headers.get("content-range")).toBe("bytes 1-3/5");
		expect(res.headers.get("content-length")).toBe("3");
	});

	it("returns 416 with Content-Range:*/<size> for an out-of-range request", async () => {
		const res = await GET(makeContext("slow-burn", "bytes=99-100"));
		expect(res.status).toBe(416);
		expect(res.headers.get("content-range")).toBe("bytes */5");
	});

	it("returns 416 for an inverted range (start > end)", async () => {
		const res = await GET(makeContext("slow-burn", "bytes=4-2"));
		expect(res.status).toBe(416);
	});

	it("ignores a malformed Range header and serves 200", async () => {
		const res = await GET(makeContext("slow-burn", "malformed=foo"));
		expect(res.status).toBe(200);
	});
});

it("refuses software visuals through the public audio route without reading R2", async () => {
	const context = makeContext("private-software");
	const response = await GET(context);
	expect(response.status).toBe(404);
	expect(context.locals.runtime.env.AUDIO.get).not.toHaveBeenCalled();
});

describe("conditional validators on /audio/file/[slug]", () => {
	const uploaded = new Date("2026-11-13T12:00:00.789Z");
	const t0 = "Fri, 13 Nov 2026 12:00:00 GMT";
	const later = "Sat, 14 Nov 2026 00:00:00 GMT";
	const mar1 = { etag: 'bad"tag', uploaded: new Date("2021-03-01T12:00:00Z") };
	const headOpt = { method: "HEAD" };
	const feb29 = "Sunday, 29-Feb-21 12:00:00 GMT";

	it("handles validators, date edge cases, and concurrent updates", async () => {
		const v2 = makeR2(new Uint8Array(7), 7, { etag: "v2", uploaded });

		const swap = double<R2Bucket>({
			head: async () => partial<R2Object>({ size: 5, etag: "v1", uploaded }),
			get: async (k, o) => (o?.onlyIf ? null : v2.get(k)),
		});

		const cases: [HeadersInit, number, CtxOpts?, R2Bucket?][] = [
			[{ "if-none-match": '"a,b", W/"e1"', range: "bytes=0-1" }, 304],
			[{ "if-modified-since": t0 }, 304],
			[{ "if-modified-since": "Friday, 13-Nov-26 12:00:00 GMT" }, 304],
			[{ "if-modified-since": "Saturday, 01-Jan-50 00:00:00 GMT" }, 304],
			[{ "if-none-match": '"x"', "if-modified-since": later }, 200, headOpt],
			[{ "if-none-match": "", "if-modified-since": later }, 200],
			[{ "if-modified-since": "Sun, 30 Feb 2020 00:00:00 GMT" }, 200],
			[{ "if-modified-since": "Sunday, 30-Feb-27 00:00:00 GMT" }, 200],
			[{ "if-modified-since": "Sun Feb 30 00:00:00 2027" }, 200],
			[{ "if-modified-since": "Friday, 13-Nov-26 24:00:00 GMT" }, 200],
			[{ "if-modified-since": "2026" }, 200],
			[{ range: "bytes=1-3", "if-range": "Fri Nov 13 12:00:00 2026" }, 206],
			[{ range: "bytes=99-100", "if-range": '"x"' }, 200],
			[{ range: "bytes=1-3", "if-range": '"e1"' }, 200, { etag: 'W/"e1"' }],
			[{ range: "bytes=1-3", "if-range": "Fri Nov 13 12:00:00 0026" }, 200],
			[{ range: "bytes=1-3", "if-range": later }, 200],
			[{ range: "bytes=1-3", "if-range": feb29 }, 200, mar1],
			[{ "if-none-match": '"old"' }, 200, undefined, swap],
			[{ range: "bytes=1-3", "if-range": '"old"' }, 200, undefined, swap],
		];

		for (const [headers, status, opts, audio] of cases) {
			const o = { etag: "e1", uploaded, ...opts, headers };
			const ctx = makeContext("slow-burn", undefined, o);

			if (audio) ctx.locals.runtime.env.AUDIO = audio;
			const res = await (opts?.method === "HEAD" ? HEAD : GET)(ctx);
			expect(res.status).toBe(status);

			if (status === 304) {
				expect(res.headers.get("last-modified")).toBe(t0);
				expect(res.headers.get("content-length")).toBeNull();
				expect(res.headers.get("cache-control")).toContain("max-age=3600");
				expect(ctx.locals.runtime.env.AUDIO.get).not.toHaveBeenCalled();
			} else if (opts?.method !== "HEAD") {
				const len = audio ? 7 : status === 206 ? 3 : 5;
				const def = opts === mar1 ? null : (opts?.etag ?? '"e1"');
				expect((await res.bytes()).length).toBe(len);
				expect(res.headers.get("etag")).toBe(audio ? '"v2"' : def);
			}
		}
	});

	it("falls back to fresh 200 on ranged precondition mismatch and 404 on vanish", async () => {
		const v2 = makeR2(new Uint8Array(7), 7, { etag: "v2", uploaded });
		const stale = partial<R2Object>({ size: 7, etag: "v2", uploaded });

		const stub = (
			get: (
				k: string,
				o?: R2GetOptions,
			) => Promise<R2Object | R2ObjectBody | null>,
		) =>
			// SAFETY: R2Bucket.get is overloaded; this double returns R2Object on onlyIf mismatch and R2ObjectBody or null otherwise.
			double<R2Bucket>({
				head: async () => partial<R2Object>({ size: 5, etag: "v1", uploaded }),
				get: get as R2Bucket["get"],
			});

		const race = stub(async (k, o) => (o?.onlyIf ? stale : v2.get(k)));
		const gone = stub(async () => null);
		const doubleVanish = stub(async (_k, o) => (o?.onlyIf ? stale : null));

		const ranges: HeadersInit[] = [
			{ range: "bytes=1-3", "if-range": '"v1"' },
			{ range: "bytes=1-3" },
		];

		for (const rangeHeaders of ranges) {
			const ctx = makeContext("slow-burn", undefined, {
				headers: rangeHeaders,
			});

			ctx.locals.runtime.env.AUDIO = race;
			const res = await GET(ctx);
			expect(res.status).toBe(200);
			expect((await res.bytes()).length).toBe(7);
			expect(res.headers.get("etag")).toBe('"v2"');
			expect(res.headers.get("content-range")).toBeNull();
		}

		for (const audio of [gone, doubleVanish]) {
			const ctx = makeContext("slow-burn", "bytes=1-3");
			ctx.locals.runtime.env.AUDIO = audio;
			expect((await GET(ctx)).status).toBe(404);
		}
	});
});
