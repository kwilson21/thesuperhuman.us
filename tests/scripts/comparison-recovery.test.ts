import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupComparisonPlayers } from "~/scripts/comparison-player";

type Source = { started: boolean; stopped: boolean; offset?: number };

class StandInAudio {
	controls = true;
	hidden = false;
	currentSrc: string;
	src: string;

	constructor(readonly dataset: Record<string, string>) {
		this.src = this.currentSrc = `/music/file/${dataset.version}`;
	}

	pause() {}
	focus() {}
}

class StandInControl extends EventTarget {
	dataset: Record<string, string> = {};
	value = "0";
	max = "0";
	checked = false;
	disabled = false;
	textContent = "";
	style = { setProperty: () => {} };
	private attributes = new Map<string, string>();

	setAttribute(name: string, value: string) {
		this.attributes.set(name, value);
	}

	getAttribute(name: string) {
		return this.attributes.get(name) ?? null;
	}

	click() {
		this.dispatchEvent(new Event("click"));
	}
}

class StandInSelect extends StandInControl {}

class StandInDocument extends EventTarget {
	hidden = false;
	activeElement: StandInControl | null = null;

	constructor(readonly querySelectorAll: (selector: string) => EventTarget[]) {
		super();
	}
}

type RootData = { duration: string; title: string; audioFallback?: string };

class StandInContext extends EventTarget {
	state: "suspended" | "running" | "interrupted" | "closed" = "suspended";
	sampleRate = 48000;
	currentTime = 0;
	destination = {};
	closed = false;
	sources: Source[] = [];
	gains: Array<Array<[number, number]>> = [];
	resumeImpl?: () => Promise<void>;
	decodeImpl?: () => Promise<{ duration: number }>;
	failCreateBufferSource?: boolean;

	constructor(hooks: ContextHooks) {
		super();
		hooks.onCreate(this);
	}

	resume(): Promise<void> {
		if (this.resumeImpl) return this.resumeImpl();

		this.state = "running";

		return Promise.resolve();
	}

	close(): Promise<void> {
		this.closed = true;
		this.state = "closed";

		return Promise.resolve();
	}

	createAnalyser() {
		return {
			fftSize: 0,
			connect() {},
			getFloatTimeDomainData: (into: Float32Array) => into.fill(0.25),
		};
	}

	createGain() {
		const levels: Array<[number, number]> = [];
		this.gains.push(levels);

		return {
			gain: {
				value: 0,
				cancelScheduledValues() {},
				setTargetAtTime: (level: number, time: number) =>
					levels.push([level, time]),
			},
			connect() {},
		};
	}

	createBufferSource() {
		if (this.failCreateBufferSource) {
			this.failCreateBufferSource = false;
			throw new Error("Incompatible buffer");
		}

		const source: Source = { started: false, stopped: false };
		this.sources.push(source);

		return {
			buffer: undefined,
			onended: null,
			connect() {},
			disconnect() {},
			start: (_when: number, offset: number) => {
				source.started = true;
				source.offset = offset;
			},
			stop: () => {
				source.stopped = true;
			},
		};
	}

	decodeAudioData() {
		return this.decodeImpl
			? this.decodeImpl()
			: Promise.resolve({ duration: 160 });
	}

	setState(next: "suspended" | "running" | "interrupted" | "closed") {
		this.state = next;
		this.dispatchEvent(new Event("statechange"));
	}
}

type ContextHooks = {
	onCreate: (ctx: StandInContext) => void;
};

function mountComparison(
	configureContext?: (ctx: StandInContext, index: number) => void,
	options: {
		beforeConstruct?: (index: number) => void;
		fetchImpl?: (
			url: string,
			callIndex: number,
		) => Promise<{ ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }>;
	} = {},
) {
	const mix = new StandInAudio({
		version: "before",
		label: "Mix",
		offset: "0",
		loudness: "-14",
	});

	const master = new StandInAudio({
		version: "after",
		label: "Master",
		offset: "0",
		loudness: "-11.5",
	});

	const play = new StandInControl();
	const seek = new StandInControl();
	const volume = new StandInControl();
	const status = new StandInControl();
	const match = new StandInControl();
	const time = new StandInControl();
	const loopToggle = new StandInControl();
	const loopLength = new StandInSelect();
	const loopFlip = new StandInControl();

	volume.value = "1";
	loopToggle.setAttribute("aria-pressed", "false");
	loopLength.value = "8";

	const switches = ["before", "after"].map((version) => {
		const button = new StandInControl();
		button.dataset.selectVersion = version;

		return button;
	});

	const one = new Map<string, StandInControl>([
		["[data-comparison-play]", play],
		["[data-comparison-seek]", seek],
		["[data-comparison-volume]", volume],
		["[data-comparison-status]", status],
		["[data-match-level]", match],
		["[data-comparison-time]", time],
		["[data-loop]", loopToggle],
		["[data-loop-length]", loopLength],
		["[data-loop-flip]", loopFlip],
	]);

	const dataset: RootData = { duration: "160", title: "Old News" };

	const root = Object.assign(new EventTarget(), {
		dataset,
		style: { setProperty: () => {} },
		querySelector: (selector: string) => one.get(selector) ?? null,
		querySelectorAll: (selector: string) =>
			selector === "audio"
				? [mix, master]
				: selector === "[data-select-version]"
					? switches
					: [],
		contains: () => false,
	});

	const contexts: StandInContext[] = [];
	const fetched: string[] = [];
	let constructAttempts = 0;
	let fetchOk = true;

	const win = Object.assign(new EventTarget(), {
		AudioContext: class extends StandInContext {
			constructor() {
				const attempt = constructAttempts++;
				options.beforeConstruct?.(attempt);
				super({
					onCreate: (ctx) => {
						contexts.push(ctx);
						configureContext?.(ctx, contexts.length - 1);
					},
				});
			}
		},
		setInterval: () => 0,
	});

	const doc = new StandInDocument((selector: string) =>
		selector === "[data-comparison]" ? [root] : [],
	);

	vi.stubGlobal("window", win);
	vi.stubGlobal("document", doc);
	vi.stubGlobal("navigator", {});
	vi.stubGlobal("HTMLSelectElement", StandInSelect);
	vi.stubGlobal("requestAnimationFrame", () => 0);
	vi.stubGlobal("cancelAnimationFrame", () => {});
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			const callIndex = fetched.length;
			fetched.push(url);

			if (options.fetchImpl) return options.fetchImpl(url, callIndex);

			return {
				ok: fetchOk,
				arrayBuffer: async () => new ArrayBuffer(0),
			};
		}),
	);

	setupComparisonPlayers();

	const flush = async () => {
		for (let i = 0; i < 30; i++) await Promise.resolve();
	};

	const playing = (ctx: StandInContext | undefined = contexts.at(-1)) =>
		Boolean(ctx?.sources.some((source) => source.started && !source.stopped));

	const lastOffset = (ctx: StandInContext | undefined = contexts.at(-1)) =>
		ctx?.sources.at(-1)?.offset;

	const levelsNow = (ctx: StandInContext | undefined = contexts.at(-1)) =>
		ctx?.gains.map(
			(levels) =>
				levels.filter(([, when]) => when === ctx.currentTime).at(-1)?.[0],
		);

	const choose = (version: string) =>
		switches
			.find((button) => button.dataset.selectVersion === version)!
			.click();

	const seekTo = (seconds: number) => {
		seek.value = String(seconds);
		seek.dispatchEvent(new Event("input"));
	};

	return {
		root,
		doc,
		win,
		mix,
		master,
		play,
		status,
		loopToggle,
		loopFlip,
		contexts,
		fetched,
		setFetchOk: (ok: boolean) => {
			fetchOk = ok;
		},
		flush,
		playing,
		lastOffset,
		levelsNow,
		choose,
		seekTo,
	};
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("comparison player AudioContext recovery", () => {
	it("rebuilds closed or interrupted contexts synchronously, reuses buffers, and preserves position, loop, flip, and selection", async () => {
		for (const deadState of ["closed", "interrupted"] as const) {
			const ab = mountComparison();
			ab.seekTo(20);
			ab.loopToggle.click();
			ab.loopFlip.checked = true;
			ab.loopFlip.dispatchEvent(new Event("change"));
			ab.choose("after");
			ab.play.click();
			await ab.flush();
			expect(ab.contexts).toHaveLength(1);
			expect(ab.fetched).toHaveLength(2);
			expect(ab.playing(ab.contexts[0])).toBe(true);

			ab.contexts[0].currentTime = 3.53;
			ab.contexts[0].setState(deadState);
			expect(ab.playing(ab.contexts[0])).toBe(false);

			ab.play.click();
			expect(ab.contexts).toHaveLength(2);
			expect(ab.contexts[0].closed).toBe(deadState === "interrupted");
			await ab.flush();

			expect(ab.fetched).toHaveLength(2);
			expect(ab.playing(ab.contexts[1])).toBe(true);
			expect(ab.lastOffset(ab.contexts[1])).toBeCloseTo(23.5, 2);
			expect(ab.levelsNow(ab.contexts[1])).toEqual([0, 1]);
			expect(ab.loopToggle.getAttribute("aria-pressed")).toBe("true");
			expect(ab.status.textContent).toBe("");
		}
	});

	it("refetches and re-decodes buffers when a rebuilt context changes sampleRate", async () => {
		const ab = mountComparison((ctx, index) => {
			ctx.sampleRate = index === 0 ? 48000 : 44100;
		});

		ab.seekTo(32);
		ab.play.click();
		await ab.flush();
		expect(ab.fetched).toHaveLength(2);

		ab.contexts[0].currentTime = 5.03;
		ab.contexts[0].setState("interrupted");
		ab.play.click();
		await ab.flush();

		expect(ab.contexts).toHaveLength(2);
		expect(ab.fetched).toHaveLength(4);
		expect(ab.playing(ab.contexts[1])).toBe(true);
		expect(ab.lastOffset(ab.contexts[1])).toBeCloseTo(37, 2);
	});

	it("rebuilds once when resume hangs past 2500ms, rejects, or resolves while still suspended", async () => {
		for (const mode of ["hang", "reject", "stuck-suspended"] as const) {
			const ab = mountComparison();
			ab.play.click();
			await ab.flush();
			const first = ab.contexts[0];
			expect(ab.playing(first)).toBe(true);

			first.currentTime = 14.03;
			ab.play.click();
			first.state = "suspended";
			first.resumeImpl = () => {
				if (mode === "hang") return new Promise<void>(() => {});

				if (mode === "reject") return Promise.reject(new Error("Wedged"));

				first.state = "suspended";

				return Promise.resolve();
			};

			ab.play.click();

			if (mode === "hang") await vi.advanceTimersByTimeAsync(2500);
			await ab.flush();

			expect(ab.contexts).toHaveLength(2);
			expect(first.closed).toBe(true);
			expect(ab.fetched).toHaveLength(2);
			expect(ab.playing(ab.contexts[1])).toBe(true);
			expect(ab.lastOffset(ab.contexts[1])).toBeCloseTo(14, 2);
		}
	});

	it("keeps player ready without fallback when a post-timeout rebuild hits NotAllowedError", async () => {
		const ab = mountComparison((ctx, index) => {
			if (index === 1) {
				ctx.resumeImpl = () =>
					Promise.reject(new DOMException("Blocked", "NotAllowedError"));
			}
		});

		ab.seekTo(28);
		ab.play.click();
		await ab.flush();
		const first = ab.contexts[0];
		expect(ab.playing(first)).toBe(true);

		first.currentTime = 4.03;
		ab.play.click();
		first.state = "suspended";
		first.resumeImpl = () => new Promise<void>(() => {});
		ab.play.click();
		await vi.advanceTimersByTimeAsync(2500);
		await ab.flush();

		expect(ab.contexts).toHaveLength(2);
		expect(ab.root.dataset.audioFallback).toBeUndefined();
		expect(ab.mix.hidden).toBe(true);
		expect(ab.master.hidden).toBe(true);
		expect(ab.status.textContent).toBe(
			"Playback was interrupted. Press Play to resume.",
		);

		ab.play.click();
		await ab.flush();
		expect(ab.contexts).toHaveLength(3);
		expect(ab.playing(ab.contexts[2])).toBe(true);
		expect(ab.lastOffset(ab.contexts[2])).toBeCloseTo(32, 2);
		expect(ab.status.textContent).toBe("");
	});

	it("cancels pending resume when paused so late timeouts never restart playback", async () => {
		const ab = mountComparison((ctx) => {
			ctx.resumeImpl = () => new Promise<void>(() => {});
		});

		ab.play.click();
		expect(ab.status.textContent).toBe("Preparing synchronized audio…");
		ab.play.click();
		expect(ab.status.textContent).toBe("");

		await vi.advanceTimersByTimeAsync(3000);
		await ab.flush();
		expect(ab.contexts).toHaveLength(1);
		expect(ab.playing(ab.contexts[0])).toBe(false);
		expect(ab.status.textContent).toBe("");
	});

	it("rebuilds on frozen AudioContext clock and handles NotAllowedError without native fallback", async () => {
		// Healthy rebuild resumes at preserved position.
		const ab = mountComparison();
		ab.seekTo(42);
		ab.play.click();
		await ab.flush();
		expect(ab.playing(ab.contexts[0])).toBe(true);

		await vi.advanceTimersByTimeAsync(2000);
		await ab.flush();
		expect(ab.contexts).toHaveLength(2);
		expect(ab.contexts[0].closed).toBe(true);
		expect(ab.playing(ab.contexts[1])).toBe(true);
		expect(ab.lastOffset(ab.contexts[1])).toBeCloseTo(42, 2);

		// Rebuilt context blocked by NotAllowedError shows interruption status without fallback.
		const blocked = mountComparison((ctx, index) => {
			if (index === 1) {
				ctx.resumeImpl = () =>
					Promise.reject(new DOMException("Blocked", "NotAllowedError"));
			}
		});

		blocked.seekTo(50);
		blocked.play.click();
		await blocked.flush();
		await vi.advanceTimersByTimeAsync(2000);
		await blocked.flush();

		expect(blocked.root.dataset.audioFallback).toBeUndefined();
		expect(blocked.mix.hidden).toBe(true);
		expect(blocked.master.hidden).toBe(true);
		expect(blocked.status.textContent).toBe(
			"Playback was interrupted. Press Play to resume.",
		);

		// Next user Play gesture rebuilds cleanly and resumes at 50s.
		blocked.play.click();
		await blocked.flush();
		expect(blocked.contexts).toHaveLength(3);
		expect(blocked.playing(blocked.contexts[2])).toBe(true);
		expect(blocked.lastOffset(blocked.contexts[2])).toBeCloseTo(50, 2);
		expect(blocked.status.textContent).toBe("");
	});

	it("preserves position across background suspension, music-pause, pagehide, and bfcache pageshow", async () => {
		const ab = mountComparison();
		ab.play.click();
		await ab.flush();
		ab.contexts[0].currentTime = 18.03;
		ab.doc.hidden = true;
		ab.contexts[0].setState("suspended");
		expect(ab.playing(ab.contexts[0])).toBe(false);

		ab.doc.hidden = false;
		ab.play.click();
		await ab.flush();
		expect(ab.lastOffset(ab.contexts[0])).toBeCloseTo(18, 2);

		ab.contexts[0].currentTime = 26.06;
		ab.root.dispatchEvent(new Event("music-pause"));
		ab.contexts[0].currentTime = 27;
		ab.win.dispatchEvent(new Event("pagehide"));
		ab.contexts[0].setState("closed");
		ab.win.dispatchEvent(
			Object.assign(new Event("pageshow"), { persisted: true }),
		);

		ab.play.click();
		await ab.flush();
		expect(ab.contexts).toHaveLength(2);
		expect(ab.playing(ab.contexts[1])).toBe(true);
		expect(ab.lastOffset(ab.contexts[1])).toBeCloseTo(26, 2);
	});

	it("falls back on initial fetch failure and cache-busts the next retry", async () => {
		const ab = mountComparison();
		ab.setFetchOk(false);
		ab.play.click();
		await ab.flush();

		expect(ab.root.dataset.audioFallback).toBe("true");
		expect(ab.fetched).toEqual(["/music/file/before", "/music/file/after"]);

		ab.setFetchOk(true);
		ab.play.click();
		await ab.flush();

		expect(ab.root.dataset.audioFallback).toBeUndefined();
		expect(ab.fetched.slice(2)).toEqual([
			"/music/file/before?r=1",
			"/music/file/after?r=1",
		]);
		expect(ab.playing(ab.contexts[0])).toBe(true);
	});

	it("arms clock watchdog on foreground return even when context reports running", async () => {
		const ab = mountComparison();
		ab.seekTo(12);
		ab.play.click();
		await ab.flush();
		expect(ab.playing(ab.contexts[0])).toBe(true);

		// Pass the initial 2000ms watchdog with normal clock progress.
		ab.contexts[0].currentTime = 2.03;
		await vi.advanceTimersByTimeAsync(2000);
		expect(ab.contexts).toHaveLength(1);

		// Background and return while state stays "running" with a frozen clock.
		ab.doc.hidden = true;
		ab.doc.dispatchEvent(new Event("visibilitychange"));
		ab.doc.hidden = false;
		ab.doc.dispatchEvent(new Event("visibilitychange"));

		await vi.advanceTimersByTimeAsync(2000);
		await ab.flush();
		expect(ab.contexts).toHaveLength(2);
		expect(ab.contexts[0].closed).toBe(true);
		expect(ab.playing(ab.contexts[1])).toBe(true);
		expect(ab.lastOffset(ab.contexts[1])).toBeCloseTo(14, 2);
	});

	it("does not let a canceled refetch recovery dispose a newer Play context", async () => {
		let releaseStaleRefetch!: () => void;

		const staleRefetch = new Promise<void>((resolve) => {
			releaseStaleRefetch = resolve;
		});

		const ab = mountComparison(
			(ctx, index) => {
				if (index === 1) ctx.failCreateBufferSource = true;
			},
			{
				fetchImpl: async (_url, callIndex) => {
					if (callIndex === 2 || callIndex === 3) await staleRefetch;

					return {
						ok: true,
						arrayBuffer: async () => new ArrayBuffer(0),
					};
				},
			},
		);

		ab.play.click();
		await ab.flush();
		const first = ab.contexts[0];
		expect(ab.playing(first)).toBe(true);

		// Pause and wedge first context; retry on contexts[1] fails cached play and blocks on refetch.
		first.currentTime = 10.03;
		ab.play.click();
		first.state = "suspended";
		first.resumeImpl = () => new Promise<void>(() => {});
		ab.play.click();
		await vi.advanceTimersByTimeAsync(2500);
		await ab.flush();
		expect(ab.contexts).toHaveLength(2);
		expect(ab.fetched).toHaveLength(4);

		// Cancel stale retry, interrupt contexts[1], and start a new healthy Play on contexts[2].
		ab.play.click();
		ab.contexts[1].setState("interrupted");
		ab.play.click();
		await ab.flush();
		expect(ab.contexts).toHaveLength(3);
		expect(ab.playing(ab.contexts[2])).toBe(true);

		// Resolve stale refetch: old launch returns false and must not close contexts[2].
		releaseStaleRefetch();
		await ab.flush();
		expect(ab.contexts[2].closed).toBe(false);
		expect(ab.playing(ab.contexts[2])).toBe(true);
		expect(ab.status.textContent).toBe("");
	});

	it("rebuilds on first-Play resume failure before decode completes and preserves Loop", async () => {
		const ab = mountComparison(
			(ctx, index) => {
				if (index === 0) {
					ctx.resumeImpl = () => Promise.reject(new Error("Resume failed"));
				}
			},
			{
				fetchImpl: async (_url, callIndex) => {
					if (callIndex < 2) return new Promise(() => {});

					return {
						ok: true,
						arrayBuffer: async () => new ArrayBuffer(0),
					};
				},
			},
		);

		ab.loopToggle.click();
		ab.play.click();
		await ab.flush();

		expect(ab.contexts).toHaveLength(2);
		expect(ab.contexts[0].closed).toBe(true);
		expect(ab.root.dataset.audioFallback).toBeUndefined();
		expect(ab.loopToggle.getAttribute("aria-pressed")).toBe("true");
		expect(ab.playing(ab.contexts[1])).toBe(true);
		expect(ab.status.textContent).toBe("");
	});

	it("falls back cleanly when rebuilding AudioContext throws during construction", async () => {
		const ab = mountComparison(undefined, {
			beforeConstruct: (attempt) => {
				if (attempt === 1) throw new Error("Too many AudioContexts");
			},
		});

		ab.play.click();
		await ab.flush();
		const first = ab.contexts[0];
		expect(ab.playing(first)).toBe(true);

		first.currentTime = 6.03;
		ab.play.click();
		first.state = "suspended";
		first.resumeImpl = () => new Promise<void>(() => {});
		ab.play.click();
		await vi.advanceTimersByTimeAsync(2500);
		await ab.flush();

		expect(ab.root.dataset.audioFallback).toBe("true");
		expect(ab.mix.hidden).toBe(false);
		expect(ab.master.hidden).toBe(false);
		expect(ab.play.getAttribute("aria-busy")).toBe("false");
		expect(ab.status.textContent).toBe(
			"The comparison couldn’t load. Use either audio player below.",
		);
	});

	it("preserves flipped A/B version when watchdog rebuilds after a wrap between frames", async () => {
		const ab = mountComparison();
		ab.loopToggle.click();
		ab.loopFlip.checked = true;
		ab.loopFlip.dispatchEvent(new Event("change"));
		ab.play.click();
		await ab.flush();
		expect(ab.levelsNow(ab.contexts[0])).toEqual([1, 0]);

		// Advance past the 8s loop wrap to "after" without calling render().
		ab.contexts[0].currentTime = 9.03;
		await vi.advanceTimersByTimeAsync(2000);
		ab.doc.hidden = true;
		ab.doc.dispatchEvent(new Event("visibilitychange"));
		ab.doc.hidden = false;
		ab.doc.dispatchEvent(new Event("visibilitychange"));

		await vi.advanceTimersByTimeAsync(2000);
		await ab.flush();
		expect(ab.contexts).toHaveLength(2);
		expect(ab.playing(ab.contexts[1])).toBe(true);
		expect(ab.levelsNow(ab.contexts[1])).toEqual([0, 1]);
	});
});
