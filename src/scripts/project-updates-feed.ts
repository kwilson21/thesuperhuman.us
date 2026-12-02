import { feedChange } from "~/lib/project-story";
import type { ProjectFeed } from "~/lib/publication/read";

const BASE_POLL_MS = 15000;
const MAX_POLL_MS = 120000;

export function setupProjectUpdatesFeed() {
	document
		.querySelectorAll<HTMLElement>("[data-project-updates]")
		.forEach((root) => {
			// SAFETY: data-snapshot is JSON.stringify(feed) from src/components/ProjectUpdates.astro (line 97) when notices show. When the attribute is absent, the "null" fallback parses to null, which the type allows.
			let previous = JSON.parse(
				root.dataset.snapshot || "null",
			) as ProjectFeed | null;

			let cleared = false;
			let stopped = false;
			let delayMs = BASE_POLL_MS;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const notice = root.querySelector<HTMLElement>("[data-notice]")!;

			function clearTimer() {
				if (timer !== undefined) {
					clearTimeout(timer);
					timer = undefined;
				}
			}

			function schedule(ms = delayMs) {
				clearTimer();

				if (stopped || document.hidden) return;
				timer = setTimeout(() => {
					timer = undefined;
					void poll();
				}, ms);
			}

			function clearPublished() {
				if (cleared) return;
				const content = root.querySelector("[data-update-content]")!;

				const curated = root.querySelector<HTMLTemplateElement>(
					"[data-curated-fallback]",
				);

				// The fallback is an expanded, script-free reading view of repository-owned work.
				content.replaceChildren(
					...(curated ? [curated.content.cloneNode(true)] : []),
				);
				delete root.dataset.snapshot;
				cleared = true;
			}

			async function poll() {
				if (stopped || document.hidden) return;

				try {
					const response = await fetch(
						`/api/work-feed?project=${encodeURIComponent(root.dataset.project!)}`,
						{ cache: "no-store", signal: AbortSignal.timeout(10000) },
					);

					if (response.status === 404) {
						clearPublished();
						previous = null;
						stopped = true;
						notice.hidden = false;
						notice.querySelector("span")!.textContent =
							"This project’s published updates have been removed.";

						return;
					}

					if (!response.ok) throw new Error("Feed unavailable");
					// SAFETY: src/pages/api/work-feed.ts answers a successful GET with a ProjectFeed (src/lib/publication/read.ts); its other statuses (404 with { error }, 500, 503) are handled above, and projectId, history and revision are re-checked below before use.
					const next = (await response.json()) as ProjectFeed;

					if (
						next.projectId !== root.dataset.project ||
						!Array.isArray(next.history) ||
						!Number.isSafeInteger(next.revision)
					)
						return;

					delayMs = BASE_POLL_MS;

					const hasContent = next.current !== null || next.history.length > 0;

					const change = previous
						? feedChange(previous, next)
						: hasContent
							? "new"
							: "none";

					if (change === "replace") {
						clearPublished();
						stopped = true;
					}

					if (change === "new" || change === "replace") {
						notice.hidden = false;
						notice.querySelector("span")!.textContent =
							change === "replace"
								? "Published work has been corrected or withdrawn. The earlier version has been cleared."
								: "New project updates are ready when you are.";
					}
				} catch {
					delayMs = Math.min(delayMs * 2, MAX_POLL_MS);
					notice.hidden = false;
					notice.querySelector("span")!.textContent =
						cleared || !previous
							? "Live updates are temporarily unavailable."
							: "Live updates are unavailable. Showing the last loaded version.";
				} finally {
					schedule();
				}
			}

			const onVisibility = () => {
				if (document.hidden) clearTimer();
				else schedule(BASE_POLL_MS);
			};

			document.addEventListener("visibilitychange", onVisibility);
			window.addEventListener(
				"pagehide",
				() => {
					stopped = true;
					clearTimer();
					document.removeEventListener("visibilitychange", onVisibility);
				},
				{ once: true },
			);

			schedule(BASE_POLL_MS);
		});
}
