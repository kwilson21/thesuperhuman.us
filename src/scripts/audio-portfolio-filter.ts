/**
 * Listening Room controller for /audio/portfolio.
 * Switches between track panels while pausing outgoing audio, supports
 * keyboard arrow navigation across the tablist, and honors #<example-id> hashes.
 */
export function setupAudioPortfolioFilter() {
	const root = document.querySelector<HTMLElement>("[data-listening-room]");

	if (!root) return;

	const tabs = [
		...root.querySelectorAll<HTMLButtonElement>("[data-room-track]"),
	];

	const panels = [...root.querySelectorAll<HTMLElement>("[data-room-panel]")];

	if (!tabs.length || !panels.length) return;

	const pausePanel = (panel: HTMLElement) => {
		panel.querySelectorAll("audio").forEach((audio) => audio.pause());
		panel
			.querySelector("[data-comparison]")
			?.dispatchEvent(new Event("music-pause"));
	};

	const select = (
		id: string,
		options: { focus?: boolean; updateHash?: boolean } = {},
	) => {
		const targetTab = tabs.find((tab) => tab.dataset.roomTrack === id);

		if (!targetTab) return;

		tabs.forEach((tab) => {
			const active = tab === targetTab;
			tab.setAttribute("aria-selected", String(active));
			tab.tabIndex = active ? 0 : -1;
		});

		panels.forEach((panel) => {
			const active = panel.dataset.roomPanel === id;

			if (!active && !panel.hidden) pausePanel(panel);
			panel.hidden = !active;
		});

		if (options.focus) targetTab.focus();

		if (options.updateHash && window.location.hash !== `#${id}`) {
			window.history.replaceState(null, "", `#${id}`);
		}
	};

	const initialHash = window.location.hash.replace(/^#/, "");

	if (
		initialHash &&
		tabs.some((tab) => tab.dataset.roomTrack === initialHash)
	) {
		select(initialHash);
	} else {
		const fallback = tabs[0].dataset.roomTrack;

		if (fallback) select(fallback);
	}

	root.dataset.roomReady = "true";

	tabs.forEach((tab, index) => {
		tab.addEventListener("click", () => {
			const id = tab.dataset.roomTrack;

			if (id) select(id, { updateHash: true });
		});

		tab.addEventListener("keydown", (event) => {
			let nextIndex: number | null = null;

			if (event.key === "ArrowDown" || event.key === "ArrowRight")
				nextIndex = (index + 1) % tabs.length;
			else if (event.key === "ArrowUp" || event.key === "ArrowLeft")
				nextIndex = (index - 1 + tabs.length) % tabs.length;
			else if (event.key === "Home") nextIndex = 0;
			else if (event.key === "End") nextIndex = tabs.length - 1;

			if (nextIndex === null) return;
			event.preventDefault();
			const nextId = tabs[nextIndex]?.dataset.roomTrack;

			if (nextId) select(nextId, { focus: true, updateHash: true });
		});
	});

	window.addEventListener("hashchange", () => {
		const id = window.location.hash.replace(/^#/, "");

		if (id && tabs.some((tab) => tab.dataset.roomTrack === id)) {
			select(id);
		}
	});
}
