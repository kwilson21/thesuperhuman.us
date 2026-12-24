import rendered from "../data/og-media.json";

/**
 * Link-preview scenes: each is a looping silent video whose first frame is also the page's
 * og:image. scripts/og-video/render.mjs renders scripts/og-video/scenes/<scene>.html into
 * public/og/ and records the hashed file names in src/data/og-media.json.
 *
 * `routes` lists canonical paths. A path ending in `/*` covers every page below it, but a page
 * that passes its own ogImage (a music release's artwork) keeps that image instead.
 * `alt` describes the poster frame.
 */
export const OG_SCENES = {
	home: {
		routes: ["/"],
		alt: "Kazon Wilson’s name in large serif type, the line “Senior software engineer. I build and own production software end to end.”, and links for Tally, Kaillera Next, and an instant Resume beside a calm desk illustration on warm paper.",
	},
	about: {
		routes: ["/about"],
		alt: "About: “A little more about me.” above “I enjoy owning systems end to end and building useful products cleanly.” and a note on music at audio.thesuperhuman.us, beside an illustrated pale terrain with a terracotta path.",
	},
	work: {
		routes: ["/work"],
		alt: "Work: “Senior software engineer. I build and own production software end to end.” and “7+ years across Lyft, Sure, Axuall, Scotch, and Skupos.”, above a Lyft panel reading 5,000 to 100,000+ rows per batch, drawn as twenty terracotta cells and labelled owner-reported batch capacity.",
	},
	projects: {
		routes: ["/projects"],
		alt: "Projects: “Selected products.” with framed previews of Tally (In development · public demo) and Kaillera Next (In development · playable demo build).",
	},
	"project-tally": {
		routes: ["/projects/tally"],
		alt: "Tally: “Review your transactions, set monthly budgets and see how much remains to spend.” beside Tally’s isolated public demo home screen with numbered pointers showing product clarity, deterministic numbers, and human-in-the-loop AI boundaries.",
	},
	"project-kaillera-next": {
		routes: ["/projects/kaillera-next"],
		alt: "Kaillera Next: “Open a link and play supported N64 games with friends, nothing to install.” covering lockstep and video streaming, phone controls, and player-first diagnostics beside the landing page and a rollback frame diagram.",
	},
	"writing-ai-gives-you-speed": {
		routes: ["/writing/ai-gives-you-speed"],
		alt: "“AI Gives You Speed. Engineering Gives It Direction.” above an illustration of course correction: without checkpoints a dashed path drifts away from the intended outcome; with checkpoints a terracotta path passes three checkpoints and reaches it.",
	},
	audio: {
		routes: ["/audio", "/audio/"],
		alt: "Audio: “Mixing and mastering.” and “From $150 per song for two-track vocal mixing.” with a Start your song button, beside black and bronze headphones above line icons for mixing, mastering, production and recording.",
	},
	"audio-portfolio": {
		routes: ["/audio/portfolio", "/portfolio"],
		alt: "Audio portfolio: “Hear the difference.” and “Switch versions. Keep your place.” beside the Old News cover, with an A and B switch set to the master above the mix and master waveforms of the song, played to the same point.",
	},
	"audio-releases": {
		routes: ["/audio/releases", "/releases"],
		alt: "Releases: “Music by Kazon.” over a sepia drawing of a city skyline, bridge and river at sunset, with the Old News single cover beside its title, “Prod. Lexi Banks” and a play button.",
	},
	"audio-services": {
		routes: ["/audio/services", "/services"],
		alt: "Audio services: “Your song. My full attention.” and “We agree on the work and price before you book.” beside a price sheet: two-track vocal mixing from $150, mastering from $75, and a two-track vocal mix plus master from $200.",
	},
	"audio-start": {
		routes: ["/audio/start", "/start"],
		alt: "Start your song, step 1 of 3: Service, Song & direction, Review. “What does your song need?” over “I’ll review your files before you book.” with two-track vocal mixing from $150 selected, a Continue button and “No payment now.”",
	},
	"music-old-news": {
		routes: ["/music/old-news"],
		alt: "Old News: a newspaper masthead with Kazon, the title OLD NEWS and “Prod. Lexi Banks · single”, above the release art of a folded newspaper headed Kazon by a river and city skyline at sunset, with a play button to watch the lyric video.",
	},
	privacy: {
		routes: ["/privacy"],
		alt: "Privacy: “The website’s page code does not include advertising trackers.” with five-minute form rate-limit retention, instant Resume PDF delivery from Cloudflare KV at /resume.pdf, and the retired public brief AI wizard.",
	},
	"not-found": {
		routes: [],
		alt: "404: “This page isn’t here.” and “The link may have changed.” with a Back to home button and /projects link, beside a terracotta sun risen over a horizon line, with three short strokes of water below it.",
	},
} satisfies Record<string, { routes: string[]; alt: string }>;

export type OgScene = keyof typeof OG_SCENES;

/** Pages with no scene of their own and no image of their own use this one. */
export const DEFAULT_OG_SCENE: OgScene = "home";

export interface OgMedia {
	image: string;
	alt: string;
	width: number;
	height: number;
	video: string;
}

interface Rendered {
	image: string;
	video: string;
	width: number;
	height: number;
}

const renderedScenes: Record<string, Rendered | undefined> = rendered;

/** The scene for a canonical path: an exact route, otherwise the longest matching `/*` family. */
export function ogSceneFor(
	pathname: string,
	table: Record<string, { routes: readonly string[] }> = OG_SCENES,
	hostname?: string,
): { scene: OgScene; exact: boolean } | null {
	if (
		hostname?.split(":")[0].toLowerCase() === "audio.thesuperhuman.us" &&
		pathname === "/" &&
		"audio" in table
	) {
		return { scene: "audio", exact: true };
	}

	if (
		hostname?.split(":")[0].toLowerCase() === "music.thesuperhuman.us" &&
		pathname === "/" &&
		"audio-releases" in table
	) {
		return { scene: "audio-releases", exact: true };
	}

	let family: { scene: OgScene; length: number } | null = null;

	// SAFETY: Object.entries types keys as string; BaseLayout uses the default OG_SCENES table, whose keys are all OgScene, and the only other caller (tests/lib/og-media.test.ts) passes its own table and only compares the returned key as a string.
	for (const [scene, { routes }] of Object.entries(table) as [
		OgScene,
		{ routes: readonly string[] },
	][]) {
		for (const route of routes) {
			if (route === pathname) return { scene, exact: true };

			if (route.endsWith("/*")) {
				const base = route.slice(0, -1);

				if (
					pathname.startsWith(base) &&
					(!family || base.length > family.length)
				)
					family = { scene, length: base.length };
			}
		}
	}

	return family && { scene: family.scene, exact: false };
}

export function ogMedia(scene: OgScene): OgMedia {
	const files = renderedScenes[scene];

	if (!files)
		throw new Error(
			`Link-preview scene ${scene} has not been rendered. Run node scripts/og-video/render.mjs ${scene}.`,
		);

	return {
		image: files.image,
		video: files.video,
		width: files.width,
		height: files.height,
		alt: OG_SCENES[scene].alt,
	};
}

/** The paths of the rendered scenes' videos, read when asked: a route names one of these or none. */
export const renderedVideos = (): string[] =>
	Object.values(renderedScenes).flatMap((files) =>
		files ? [files.video] : [],
	);
