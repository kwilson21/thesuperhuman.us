import { describe, it, expect } from "vitest";
import { publicCanonicalFor } from "~/lib/canonical";

describe("publicCanonicalFor", () => {
	it("returns the software host for non-audio requests", () => {
		const url = new URL("https://thesuperhuman.us/about");
		expect(publicCanonicalFor(url, "thesuperhuman.us")).toBe(
			"https://thesuperhuman.us/about",
		);
	});

	it("treats www as the software host", () => {
		const url = new URL("https://www.thesuperhuman.us/about");
		expect(publicCanonicalFor(url, "www.thesuperhuman.us")).toBe(
			"https://thesuperhuman.us/about",
		);
	});

	it("uses the standalone Audio canonical for the alternate host", () => {
		const url = new URL("https://audio.thesuperhuman.us/audio/services");
		expect(publicCanonicalFor(url, "audio.thesuperhuman.us")).toBe(
			"https://audio.thesuperhuman.us/services",
		);
	});

	it("keeps the standalone Audio root for the alternate host root", () => {
		const url = new URL("https://audio.thesuperhuman.us/audio/");
		expect(publicCanonicalFor(url, "audio.thesuperhuman.us")).toBe(
			"https://audio.thesuperhuman.us/",
		);
	});

	it("handles a hostHeader with port", () => {
		const url = new URL("https://audio.thesuperhuman.us/audio/services");
		expect(publicCanonicalFor(url, "audio.thesuperhuman.us:443")).toBe(
			"https://audio.thesuperhuman.us/services",
		);
	});

	it("falls back to url.host when hostHeader is null", () => {
		const url = new URL("https://audio.thesuperhuman.us/audio/services");
		expect(publicCanonicalFor(url, null)).toBe(
			"https://audio.thesuperhuman.us/services",
		);
	});

	it("omits tracking query strings from canonical URLs", () => {
		const url = new URL("https://audio.thesuperhuman.us/audio/services?x=1");
		expect(publicCanonicalFor(url, "audio.thesuperhuman.us")).toBe(
			"https://audio.thesuperhuman.us/services",
		);
	});
});

it("canonicalizes unrewritten subdomain entry points cleanly", () => {
	expect(
		publicCanonicalFor(new URL("https://audio.thesuperhuman.us/"), null),
	).toBe("https://audio.thesuperhuman.us/");
	expect(
		publicCanonicalFor(
			new URL("https://audio.thesuperhuman.us/services?ref=card"),
			null,
		),
	).toBe("https://audio.thesuperhuman.us/services");
	expect(
		publicCanonicalFor(new URL("https://music.thesuperhuman.us/"), null),
	).toBe("https://music.thesuperhuman.us/");
	expect(
		publicCanonicalFor(
			new URL("https://thesuperhuman.us/audio/releases?ref=nav"),
			null,
		),
	).toBe("https://music.thesuperhuman.us/");
	expect(
		publicCanonicalFor(
			new URL("https://thesuperhuman.us/music/old-news?ref=share"),
			null,
		),
	).toBe("https://music.thesuperhuman.us/music/old-news");
});

it("uses the same canonical for trailing-slash page aliases", () => {
	expect(
		publicCanonicalFor(
			new URL("https://thesuperhuman.us/about/?utm_source=test"),
			null,
		),
	).toBe("https://thesuperhuman.us/about");
	expect(publicCanonicalFor(new URL("https://thesuperhuman.us/"), null)).toBe(
		"https://thesuperhuman.us/",
	);
});
