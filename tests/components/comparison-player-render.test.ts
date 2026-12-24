import { afterAll, beforeAll, expect, it } from "vitest";
import type { MusicCatalog, Recording } from "~/lib/music-catalog";
import { bundleAstro } from "../helpers/render-astro";

// The comparison player as the server renders it, before any script runs.

let bundle: Awaited<ReturnType<typeof bundleAstro>>;

beforeAll(async () => {
	bundle = await bundleAstro({
		player: "src/components/audio/ComparisonPlayer.astro",
	});
}, 60_000);

afterAll(() => bundle?.remove());

const example: MusicCatalog["examples"][number] = {
	id: "old-news-mastering",
	recordingId: "old-news-recording",
	visibility: "public",
	service: "mastering",
	summary: "Mastered by Kazon.",
	before: "mix",
	after: "master",
	alignment: { before: 0.05, after: 0 },
	loudness: { before: -12.23, after: -9.73 },
	waveforms: { before: [0.2, 0.6], after: [0.3, 0.7] },
};

const recording: Recording = {
	id: "old-news-recording",
	title: "Old News",
	artist: "Kazon Wilson",
	duration: 160,
	visibility: "public",
	credits: [],
	services: [],
	versions: {
		mix: { key: "music/old-news/mix.mp3", type: "audio/mpeg" },
		master: { key: "music/old-news/master.mp3", type: "audio/mpeg" },
	},
};

it("gives each version of the full player a loudness meter, drawn from its measured loudness", async () => {
	const html = await bundle.render("player", { props: { example, recording } });

	const meters = [
		...html.matchAll(
			/<p class="lane-meter[^"]*"[^>]*style="--meter:([\d.]+)"[^>]*>.*?<span data-lane-meter-value[^>]*>([^<]+)<\/span><\/p>/g,
		),
	];

	expect(meters.map(([, share, line]) => [Number(share), line])).toEqual([
		[(20 - 12.23) / 14, "−12.2 LUFS"],
		[(20 - 9.73) / 14, "−9.7 LUFS"],
	]);
});

it("keeps the compact Home player without meters", async () => {
	const html = await bundle.render("player", {
		props: { example, recording, compact: true },
	});

	expect(html).not.toContain("data-lane-meter");
});

it("honors matchLoudnessByDefault and custom laneLabels while preserving nodownload", async () => {
	const studyExample: MusicCatalog["examples"][number] = {
		id: "study-example",
		recordingId: "study-recording",
		visibility: "public",
		service: "mixing",
		methodology: "full-mix",
		summary: "Study excerpt.",
		before: "unmixed",
		after: "mix",
		matchLoudnessByDefault: true,
		laneLabels: ["Raw dry stems", "Re-mix & master"],
		alignment: { before: 0, after: 0 },
		loudness: { before: -16.85, after: -10.51 },
		waveforms: { before: [0.1, 0.3], after: [0.2, 0.6] },
	};

	const studyRecording: Recording = {
		id: "study-recording",
		title: "Study Track",
		artist: "Original Artist",
		duration: 28,
		visibility: "public",
		credits: [],
		services: ["full-mix"],
		versions: {
			unmixed: { key: "music/study/unmixed.mp3", type: "audio/mpeg" },
			mix: { key: "music/study/mix.mp3", type: "audio/mpeg" },
		},
	};

	const html = await bundle.render("player", {
		props: { example: studyExample, recording: studyRecording },
	});

	expect(html).toMatch(/<h3[^>]*>Raw dry stems<\/h3>/);
	expect(html).toMatch(/<h3[^>]*>Re-mix &amp; master<\/h3>/);
	expect(html).toMatch(
		/data-select-version="before"[^>]*aria-label="Raw dry stems"[^>]*>A <span[^>]*>Raw dry stems<\/span>/,
	);
	expect(html).toMatch(
		/data-select-version="after"[^>]*aria-label="Re-mix &#38; master"[^>]*>B <span[^>]*>Re-mix &amp; master<\/span>/,
	);
	expect(html).toMatch(/<input[^>]*data-match-level[^>]*checked/);
	expect(html.match(/controlslist="nodownload"/g)?.length).toBe(2);

	const meters = [
		...html.matchAll(
			/<p class="lane-meter[^"]*"[^>]*style="--meter:([\d.]+)"[^>]*>.*?<span data-lane-meter-value[^>]*>([^<]+)<\/span><\/p>/g,
		),
	];

	// SSR renders the original export readings so no-JS / no-AudioContext fallback players stay honest;
	// client JS applies matchLoudnessByDefault via drawMeters() once enhanced playback initializes.
	expect(meters.map(([, share, line]) => [Number(share), line])).toEqual([
		[(20 - 16.85) / 14, "−16.9 LUFS"],
		[(20 - 10.51) / 14, "−10.5 LUFS"],
	]);

	// Without loudness measurements, matchLoudnessByDefault safely omits the checkbox and meters.
	const noLoudnessHtml = await bundle.render("player", {
		props: {
			example: { ...studyExample, loudness: undefined },
			recording: studyRecording,
		},
	});

	expect(noLoudnessHtml).not.toContain("data-match-level");
	expect(noLoudnessHtml).not.toContain("data-lane-meter");
});
