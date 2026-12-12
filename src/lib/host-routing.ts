const AUDIO_HOST = "audio.thesuperhuman.us";
const MAIN_HOSTS = new Set(["thesuperhuman.us", "www.thesuperhuman.us"]);

export function isAudioHost(host: string): boolean {
	return host.split(":")[0].toLowerCase() === AUDIO_HOST;
}

/**
 * On the main site hosts, legacy /audio* and /music* page routes permanently
 * redirect to audio.thesuperhuman.us. Media file routes (/audio/file/*,
 * /music/file/*), /api/*, and preview/local hosts stay untouched.
 */
export function mainAudioRedirect(
	host: string,
	pathname: string,
): string | null {
	const hostNoPort = host.split(":")[0].toLowerCase();

	if (!MAIN_HOSTS.has(hostNoPort)) return null;

	if (pathname.startsWith("/api/")) return null;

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

	if (
		pathname === "/music" ||
		(pathname.startsWith("/music/") && !pathname.startsWith("/music/file/"))
	) {
		return `https://${AUDIO_HOST}${pathname}`;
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
	if (!isAudioHost(host)) return null;

	if (pathname.startsWith("/api/")) return null;

	if (pathname === "/music" || pathname.startsWith("/music/")) return null;

	if (pathname === "/audio" || pathname.startsWith("/audio/")) return null;

	if (pathname === "/") return "/audio/";

	return `/audio${pathname}`;
}

/** Main-site links must leave the Audio host; local previews stay local. */
export function mainSitePath(host: string, pathname: string): string {
	return isAudioHost(host) ? `https://thesuperhuman.us${pathname}` : pathname;
}

/** Audio routes are mounted at / on their host and /audio in the main preview. */
export function audioPath(host: string, pathname: string): string {
	if (pathname === "/music" || pathname.startsWith("/music/")) {
		return pathname;
	}

	if (isAudioHost(host)) return pathname;

	return pathname === "/"
		? "/audio/"
		: `/audio${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}
