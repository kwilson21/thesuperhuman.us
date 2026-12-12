import { readdirSync, readFileSync } from "node:fs";

const PUBLIC_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function publicReleasePages(releasesDirectory, site) {
	return readdirSync(releasesDirectory, { withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
		.sort((a, b) => a.name.localeCompare(b.name))
		.flatMap((entry) => {
			try {
				const release = JSON.parse(
					readFileSync(
						new URL(
							entry.name,
							new URL(
								`${releasesDirectory.toString().replace(/\/$/, "")}/`,
								"file:///",
							),
						),
						"utf8",
					),
				);

				if (
					release.visibility !== "public" ||
					typeof release.slug !== "string" ||
					!PUBLIC_SLUG.test(release.slug)
				)
					return [];

				return [new URL(`/music/${release.slug}`, site).href];
			} catch {
				return [];
			}
		});
}

// Private and per-recipient areas. src/middleware.ts marks each of them noindex.
const PRIVATE_SECTIONS = ["/owner", "/studio", "/offer", "/agreements"];

// Legacy/redirected sections and audio subdomain routes excluded from the main-site sitemap.
const EXCLUDED_SECTIONS = ["/building", "/audio", "/music"];

const EXCLUDED_EXACT = new Set([
	"/services",
	"/services.html",
	"/software/start",
	"/writing",
]);

export function shouldIncludeSitemapPage(page) {
	const pathname = new URL(page).pathname.replace(/\/$/, "") || "/";

	if (EXCLUDED_EXACT.has(pathname)) return false;

	return (
		!pathname.startsWith("/api/") &&
		!PRIVATE_SECTIONS.some(
			(section) => pathname === section || pathname.startsWith(`${section}/`),
		) &&
		!EXCLUDED_SECTIONS.some(
			(section) => pathname === section || pathname.startsWith(`${section}/`),
		)
	);
}
