import { describe, expect, it } from "vitest";
import { validateCatalog, visibleCatalog } from "~/lib/music-catalog";

const recording = {
	id: "old-news-recording",
	title: "Old News",
	artist: "Kazon",
	duration: 160,
	visibility: "draft",
	credits: [],
	versions: {
		master: {
			key: "music/old-news-recording/master-abcd1234.mp3",
			type: "audio/mpeg",
		},
	},
};

const single = {
	id: "old-news-single",
	slug: "old-news",
	title: "Old News",
	artist: "Kazon",
	type: "single",
	status: "preview",
	visibility: "draft",
	artwork: "/music/old-news.webp",
	tracks: ["old-news-recording"],
};

describe("music catalog", () => {
	it("allows a same-title album to reference the same recording with a different URL", () => {
		const catalog = validateCatalog({
			recordings: [recording],
			releases: [
				single,
				{
					...single,
					id: "old-news-album",
					slug: "old-news-album",
					type: "album",
				},
			],
			examples: [],
		});

		expect(catalog.releases.map((r) => r.slug)).toEqual([
			"old-news",
			"old-news-album",
		]);
	});
	it("rejects URL collisions and missing recording references", () => {
		expect(() =>
			validateCatalog({
				recordings: [recording],
				releases: [single, { ...single, id: "other" }],
				examples: [],
			}),
		).toThrow(/slug/);
		expect(() =>
			validateCatalog({ recordings: [], releases: [single], examples: [] }),
		).toThrow(/recording/);
	});
	it("hides drafts and rejects unsafe media paths", () => {
		const c = validateCatalog({
			recordings: [recording],
			releases: [single],
			examples: [],
		});

		expect(visibleCatalog(c, false).releases).toHaveLength(0);
		expect(visibleCatalog(c, true).releases).toHaveLength(1);
		expect(() =>
			validateCatalog({
				recordings: [
					{
						...recording,
						versions: {
							master: { key: "../private.json", type: "audio/mpeg" },
						},
					},
				],
				releases: [single],
				examples: [],
			}),
		).toThrow();
		expect(() =>
			validateCatalog({
				recordings: [
					{ ...recording, youtubeUrl: "https://youtu.be/not-an-id" },
				],
				releases: [single],
				examples: [],
			}),
		).toThrow();
		expect(() =>
			validateCatalog({
				recordings: [
					{ ...recording, soundcloudUrl: "https://soundcloud.com/" },
				],
				releases: [single],
				examples: [],
			}),
		).toThrow();
	});
});

it("supports mix-only portfolio work with explicit methodology and credited roles", () => {
	const mixOnly = {
		...recording,
		services: ["full-mix"],
		versions: {
			mix: recording.versions.master,
			unmixed: recording.versions.master,
		},
	};

	const example = {
		id: "full-mix-demo",
		recordingId: mixOnly.id,
		visibility: "draft",
		service: "mixing",
		methodology: "full-mix",
		summary: "Full mix",
		before: "unmixed",
		after: "mix",
	};

	expect(
		validateCatalog({
			recordings: [mixOnly],
			releases: [],
			examples: [example],
		}).examples[0].alignment,
	).toEqual({ before: 0, after: 0 });
	expect(() =>
		validateCatalog({
			recordings: [mixOnly],
			releases: [],
			examples: [{ ...example, methodology: "mastering" }],
		}),
	).toThrow();
	expect(() =>
		validateCatalog({
			recordings: [mixOnly],
			releases: [],
			examples: [{ ...example, methodology: "two-track-vocals" }],
		}),
	).toThrow();
});

it("rejects invalid comparison pairs and waveform amplitudes", () => {
	const track = {
		...recording,
		versions: {
			master: recording.versions.master,
			mix: recording.versions.master,
		},
	};

	const example = {
		id: "mastering-demo",
		recordingId: track.id,
		visibility: "draft",
		service: "mastering",
		summary: "Mastering",
		before: "mix",
		after: "master",
	};

	expect(() =>
		validateCatalog({
			recordings: [track],
			releases: [],
			examples: [{ ...example, after: "mix" }],
		}),
	).toThrow();
	expect(() =>
		validateCatalog({
			recordings: [track],
			releases: [],
			examples: [{ ...example, waveforms: { before: [2], after: [1] } }],
		}),
	).toThrow();
});

it.each([
	["master", "mp4", "video/mp4"],
	["mix", "mp4", "audio/mpeg"],
	["unmixed", "mp3", "video/mp4"],
	["video", "mp3", "audio/mpeg"],
	["video", "mp4", "audio/mpeg"],
	["master", "mp3", "video/mp4"],
])("rejects a %s slot with .%s and %s", (slot, suffix, type) => {
	const track = {
		...recording,
		versions: {
			...recording.versions,
			[slot]: { key: `music/song/export.${suffix}`, type },
		},
	};

	expect(() =>
		validateCatalog({ recordings: [track], releases: [], examples: [] }),
	).toThrow();
});

it.each([null, "text", 42, []])(
	"refuses a catalog that is not an object (%j)",
	(input) => {
		expect(() => validateCatalog(input)).toThrow();
	},
);

it("supports optional study metadata, lane labels, and default loudness matching", () => {
	const track = {
		...recording,
		id: "study-recording",
		services: ["full-mix"],
		versions: {
			unmixed: {
				key: "music/study-recording/unmixed-abcd1234.mp3",
				type: "audio/mpeg",
			},
			mix: {
				key: "music/study-recording/mix-efgh5678.mp3",
				type: "audio/mpeg",
			},
		},
	};

	const example = {
		id: "study-example",
		recordingId: track.id,
		visibility: "draft",
		service: "mixing",
		methodology: "full-mix",
		summary: "Study excerpt",
		before: "unmixed",
		after: "mix",
		matchLoudnessByDefault: true,
		laneLabels: ["Raw dry stems", "Re-mix & master"],
		study: {
			badge: "Unofficial Practice Study",
			disclaimer: "Not the official release.",
			artistName: "Original Artist",
			artistBioUrl: "https://example.com/artist",
			officialReleaseUrl: "https://example.com/release",
			officialReleaseLabel: "Listen to Official Release",
		},
	};

	const validated = validateCatalog({
		recordings: [track],
		releases: [],
		examples: [example],
	});

	expect(validated.examples[0].matchLoudnessByDefault).toBe(true);
	expect(validated.examples[0].laneLabels).toEqual([
		"Raw dry stems",
		"Re-mix & master",
	]);
	expect(validated.examples[0].study?.artistName).toBe("Original Artist");

	expect(() =>
		validateCatalog({
			recordings: [track],
			releases: [],
			examples: [
				{
					...example,
					study: { ...example.study, officialReleaseUrl: "not-a-url" },
				},
			],
		}),
	).toThrow();

	for (const unsafe of [
		"javascript:alert(1)",
		"data:text/html,hi",
		"http://example.com/release",
	]) {
		expect(() =>
			validateCatalog({
				recordings: [track],
				releases: [],
				examples: [
					{
						...example,
						study: { ...example.study, officialReleaseUrl: unsafe },
					},
				],
			}),
		).toThrow();
		expect(() =>
			validateCatalog({
				recordings: [track],
				releases: [],
				examples: [
					{
						...example,
						study: { ...example.study, artistBioUrl: unsafe },
					},
				],
			}),
		).toThrow();
	}

	expect(() =>
		validateCatalog({
			recordings: [track],
			releases: [],
			examples: [{ ...example, laneLabels: ["   ", "Valid"] }],
		}),
	).toThrow();
});

it("orders non-study examples ahead of study examples deterministically by id", () => {
	const original = {
		...recording,
		id: "own-track",
		visibility: "public",
		services: ["mastering"],
		versions: {
			mix: recording.versions.master,
			master: recording.versions.master,
		},
	};

	const studyTrack = {
		...recording,
		id: "study-track",
		visibility: "public",
		services: ["full-mix"],
		versions: {
			unmixed: recording.versions.master,
			mix: recording.versions.master,
		},
	};

	const catalog = validateCatalog({
		recordings: [original, studyTrack],
		releases: [],
		examples: [
			{
				id: "alpha-study",
				recordingId: studyTrack.id,
				visibility: "public",
				service: "mixing",
				methodology: "full-mix",
				summary: "Study excerpt",
				before: "unmixed",
				after: "mix",
				study: {
					badge: "Unofficial Study · 60s Excerpt",
					disclaimer: "Personal practice study.",
					artistName: "Artist",
					officialReleaseUrl: "https://example.com/release",
					officialReleaseLabel: "Listen to Official Release",
				},
			},
			{
				id: "zeta-original",
				recordingId: original.id,
				visibility: "public",
				service: "mastering",
				summary: "Original track B",
				before: "mix",
				after: "master",
			},
			{
				id: "beta-original",
				recordingId: original.id,
				visibility: "public",
				service: "mastering",
				summary: "Original track A",
				before: "mix",
				after: "master",
			},
		],
	});

	expect(
		visibleCatalog(catalog, false).examples.map((item) => item.id),
	).toEqual(["beta-original", "zeta-original", "alpha-study"]);
});
