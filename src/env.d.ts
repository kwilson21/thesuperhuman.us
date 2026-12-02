/// <reference path="../.astro/types.d.ts" />

type Runtime = import("@astrojs/cloudflare").Runtime<Env>;

declare namespace App {
	interface Locals extends Runtime {
		runtime: Runtime["runtime"] & { ctx: ExecutionContext };
		owner?: { email: string };
	}
}

interface Env {
	ASSETS: Fetcher;
	AGREEMENT_RETENTION_BINDING_ID?: string;

	AI?: Ai;
	BRIEF_SUGGEST_RATE_LIMIT?: RateLimit;
	BRIEF_SUGGEST_SITE_LIMIT?: RateLimit;
	SOFTWARE_SUGGESTIONS_ENABLED?: string;
	// "true" shows the living brief's board and lets its route ask Workers AI (docs/plans/2026-11-living-brief.md).
	SOFTWARE_BOARD_ENABLED?: string;
	// Deployment-controlled email origin. Never populated from request headers.
	SITE_ORIGIN?: string;
	MUSIC_DB?: D1Database;
	MUSIC_EVENTS_ENABLED?: string;
	OWNER_ACCESS_TEAM_DOMAIN?: string;
	OWNER_ACCESS_AUD?: string;
	OWNER_EMAIL?: string;
	CLOUDFLARE_ANALYTICS_TOKEN?: string;
	CLOUDFLARE_ZONE_ID?: string;
	STRIPE_PAYMENTS_ENABLED?: string;
	STRIPE_SECRET_KEY?: string;
	STRIPE_WEBHOOK_SECRET?: string;
	AUDIO_CLIENT_PORTAL_ENABLED?: string;
	AUDIO_CLIENT_CODE_KEY?: string;
	PUBLICATION_OWNER_ID?: string;
	OAUTH_KV?: KVNamespace;
	PUBLICATION_GITHUB_CLIENT_ID?: string;
	PUBLICATION_GITHUB_CLIENT_SECRET?: string;
	PUBLICATION_COOKIE_KEY?: string;
	PUBLICATION_DB?: D1Database;
	PUBLICATION_PROJECTS?: string;
	PUBLICATION_TOKEN?: string;
	RESEND_API_KEY: string;
	PUBLIC_TURNSTILE_SITE_KEY?: string;
	TURNSTILE_SECRET_KEY: string;
	// The owner's Tavily key (a dashboard-managed secret): the daily market refresh searches with it, and without it never
	// searches (docs/plans/2026-11-market-refresh.md).
	TAVILY_API_KEY?: string;
	CONTACT_TO_EMAIL: string;
	CONTACT_FROM_EMAIL: string;
	RATE_LIMIT: KVNamespace;
	// KV namespace holding short-lived resume-request approval tokens (req:<id>)
	// and the binary resume PDFs (pdf:general | pdf:dod).
	// Can point at the same physical KV namespace as RATE_LIMIT; key
	// prefixes keep the data isolated.
	RESUME_STORE: KVNamespace;
	AUDIO: R2Bucket;
}

// The options the site's scripts pass to Turnstile's render call.
interface TurnstileOptions {
	sitekey: string;
	appearance?: string;
	"response-field"?: boolean;
	retry?: string;
	"refresh-expired"?: string;
	"before-interactive-callback"?: () => void;
	"error-callback"?: () => void;
	"unsupported-callback"?: () => void;
	callback?: (token: string) => void;
}

// The members of Cloudflare's Turnstile API that the site's scripts call. Not ready(): the pages load api.js with
// async or defer, and Turnstile throws from ready() then.
interface TurnstileApi {
	render(container: HTMLElement, options: TurnstileOptions): string;
	remove(id: string): void;
	reset(): void;
}

interface YoutubePlayer {
	seekTo(seconds: number, allowSeekAhead: boolean): void;
	playVideo(): void;
	pauseVideo(): void;
	getCurrentTime(): number;
	getDuration(): number;
	getPlayerState(): number;
	isMuted(): boolean;
	getVolume(): number;
	getPlaybackRate(): number;
	getIframe(): HTMLIFrameElement;
	destroy?(): void;
}

// The options the site's scripts pass to the YouTube IFrame API constructor.
interface YoutubePlayerOptions {
	videoId?: string;
	host: string;
	playerVars: { playsinline: number; origin: string };
	events: {
		onReady: () => void;
		onStateChange: (event: { data: number }) => void;
		onError: () => void;
	};
}

interface YoutubeAPI {
	Player: new (
		element: HTMLElement,
		options: YoutubePlayerOptions,
	) => YoutubePlayer;
}

// Properties that Cloudflare's Turnstile script and the YouTube IFrame API
// script set on window once they load. Each is absent until then.
interface Window {
	turnstile?: TurnstileApi;
	YT?: YoutubeAPI;
	onYouTubeIframeAPIReady?: () => void;
}

interface ImportMetaEnv {
	readonly PUBLIC_TURNSTILE_SITE_KEY: string;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}
