import { isAudioHost, isMusicHost, rewritePathForHost } from "./host-routing";

export function publicCanonicalFor(
	url: URL,
	hostHeader: string | null,
): string {
	const host = hostHeader ?? url.host;

	const isArtistRoute =
		isMusicHost(host) ||
		url.pathname === "/audio/releases" ||
		url.pathname === "/audio/releases/" ||
		url.pathname === "/music" ||
		(url.pathname.startsWith("/music/") &&
			!url.pathname.startsWith("/music/file/"));

	if (isArtistRoute) {
		const stripped =
			url.pathname === "/" ||
			url.pathname === "/audio/releases" ||
			url.pathname === "/audio/releases/" ||
			url.pathname === "/music" ||
			url.pathname === "/music/"
				? "/"
				: url.pathname.replace(/\/$/, "");

		return `https://music.thesuperhuman.us${stripped}`;
	}

	const isAudioRoute =
		isAudioHost(host) ||
		url.pathname === "/audio" ||
		url.pathname.startsWith("/audio/");

	if (isAudioRoute) {
		const rewritten = rewritePathForHost(host, url.pathname) ?? url.pathname;

		const stripped =
			rewritten === "/audio" || rewritten === "/audio/"
				? "/"
				: rewritten.startsWith("/audio/")
					? rewritten.slice("/audio".length)
					: rewritten;

		const canonicalPath = stripped === "/" ? "/" : stripped.replace(/\/$/, "");

		return `https://audio.thesuperhuman.us${canonicalPath}`;
	}

	const canonicalPath =
		url.pathname === "/" ? "/" : url.pathname.replace(/\/$/, "");

	return `https://thesuperhuman.us${canonicalPath}`;
}
