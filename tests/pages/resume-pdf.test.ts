import { describe, expect, it } from "vitest";
import type { APIContext } from "astro";
import { GET, HEAD } from "~/pages/resume.pdf";
import { double, partial } from "../helpers/doubles";
import type { TestRuntime } from "../helpers/runtime";

function makeContext(files: Record<string, ArrayBuffer> | null) {
	const store =
		files === null
			? undefined
			: double<KVNamespace>({
					// SAFETY: KVNamespace.get has overloads; this test double returns ArrayBuffer | null by key.
					get: (async (key: string) =>
						files[key] ?? null) as KVNamespace["get"],
				});

	return partial<APIContext>({
		locals: partial<APIContext["locals"]>({
			runtime: partial<TestRuntime>({
				env: partial<TestRuntime["env"]>({
					RESUME_STORE: store,
				}),
			}),
		}),
	});
}

describe("GET and HEAD /resume.pdf", () => {
	const samplePdf = new TextEncoder().encode("%PDF-1.4\nsample\n").buffer;
	const fallbackPdf = new TextEncoder().encode("%PDF-1.4\nfallback\n").buffer;

	it("serves pdf:public inline with application/pdf and caching headers", async () => {
		const res = await GET(
			makeContext({ "pdf:public": samplePdf, "pdf:general": fallbackPdf }),
		);

		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/pdf");
		expect(res.headers.get("content-disposition")).toBe(
			'inline; filename="Kazon-Wilson-Resume.pdf"',
		);
		expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await res.text()).toContain("%PDF-1.4\nsample");
	});

	it("falls back to pdf:general when pdf:public is missing", async () => {
		const res = await GET(makeContext({ "pdf:general": fallbackPdf }));
		expect(res.status).toBe(200);
		expect(await res.text()).toContain("%PDF-1.4\nfallback");
	});

	it("returns headers with empty body on HEAD", async () => {
		const res = await HEAD(makeContext({ "pdf:public": samplePdf }));
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/pdf");
		expect(await res.text()).toBe("");
	});

	it("returns 404 when neither KV binding nor PDF entry exists", async () => {
		const noBinding = await GET(makeContext(null));
		expect(noBinding.status).toBe(404);
		expect(noBinding.headers.get("cache-control")).toBe("no-store");

		const emptyStore = await GET(makeContext({}));
		expect(emptyStore.status).toBe(404);
	});
});
