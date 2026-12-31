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

function makeR2(
	body = new Uint8Array([1, 2, 3, 4, 5]),
	size = 5,
	meta: { etag?: string; uploaded?: Date } = {},
) {
	return double<R2Bucket>({
		head: vi.fn(async (_key: string) => partial<R2Object>({ size, ...meta })),
		get: vi.fn(async (_key: string, opts?: R2GetOptions) => {
			const range = byteRange(opts?.range);

			if (range) {
				const slice = body.slice(range.offset, range.offset + range.length);

				return partial<R2ObjectBody>({
					body: bytesStream(slice),
					size,
					range,
					...meta,
				});
			}

			return partial<R2ObjectBody>({
				body: bytesStream(body),
				size,
				...meta,
			});
		}),
	});
}

type CtxOpts = RequestInit & { etag?: string; uploaded?: Date };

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
	const prev = "Fri, 13 Nov 2026 11:59:59 GMT";
	const next = "Fri, 13 Nov 2026 12:00:01 GMT";
	const later = "Sat, 14 Nov 2026 00:00:00 GMT";

	const req = (headers: HeadersInit, method = "GET", etag = "e1") =>
		makeContext("slow-burn", undefined, { method, headers, etag, uploaded });

	it.each([
		["GET INM strong", "GET", '"e1"', "", "", 304],
		["HEAD INM strong", "HEAD", '"e1"', "", "", 304],
		["GET INM weak", "GET", 'W/"e1"', "", "", 304],
		["GET INM list", "GET", '"a,b", W/"e1"', "", "", 304],
		["GET INM star", "GET", "*", "", "", 304],
		["GET INM beats Range", "GET", '"e1"', "", "bytes=0-1", 304],
		["GET INM beats IMS", "GET", '"x"', later, "", 200],
		["HEAD INM beats IMS", "HEAD", '"x"', later, "", 200],
		["GET IMS sub-sec", "GET", "", t0, "", 304],
		["HEAD IMS newer", "HEAD", "", later, "", 304],
		["GET IMS older", "GET", "", prev, "", 200],
		["GET IMS bad date", "GET", "", "Sun, 30 Feb 2020 00:00:00 GMT", "", 200],
		["GET IMS non-date", "GET", "", "2026", "", 200],
	] as const)("handles %s", async (_l, method, inm, ims, range, status) => {
		const raw = { "if-none-match": inm, "if-modified-since": ims, range };
		const pairs = Object.entries(raw).filter(([, v]) => v);
		const ctx = req(pairs, method);
		const res = await (method === "HEAD" ? HEAD : GET)(ctx);
		expect(res.status).toBe(status);
		expect(res.headers.get("etag")).toBe('"e1"');
		expect(res.headers.get("last-modified")).toBe(t0);

		if (status === 304) {
			expect(res.headers.get("cache-control")).toContain("max-age=3600");
			expect(res.headers.get("content-length")).toBeNull();
			expect(ctx.locals.runtime.env.AUDIO.get).not.toHaveBeenCalled();
		}
	});

	it.each([
		["strong ETag match", '"e1"', "bytes=1-3", "e1", 206, 3],
		["mismatched ETag", '"x"', "bytes=1-3", "e1", 200, 5],
		["mismatch ignores OOB", '"x"', "bytes=99-100", "e1", 200, 5],
		["weak client ETag", 'W/"e1"', "bytes=1-3", "e1", 200, 5],
		["weak server ETag", '"e1"', "bytes=1-3", 'W/"e1"', 200, 5],
		["exact Last-Modified", t0, "bytes=1-3", "e1", 206, 3],
		["newer date -> 200", next, "bytes=1-3", "e1", 200, 5],
		["older date -> 200", prev, "bytes=1-3", "e1", 200, 5],
		["wildcard -> 200", "*", "bytes=1-3", "e1", 200, 5],
	] as const)("If-Range %s", async (_l, ifRange, range, tag, status, len) => {
		const res = await GET(req({ range, "if-range": ifRange }, "GET", tag));
		expect(res.status).toBe(status);
		expect(res.headers.get("last-modified")).toBe(t0);
		expect(res.headers.get("content-length")).toBe(String(len));
		expect(new Uint8Array(await res.arrayBuffer())).toHaveLength(len);
	});
});
