import { describe, expect, it } from "vitest";
import type { APIContext } from "astro";
import { POST as boardPost } from "~/pages/api/software/brief/board";
import { POST as passPost } from "~/pages/api/software/brief/pass";
import { POST as suggestPost } from "~/pages/api/software/brief/suggest";
import { partial } from "../helpers/doubles";
import { readJson } from "../helpers/json";

function makeContext(path: string, origin = "https://thesuperhuman.us") {
	return partial<APIContext>({
		request: new Request(`https://thesuperhuman.us${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin,
			},
			body: JSON.stringify({}),
		}),
	});
}

describe("retired /api/software/brief/* endpoints", () => {
	it.each([
		["/api/software/brief/board", boardPost],
		["/api/software/brief/suggest", suggestPost],
		["/api/software/brief/pass", passPost],
	] as const)(
		"%s returns 410 Gone directing callers to /contact",
		async (path, handler) => {
			const res = await handler(makeContext(path));
			expect(res.status).toBe(410);
			expect(res.headers.get("cache-control")).toBe("private, no-store");
			const json = await readJson<{ ok: boolean; error: string }>(res);
			expect(json.ok).toBe(false);
			expect(json.error).toContain("/contact");
		},
	);
});
