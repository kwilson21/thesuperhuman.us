// @ts-check
import { defineConfig } from "astro/config";
import cloudflare from "@astrojs/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import sitemap from "@astrojs/sitemap";
import { clientBundleManifest } from "./scripts/client-bundle-manifest.mjs";
import {
	publicReleasePages,
	shouldIncludeSitemapPage,
} from "./scripts/sitemap-pages.mjs";

/** @type {{ enabled: boolean; configPath?: string }} */
const platformProxy = { enabled: true };

if (process.env.MUSIC_PREVIEW_CONFIG)
	platformProxy.configPath = process.env.MUSIC_PREVIEW_CONFIG;

export default defineConfig({
	site: "https://thesuperhuman.us",
	devToolbar: { enabled: false },
	output: "static",
	// middleware.ts retains form-origin protection, with a narrow OAuth token exception.
	security: { checkOrigin: false },
	adapter: cloudflare({
		imageService: "compile",
		platformProxy,
		// Astro's own request handler, plus the daily scheduled market refresh (docs/plans/2026-11-market-refresh.md).
		workerEntryPoint: { path: "src/worker.ts" },
	}),
	integrations: [
		sitemap({
			customPages: publicReleasePages(
				new URL("./src/content/releases/", import.meta.url),
				"https://thesuperhuman.us",
			),
			filter: shouldIncludeSitemapPage,
			serialize: (item) => {
				const url = new URL(item.url);

				if (url.pathname !== "/")
					url.pathname = url.pathname.replace(/\/$/, "");

				return { ...item, url: url.href };
			},
		}),
	],
	vite: {
		plugins: [tailwindcss(), clientBundleManifest()],
		build: {
			// Emit every script chunk as an external /_astro/*.js file so enforced CSP (`script-src 'self'`) never blocks Astro-inlined module scripts.
			assetsInlineLimit: (filePath) =>
				filePath.endsWith(".js") ? false : undefined,
		},
		server: {
			allowedHosts: [
				"thesuperhuman.us",
				"www.thesuperhuman.us",
				"audio.thesuperhuman.us",
			],
		},
	},
});
