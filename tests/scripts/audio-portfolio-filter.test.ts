import { afterEach, describe, expect, it, vi } from "vitest";
import { setupAudioPortfolioFilter } from "~/scripts/audio-portfolio-filter";

afterEach(() => {
	vi.unstubAllGlobals();
});

class FakeAudio {
	paused = 0;

	pause() {
		this.paused++;
	}
}

class FakeComparison extends EventTarget {
	events: string[] = [];

	constructor() {
		super();
		this.addEventListener("music-pause", () => this.events.push("music-pause"));
	}
}

class FakeTab extends EventTarget {
	attributes = new Map<string, string>();
	tabIndex = 0;
	focused = 0;

	constructor(public dataset: Record<string, string>) {
		super();
	}

	setAttribute(name: string, value: string) {
		this.attributes.set(name, value);
	}

	getAttribute(name: string) {
		return this.attributes.get(name) ?? null;
	}

	focus() {
		this.focused++;
	}
}

class FakePanel {
	hidden: boolean;
	audio = new FakeAudio();
	comparison = new FakeComparison();

	constructor(
		public dataset: Record<string, string>,
		hidden: boolean,
	) {
		this.hidden = hidden;
	}

	querySelectorAll(selector: string) {
		return selector === "audio" ? [this.audio] : [];
	}

	querySelector(selector: string) {
		return selector === "[data-comparison]" ? this.comparison : null;
	}
}

function setup(ids: string[], initialHash = "") {
	const tabs = ids.map((id) => new FakeTab({ roomTrack: id }));
	const panels = ids.map((id, i) => new FakePanel({ roomPanel: id }, i > 0));

	const dataset: Record<string, string> = {};

	const root = {
		dataset,
		querySelectorAll(selector: string) {
			if (selector === "[data-room-track]") return tabs;

			if (selector === "[data-room-panel]") return panels;

			return [];
		},
	};

	const win = Object.assign(new EventTarget(), {
		location: { hash: initialHash },
		history: {
			replaceState(_a: null, _b: string, url: string) {
				win.location.hash = url;
			},
		},
	});

	vi.stubGlobal("document", {
		querySelector: (selector: string) =>
			selector === "[data-listening-room]" ? root : null,
	});
	vi.stubGlobal("window", win);

	setupAudioPortfolioFilter();

	return { root, tabs, panels, win };
}

describe("Listening Room controller", () => {
	it("marks the room ready and selects the first track by default", () => {
		const { root, tabs, panels } = setup(["old-news", "lipstick"]);
		expect(root.dataset.roomReady).toBe("true");
		expect(tabs[0].getAttribute("aria-selected")).toBe("true");
		expect(tabs[0].tabIndex).toBe(0);
		expect(tabs[1].getAttribute("aria-selected")).toBe("false");
		expect(tabs[1].tabIndex).toBe(-1);
		expect(panels[0].hidden).toBe(false);
		expect(panels[1].hidden).toBe(true);
	});

	it("pauses outgoing audio and updates hash when switching tracks", () => {
		const { tabs, panels, win } = setup(["old-news", "lipstick"]);
		tabs[1].dispatchEvent(new Event("click"));

		expect(panels[0].audio.paused).toBe(1);
		expect(panels[0].comparison.events).toEqual(["music-pause"]);
		expect(panels[0].hidden).toBe(true);
		expect(panels[1].hidden).toBe(false);
		expect(tabs[1].getAttribute("aria-selected")).toBe("true");
		expect(tabs[0].getAttribute("aria-selected")).toBe("false");
		expect(win.location.hash).toBe("#lipstick");
	});

	it("supports Arrow, Home, and End keyboard navigation across tabs", () => {
		const { tabs, panels } = setup(["old-news", "lipstick", "third"]);

		const down = Object.assign(new Event("keydown", { cancelable: true }), {
			key: "ArrowDown",
		});

		tabs[0].dispatchEvent(down);
		expect(down.defaultPrevented).toBe(true);
		expect(tabs[1].focused).toBe(1);
		expect(panels[1].hidden).toBe(false);

		const end = Object.assign(new Event("keydown", { cancelable: true }), {
			key: "End",
		});

		tabs[1].dispatchEvent(end);
		expect(tabs[2].focused).toBe(1);
		expect(panels[2].hidden).toBe(false);

		const home = Object.assign(new Event("keydown", { cancelable: true }), {
			key: "Home",
		});

		tabs[2].dispatchEvent(home);
		expect(tabs[0].focused).toBe(1);
		expect(panels[0].hidden).toBe(false);
	});

	it("honors initial #<example-id> hash and hashchange events", () => {
		const { tabs, panels, win } = setup(["old-news", "lipstick"], "#lipstick");
		expect(panels[0].hidden).toBe(true);
		expect(panels[1].hidden).toBe(false);
		expect(tabs[1].getAttribute("aria-selected")).toBe("true");

		win.location.hash = "#old-news";
		win.dispatchEvent(new Event("hashchange"));
		expect(panels[0].hidden).toBe(false);
		expect(panels[1].hidden).toBe(true);
		expect(panels[1].audio.paused).toBe(1);
	});
});
