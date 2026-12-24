import { describe, it, expect } from "vitest";
import {
	audioPath,
	isAudioHost,
	isMusicHost,
	mainAudioRedirect,
	mainSitePath,
	musicPath,
	rewritePathForHost,
} from "~/lib/host-routing";

describe("rewritePathForHost", () => {
	it("returns null for the software host", () => {
		expect(rewritePathForHost("thesuperhuman.us", "/")).toBeNull();
		expect(rewritePathForHost("thesuperhuman.us", "/about")).toBeNull();
		expect(rewritePathForHost("www.thesuperhuman.us", "/")).toBeNull();
	});

	it("prepends /audio for the audio host root and studio pages", () => {
		expect(rewritePathForHost("audio.thesuperhuman.us", "/")).toBe("/audio/");
		expect(rewritePathForHost("audio.thesuperhuman.us", "/about")).toBe(
			"/audio/about",
		);
		expect(
			rewritePathForHost("audio.thesuperhuman.us", "/file/slow-burn"),
		).toBe("/audio/file/slow-burn");
	});

	it("rewrites only root to /audio/releases for the music host", () => {
		expect(rewritePathForHost("music.thesuperhuman.us", "/")).toBe(
			"/audio/releases",
		);
		expect(
			rewritePathForHost("music.thesuperhuman.us", "/music/old-news"),
		).toBeNull();
		expect(
			rewritePathForHost("music.thesuperhuman.us", "/music/file/id/master"),
		).toBeNull();
		expect(
			rewritePathForHost("music.thesuperhuman.us", "/api/music-event"),
		).toBeNull();
	});

	it("does not rewrite API paths or already-prefixed paths on audio host", () => {
		expect(
			rewritePathForHost("audio.thesuperhuman.us", "/api/contact"),
		).toBeNull();
		expect(
			rewritePathForHost("audio.thesuperhuman.us", "/api/audio-inquiry"),
		).toBeNull();
		expect(rewritePathForHost("audio.thesuperhuman.us", "/audio/")).toBeNull();
		expect(
			rewritePathForHost("audio.thesuperhuman.us", "/audio/about"),
		).toBeNull();
	});

	it("strips ports and matches hosts case-insensitively", () => {
		expect(rewritePathForHost("audio.thesuperhuman.us:443", "/")).toBe(
			"/audio/",
		);
		expect(rewritePathForHost("AUDIO.thesuperhuman.us", "/")).toBe("/audio/");
		expect(rewritePathForHost("MUSIC.thesuperhuman.us:443", "/")).toBe(
			"/audio/releases",
		);
	});

	it("returns null for unknown hosts", () => {
		expect(rewritePathForHost("example.com", "/")).toBeNull();
		expect(rewritePathForHost("localhost:4321", "/")).toBeNull();
	});
});

it("resolves studio, artist, and main paths cleanly across all three subdomains", () => {
	expect(isAudioHost("audio.thesuperhuman.us")).toBe(true);
	expect(isAudioHost("music.thesuperhuman.us")).toBe(false);
	expect(isAudioHost("thesuperhuman.us")).toBe(false);
	expect(isMusicHost("music.thesuperhuman.us")).toBe(true);
	expect(isMusicHost("audio.thesuperhuman.us")).toBe(false);

	expect(mainSitePath("audio.thesuperhuman.us", "/about")).toBe(
		"https://thesuperhuman.us/about",
	);
	expect(mainSitePath("music.thesuperhuman.us", "/privacy")).toBe(
		"https://thesuperhuman.us/privacy",
	);
	expect(mainSitePath("127.0.0.1:4362", "/about")).toBe("/about");

	expect(audioPath("audio.thesuperhuman.us", "/portfolio")).toBe("/portfolio");
	expect(audioPath("music.thesuperhuman.us", "/")).toBe(
		"https://audio.thesuperhuman.us/",
	);
	expect(audioPath("music.thesuperhuman.us", "/portfolio")).toBe(
		"https://audio.thesuperhuman.us/portfolio",
	);
	expect(audioPath("127.0.0.1:4362", "/about")).toBe("/audio/about");
	expect(audioPath("127.0.0.1:4362", "/")).toBe("/audio/");
	expect(audioPath("audio.thesuperhuman.us", "/file/example")).toBe(
		"/file/example",
	);

	expect(musicPath("music.thesuperhuman.us", "/")).toBe("/");
	expect(musicPath("music.thesuperhuman.us", "/releases")).toBe("/");
	expect(musicPath("music.thesuperhuman.us", "/music/old-news")).toBe(
		"/music/old-news",
	);
	expect(musicPath("audio.thesuperhuman.us", "/")).toBe(
		"https://music.thesuperhuman.us/",
	);
	expect(musicPath("audio.thesuperhuman.us", "/music/old-news")).toBe(
		"https://music.thesuperhuman.us/music/old-news",
	);
	expect(musicPath("thesuperhuman.us", "/releases")).toBe(
		"https://music.thesuperhuman.us/",
	);
	expect(musicPath("127.0.0.1:4362", "/")).toBe("/audio/releases");
	expect(musicPath("127.0.0.1:4362", "/music/old-news")).toBe(
		"/music/old-news",
	);
});

it("enforces 1B cross-host isolation redirects without touching media, APIs, or local previews", () => {
	// Main host -> Studio / Artist
	expect(mainAudioRedirect("thesuperhuman.us", "/audio/")).toBe(
		"https://audio.thesuperhuman.us/",
	);
	expect(mainAudioRedirect("www.thesuperhuman.us", "/audio/services")).toBe(
		"https://audio.thesuperhuman.us/services",
	);
	expect(mainAudioRedirect("thesuperhuman.us", "/audio/releases")).toBe(
		"https://music.thesuperhuman.us/",
	);
	expect(mainAudioRedirect("thesuperhuman.us", "/music/old-news")).toBe(
		"https://music.thesuperhuman.us/music/old-news",
	);
	expect(mainAudioRedirect("thesuperhuman.us", "/music/")).toBe(
		"https://music.thesuperhuman.us/",
	);

	// Studio host -> Artist
	expect(mainAudioRedirect("audio.thesuperhuman.us", "/releases")).toBe(
		"https://music.thesuperhuman.us/",
	);
	expect(mainAudioRedirect("audio.thesuperhuman.us", "/audio/releases")).toBe(
		"https://music.thesuperhuman.us/",
	);
	expect(mainAudioRedirect("audio.thesuperhuman.us", "/music/old-news")).toBe(
		"https://music.thesuperhuman.us/music/old-news",
	);
	expect(mainAudioRedirect("audio.thesuperhuman.us", "/privacy")).toBe(
		"https://thesuperhuman.us/privacy",
	);
	expect(mainAudioRedirect("audio.thesuperhuman.us", "/privacy/")).toBe(
		"https://thesuperhuman.us/privacy",
	);
	expect(mainAudioRedirect("audio.thesuperhuman.us", "/portfolio")).toBeNull();

	// Artist host -> Studio
	expect(mainAudioRedirect("music.thesuperhuman.us", "/releases")).toBe(
		"https://music.thesuperhuman.us/",
	);
	expect(mainAudioRedirect("music.thesuperhuman.us", "/portfolio")).toBe(
		"https://audio.thesuperhuman.us/portfolio",
	);
	expect(mainAudioRedirect("music.thesuperhuman.us", "/audio/services")).toBe(
		"https://audio.thesuperhuman.us/services",
	);
	expect(mainAudioRedirect("music.thesuperhuman.us", "/start")).toBe(
		"https://audio.thesuperhuman.us/start",
	);
	expect(mainAudioRedirect("music.thesuperhuman.us", "/privacy")).toBe(
		"https://thesuperhuman.us/privacy",
	);
	expect(mainAudioRedirect("music.thesuperhuman.us", "/privacy/")).toBe(
		"https://thesuperhuman.us/privacy",
	);
	expect(
		mainAudioRedirect("music.thesuperhuman.us", "/music/old-news"),
	).toBeNull();

	// Media, APIs, and local hosts untouched
	expect(
		mainAudioRedirect("thesuperhuman.us", "/audio/file/example"),
	).toBeNull();
	expect(
		mainAudioRedirect("audio.thesuperhuman.us", "/music/file/id/master"),
	).toBeNull();
	expect(
		mainAudioRedirect("music.thesuperhuman.us", "/music/file/id/master"),
	).toBeNull();
	expect(mainAudioRedirect("localhost:4321", "/audio/services")).toBeNull();
	expect(mainAudioRedirect("localhost:4321", "/audio/releases")).toBeNull();
});
