import type { APIContext } from "astro";
import { describe, expect, it, vi } from "vitest";
import { mediaRange } from "~/lib/music-media";
import { GET, HEAD } from "~/pages/music/file/[id]/[version]";
import { double, partial } from "../helpers/doubles";
import { byteRange, bytesStream } from "../helpers/r2";
import type { TestRuntime } from "../helpers/runtime";

it("resolves full, bounded, open and suffix ranges without overrunning the file", () => {
	expect(mediaRange(null, 100)).toBeNull();
	expect(mediaRange("bytes=10-19", 100)).toEqual({ offset: 10, length: 10 });
	expect(mediaRange("bytes=90-", 100)).toEqual({ offset: 90, length: 10 });
	expect(mediaRange("bytes=-20", 100)).toEqual({ offset: 80, length: 20 });
	expect(mediaRange("bytes=90-999", 100)).toEqual({ offset: 90, length: 10 });
	expect(mediaRange("bytes=100-", 100)).toBe("invalid");
	expect(mediaRange("bytes=0-1,4-5", 100)).toBeNull();
	expect(mediaRange("items=0-5", 100)).toBeNull();
});

describe("conditional validators on /music/file/[id]/[version]", () => {
	const uploaded = new Date("2026-11-13T12:00:00.789Z");
	const t0 = "Fri, 13 Nov 2026 12:00:00 GMT";
	const later = "Sat, 14 Nov 2026 00:00:00 GMT";
	const headOpt = { method: "HEAD" };

	const makeR2 = (body = new Uint8Array([1, 2, 3, 4, 5]), m = {}) =>
		double<R2Bucket>({
			head: vi.fn(async () => partial<R2Object>({ size: body.length, ...m })),
			get: vi.fn(async (_k: string, opts?: R2GetOptions) => {
				const range = byteRange(opts?.range);

				const data = range
					? body.slice(range.offset, range.offset + range.length)
					: body;

				return partial<R2ObjectBody>({
					body: bytesStream(data),
					size: body.length,
					range,
					...m,
				});
			}),
		});

	const makeCtx = (
		headers: HeadersInit,
		opts?: { method?: string; etag?: string; uploaded?: Date },
		audio?: R2Bucket,
	) =>
		partial<APIContext>({
			params: { id: "old-news-recording", version: "master" },
			request: new Request(
				"https://thesuperhuman.us/music/file/old-news-recording/master",
				{ method: opts?.method, headers },
			),
			locals: partial<APIContext["locals"]>({
				runtime: partial<TestRuntime>({
					env: partial<TestRuntime["env"]>({
						AUDIO: audio ?? makeR2(undefined, opts),
					}),
				}),
			}),
		});

	it("handles ETag, Last-Modified, 304, If-Range, and concurrent updates", async () => {
		const v2 = makeR2(new Uint8Array(7), { etag: "v2", uploaded });

		const swap = double<R2Bucket>({
			head: async () => partial<R2Object>({ size: 5, etag: "v1", uploaded }),
			get: async (k, o) => (o?.onlyIf ? null : v2.get(k)),
		});

		const cases: [
			HeadersInit,
			number,
			{ method?: string; etag?: string }?,
			R2Bucket?,
		][] = [
			[{}, 200],
			[{ "if-none-match": '"e1"' }, 304],
			[{ "if-none-match": '"a,b", W/"e1"', range: "bytes=0-1" }, 304],
			[{ "if-none-match": "*" }, 304],
			[{ "if-modified-since": t0 }, 304],
			[{ "if-modified-since": later }, 304, headOpt],
			[{ "if-none-match": '"e1"' }, 304, headOpt],
			[{ "if-none-match": '"x"', "if-modified-since": later }, 200],
			[{ "if-none-match": "", "if-modified-since": later }, 200, headOpt],
			[{ "if-modified-since": "Sunday, 30-Feb-27 00:00:00 GMT" }, 200],
			[{ range: "bytes=1-3", "if-range": '"e1"' }, 206],
			[{ range: "bytes=1-3", "if-range": t0 }, 206],
			[{ range: "bytes=1-3", "if-range": '"e1"' }, 200, { etag: 'W/"e1"' }],
			[{ range: "bytes=99-100", "if-range": '"x"' }, 200],
			[{ range: "bytes=1-3", "if-range": later }, 200],
			[{ "if-none-match": '"old"' }, 200, undefined, swap],
			[{ range: "bytes=1-3", "if-range": '"old"' }, 200, undefined, swap],
		];

		for (const [headers, status, opts, audio] of cases) {
			const ctx = makeCtx(headers, { etag: "e1", uploaded, ...opts }, audio);
			const res = await (opts?.method === "HEAD" ? HEAD : GET)(ctx);
			expect(res.status).toBe(status);
			expect(res.headers.get("last-modified")).toBe(t0);
			expect(res.headers.get("cache-control")).toBe(
				"public, max-age=3600, s-maxage=3600",
			);

			if (status === 304) {
				expect(res.headers.get("content-length")).toBeNull();
				expect(ctx.locals.runtime.env.AUDIO.get).not.toHaveBeenCalled();
			} else if (opts?.method !== "HEAD") {
				const len = audio ? 7 : status === 206 ? 3 : 5;
				expect((await res.bytes()).length).toBe(len);
				expect(res.headers.get("etag")).toBe(
					audio ? '"v2"' : (opts?.etag ?? '"e1"'),
				);
				expect(res.headers.get("x-content-type-options")).toBe("nosniff");
				expect(res.headers.get("content-disposition")).toBe("inline");

				if (status !== 206) expect(res.headers.get("content-range")).toBeNull();
			}
		}
	});

	it("falls back to fresh 200 on ranged precondition mismatch and 404 on vanish", async () => {
		const v2 = makeR2(new Uint8Array(7), { etag: "v2", uploaded });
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
			const res = await GET(makeCtx(rangeHeaders, undefined, race));
			expect(res.status).toBe(200);
			expect((await res.bytes()).length).toBe(7);
			expect(res.headers.get("etag")).toBe('"v2"');
			expect(res.headers.get("content-range")).toBeNull();
		}

		for (const audio of [gone, doubleVanish]) {
			expect(
				(await GET(makeCtx({ range: "bytes=1-3" }, undefined, audio))).status,
			).toBe(404);
		}
	});
});
