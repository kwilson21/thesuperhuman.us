const AUDIO_HOST = "audio.thesuperhuman.us";
const MUSIC_HOST = "music.thesuperhuman.us";
const MAIN_HOSTS = new Set(["thesuperhuman.us", "www.thesuperhuman.us"]);

function hostWithoutPort(host: string): string {
	return host.split(":")[0].toLowerCase();
}

export function isAudioHost(host: string): boolean {
	return hostWithoutPort(host) === AUDIO_HOST;
}

export function isMusicHost(host: string): boolean {
	return hostWithoutPort(host) === MUSIC_HOST;
}

function isArtistReleasePath(pathname: string): boolean {
	return (
		pathname === "/releases" ||
		pathname === "/releases/" ||
		pathname === "/audio/releases" ||
		pathname === "/audio/releases/"
	);
}

function isArtistMusicPath(pathname: string): boolean {
	return (
		pathname === "/music" ||
		(pathname.startsWith("/music/") && !pathname.startsWith("/music/file/"))
	);
}

function isStudioPath(pathname: string): boolean {
	const clean = pathname.replace(/\/$/, "") || "/";

	return (
		clean === "/portfolio" ||
		clean === "/services" ||
		clean === "/start" ||
		clean === "/about" ||
		clean === "/audio" ||
		(clean.startsWith("/audio/") &&
			!clean.startsWith("/audio/file/") &&
			clean !== "/audio/releases")
	);
}

/**
 * Production cross-host isolation redirects (Option 1B):
 * - thesuperhuman.us / www.thesuperhuman.us: studio routes -> audio.thesuperhuman.us, artist routes -> music.thesuperhuman.us
 * - audio.thesuperhuman.us: artist routes (/releases, /music/*) -> music.thesuperhuman.us
 * - music.thesuperhuman.us: studio routes -> audio.thesuperhuman.us, /releases -> /
 * Media file routes (/audio/file/*, /music/file/*), /api/*, and preview/local hosts stay untouched.
 */
export function mainAudioRedirect(
	host: string,
	pathname: string,
): string | null {
	const hostNoPort = hostWithoutPort(host);

	if (pathname.startsWith("/api/")) return null;

	if (MAIN_HOSTS.has(hostNoPort)) {
		if (
			isArtistReleasePath(pathname) ||
			pathname === "/music" ||
			pathname === "/music/"
		)
			return `https://${MUSIC_HOST}/`;

		if (isArtistMusicPath(pathname)) return `https://${MUSIC_HOST}${pathname}`;

		if (
			pathname === "/audio" ||
			(pathname.startsWith("/audio/") && !pathname.startsWith("/audio/file/"))
		) {
			const targetPath =
				pathname === "/audio" || pathname === "/audio/"
					? "/"
					: pathname.slice("/audio".length);

			return `https://${AUDIO_HOST}${targetPath}`;
		}

		return null;
	}

	if (hostNoPort === AUDIO_HOST) {
		if (pathname === "/privacy" || pathname === "/privacy/")
			return "https://thesuperhuman.us/privacy";

		if (
			isArtistReleasePath(pathname) ||
			pathname === "/music" ||
			pathname === "/music/"
		)
			return `https://${MUSIC_HOST}/`;

		if (isArtistMusicPath(pathname)) return `https://${MUSIC_HOST}${pathname}`;

		return null;
	}

	if (hostNoPort === MUSIC_HOST) {
		if (pathname === "/privacy" || pathname === "/privacy/")
			return "https://thesuperhuman.us/privacy";

		if (isArtistReleasePath(pathname)) return `https://${MUSIC_HOST}/`;

		if (isStudioPath(pathname)) {
			const targetPath =
				pathname === "/audio" || pathname === "/audio/"
					? "/"
					: pathname.startsWith("/audio/")
						? pathname.slice("/audio".length)
						: pathname;

			return `https://${AUDIO_HOST}${targetPath}`;
		}

		return null;
	}

	return null;
}

/**
 * If the request should be internally rewritten, returns the new pathname.
 * Returns null if no rewrite is required (the original pathname should be used).
 */
export function rewritePathForHost(
	host: string,
	pathname: string,
): string | null {
	if (isMusicHost(host)) {
		if (pathname === "/") return "/audio/releases";

		return null;
	}

	if (!isAudioHost(host)) return null;

	if (pathname.startsWith("/api/")) return null;

	if (pathname === "/music" || pathname.startsWith("/music/")) return null;

	if (pathname === "/audio" || pathname.startsWith("/audio/")) return null;

	if (pathname === "/") return "/audio/";

	return `/audio${pathname}`;
}

/** Main-site links must leave the Audio and Music hosts; local previews stay local. */
export function mainSitePath(host: string, pathname: string): string {
	return isAudioHost(host) || isMusicHost(host)
		? `https://thesuperhuman.us${pathname}`
		: pathname;
}

/** Studio (Audio) routes are mounted at / on audio.thesuperhuman.us and /audio in local preview. */
export function audioPath(host: string, pathname: string): string {
	if (pathname === "/music" || pathname.startsWith("/music/")) {
		return musicPath(host, pathname);
	}

	if (isAudioHost(host)) return pathname;

	if (isMusicHost(host)) {
		return `https://${AUDIO_HOST}${pathname === "/" ? "/" : pathname.startsWith("/") ? pathname : `/${pathname}`}`;
	}

	return pathname === "/"
		? "/audio/"
		: `/audio${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}

/** Artist (Music) routes are mounted at / on music.thesuperhuman.us and /audio/releases in local preview. */
export function musicPath(host: string, pathname: string): string {
	const hostNoPort = hostWithoutPort(host);
	const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;

	if (isMusicHost(host)) {
		return normalized === "/releases" || normalized === "/releases/"
			? "/"
			: normalized;
	}

	if (isAudioHost(host) || MAIN_HOSTS.has(hostNoPort)) {
		return normalized === "/" ||
			normalized === "/releases" ||
			normalized === "/releases/"
			? `https://${MUSIC_HOST}/`
			: `https://${MUSIC_HOST}${normalized}`;
	}

	return normalized === "/" ||
		normalized === "/releases" ||
		normalized === "/releases/"
		? "/audio/releases"
		: normalized;
}
