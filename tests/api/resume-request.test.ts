import { describe, expect, it } from "vitest";
import type { APIContext } from "astro";
import { POST } from "~/pages/api/resume-request";
import { partial } from "../helpers/doubles";
import { readJson } from "../helpers/json";

function makeContext(origin = "https://thesuperhuman.us") {
	return partial<APIContext>({
		request: new Request("https://thesuperhuman.us/api/resume-request", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin,
			},
			body: JSON.stringify({}),
		}),
	});
}

describe("POST /api/resume-request", () => {
	it("returns 410 Gone directing callers to /resume.pdf", async () => {
		const res = await POST(makeContext());
		expect(res.status).toBe(410);
		expect(res.headers.get("cache-control")).toBe("private, no-store");
		const json = await readJson<{ ok: boolean; error: string }>(res);
		expect(json.ok).toBe(false);
		expect(json.error).toContain("/resume.pdf");
	});

	it("returns 403 on disallowed origin", async () => {
		const res = await POST(makeContext("https://evil.example.com"));
		expect(res.status).toBe(403);
	});
});
