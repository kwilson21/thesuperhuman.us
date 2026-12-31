import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	cacheBustedSrc,
	createAudioStreamRecovery,
	isAudioStreamRecovering,
} from "~/scripts/audio-stream-recovery";
import { setupMusicPlayback } from "~/scripts/music-playback";

type FakeAudio = HTMLAudioElement & {
	readyState: number;
	networkState: number;
	duration: number;
	paused: boolean;
	ended: boolean;
	seeking: boolean;
	error: MediaError | null;
	seekable: TimeRanges;
	playImpl?: () => Promise<void>;
	onLoad?: () => void;
};

const ranges = (list: Array<readonly [number, number]>): TimeRanges => ({
	length: list.length,
	start: (i: number) => list[i][0],
	end: (i: number) => list[i][1],
});

function fakeAudio(init: Partial<FakeAudio> = {}) {
	const loads: string[] = [];
	const target = new EventTarget();
	let rejectPending: ((reason: DOMException) => void) | undefined;

	// SAFETY: target plus media fields implements the HTMLAudioElement surface exercised by recovery and playback.
	const audio = Object.assign(target, {
		id: "listen-old-news",
		tagName: "AUDIO",
		dataset: { releaseId: "old-news-single", recordingId: "old-news-rec" },
		src: "/music/file/old-news/master",
		readyState: 4,
		networkState: 1,
		currentTime: 0,
		duration: 100,
		paused: true,
		ended: false,
		seeking: false,
		muted: false,
		volume: 1,
		playbackRate: 1,
		error: null,
		seekable: ranges([[0, 100]]),
		getAttribute: (n: string) => (n === "src" ? audio.src : "Old News"),
		load: vi.fn(() => {
			loads.push(audio.src);
			audio.currentTime = 0;
			audio.readyState = 0;
			audio.error = null;
			rejectPending?.(new DOMException("Aborted", "AbortError"));
			rejectPending = undefined;
			audio.onLoad?.();
		}),
		pause: vi.fn(() => {
			const playing = !audio.paused;
			audio.paused = true;

			if (playing) target.dispatchEvent(new Event("pause"));
		}),
		play: vi.fn(() => {
			if (audio.playImpl) return audio.playImpl();

			audio.paused = false;
			target.dispatchEvent(new Event("play"));

			return Promise.resolve();
		}),
		...init,
	}) as FakeAudio;

	Object.defineProperty(audio, "currentSrc", { get: () => audio.src });

	const hangOnce = () => {
		audio.playImpl = () =>
			new Promise<void>((_r, reject) => {
				audio.paused = false;
				rejectPending = reject;
				audio.playImpl = undefined;
			});
	};

	const fire = (type: string) => target.dispatchEvent(new Event(type));

	return { audio, loads, hangOnce, fire };
}

function stubEnv() {
	const doc = new EventTarget();
	const win = new EventTarget();
	vi.stubGlobal("document", doc);
	vi.stubGlobal("window", win);

	return { doc, win };
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("audio stream recovery", () => {
	it("cache-busts monotonically and preserves lastKnownTime across lifecycle events", () => {
		expect(cacheBustedSrc("/music/file/a/master", 10)).toBe(
			"/music/file/a/master?r=10",
		);
		expect(cacheBustedSrc("/music/file/a/master?v=1&r=10#t=5", 11)).toBe(
			"/music/file/a/master?v=1&r=11#t=5",
		);
		expect(cacheBustedSrc("https://audio.example/a.mp3?r=1", 2)).toBe(
			"https://audio.example/a.mp3?r=2",
		);

		const { doc, win } = stubEnv();
		const { audio, fire } = fakeAudio({ currentTime: 42.5 });
		const r = createAudioStreamRecovery(audio);
		fire("pause");
		doc.dispatchEvent(new Event("visibilitychange"));
		audio.readyState = 0;
		audio.currentTime = 0;
		fire("timeupdate");
		win.dispatchEvent(
			Object.assign(new Event("pageshow"), { persisted: true }),
		);
		win.dispatchEvent(new Event("online"));
		expect(r.lastKnownTime()).toBe(42.5);

		audio.readyState = 4;
		audio.ended = true;
		fire("ended");
		expect(r.lastKnownTime()).toBe(0);
		r.destroy();
	});

	it("recovers evicted streams with Safari empty-seekable deferral, sync metadata, and temporary mute", async () => {
		stubEnv();
		const { audio, loads, fire } = fakeAudio({ currentTime: 55 });
		const r = createAudioStreamRecovery(audio, { now: () => 1000 });
		fire("pause");
		audio.readyState = 0;
		audio.currentTime = 0;
		audio.seekable = ranges([]);
		audio.onLoad = () => {
			audio.readyState = 1;
			fire("loadedmetadata");
		};

		await r.play();
		expect(loads).toEqual(["/music/file/old-news/master?r=1000"]);
		expect(isAudioStreamRecovering(audio)).toBe(true);
		expect(audio.muted).toBe(true);
		expect(audio.currentTime).toBe(0);

		expect(r.toggleMute()).toBe(true);
		audio.seekable = ranges([[0, 100]]);
		fire("canplay");
		expect(audio.currentTime).toBe(55);
		expect(audio.muted).toBe(true);
		fire("seeked");
		expect(isAudioStreamRecovering(audio)).toBe(false);
		expect(audio.muted).toBe(true);
		r.destroy();
	});

	it("bounds retries with monotonic stamps and restores original mute state on exhaustion", async () => {
		stubEnv();

		for (const muted of [false, true]) {
			const onExhausted = vi.fn();
			// SAFETY: recovery checks MediaError truthiness only.
			const err = { code: 2 } as MediaError;
			const f = fakeAudio({ currentTime: 30, muted });

			const r = createAudioStreamRecovery(f.audio, {
				maxRetries: 2,
				now: () => 5000,
				onExhausted,
			});

			f.fire("pause");
			f.audio.error = err;
			f.audio.playImpl = () => Promise.reject(new Error("Network"));
			await expect(r.play()).rejects.toThrow("Network");
			expect(f.loads).toEqual([
				"/music/file/old-news/master?r=5000",
				"/music/file/old-news/master?r=5001",
			]);
			expect(onExhausted).toHaveBeenCalledOnce();
			expect(r.isRecovering()).toBe(false);
			expect(f.audio.muted).toBe(muted);
			expect(f.audio.paused).toBe(true);
			r.destroy();
		}
	});

	it("recovers stalled streams and enforces passive-load, paused-abort, and NotAllowedError invariants", async () => {
		stubEnv();
		const stalled = fakeAudio({ readyState: 3, currentTime: 64 });

		const sr = createAudioStreamRecovery(stalled.audio, {
			stallTimeoutMs: 500,
			now: () => 2000,
		});

		stalled.fire("pause");
		stalled.hangOnce();
		const p = sr.play();
		await vi.advanceTimersByTimeAsync(500);
		await p;
		expect(stalled.loads).toEqual(["/music/file/old-news/master?r=2000"]);
		expect(stalled.audio.muted).toBe(true);

		// Regression S3: a stalled seek (seeking === true) retries instead of unmuting early.
		stalled.audio.readyState = 3;
		stalled.audio.seekable = ranges([[0, 100]]);
		stalled.audio.seeking = true;
		stalled.fire("loadedmetadata");
		await vi.advanceTimersByTimeAsync(500);
		expect(stalled.loads).toEqual([
			"/music/file/old-news/master?r=2000",
			"/music/file/old-news/master?r=2001",
		]);

		// Regression S2: pausing during deferred seek past 0.5s preserves lastKnownTime.
		stalled.audio.seeking = false;
		stalled.audio.readyState = 3;
		stalled.audio.currentTime = 0.8;
		stalled.audio.pause();
		expect(sr.isRecovering()).toBe(false);
		expect(stalled.audio.muted).toBe(false);
		expect(sr.lastKnownTime()).toBe(64);
		sr.destroy();

		const onSync = vi.fn();
		const unseekable = fakeAudio({ currentTime: 35 });

		const ur = createAudioStreamRecovery(unseekable.audio, {
			stallTimeoutMs: 200,
			onSync,
		});

		unseekable.fire("pause");
		unseekable.audio.readyState = 0;
		unseekable.audio.seekable = ranges([]);
		await ur.play();
		unseekable.audio.readyState = 3;
		unseekable.audio.currentTime = 0.4;
		await vi.advanceTimersByTimeAsync(200);
		expect(ur.isRecovering()).toBe(false);
		expect(unseekable.audio.muted).toBe(false);
		expect(onSync).toHaveBeenCalled();
		ur.destroy();

		const passive = fakeAudio({ readyState: 0 });
		const pr = createAudioStreamRecovery(passive.audio);
		passive.audio.readyState = 1;
		passive.fire("loadedmetadata");
		expect(pr.isRecovering()).toBe(false);
		pr.destroy();

		const paused = fakeAudio({ currentTime: 40 });
		const ar = createAudioStreamRecovery(paused.audio);
		paused.fire("pause");
		paused.audio.readyState = 0;
		paused.audio.playImpl = () =>
			new Promise<void>(() => {
				paused.audio.paused = true;
			});

		void ar.play();
		expect(paused.audio.paused).toBe(true);
		expect(ar.isRecovering()).toBe(true);
		expect(paused.audio.muted).toBe(true);
		ar.abort();
		expect(ar.isRecovering()).toBe(false);
		expect(paused.audio.muted).toBe(false);
		ar.destroy();

		const blocked = fakeAudio({ currentTime: 25 });
		const br = createAudioStreamRecovery(blocked.audio, { maxRetries: 2 });
		blocked.fire("pause");
		blocked.audio.readyState = 0;
		blocked.audio.playImpl = () =>
			Promise.reject(new DOMException("Blocked", "NotAllowedError"));
		await expect(br.play()).rejects.toThrow("Blocked");
		expect(blocked.loads).toHaveLength(1);
		expect(br.isRecovering()).toBe(false);
		expect(blocked.audio.muted).toBe(false);
		br.destroy();
	});

	it("suppresses false meter.restart(0) replay telemetry during recovery and emits genuine replays", async () => {
		const { doc } = stubEnv();
		const events: Array<{ event: string; playthroughId: string }> = [];
		let clock = 0;
		vi.stubGlobal("performance", { now: () => clock });
		vi.stubGlobal("location", { search: "" });
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_u: string, init?: { body?: string }) => {
				if (init?.body) events.push(JSON.parse(init.body));

				return { ok: true, status: 200 };
			}),
		);

		const { audio, fire } = fakeAudio({ currentTime: 0, duration: 100 });

		const el = () =>
			Object.assign(new EventTarget(), {
				disabled: false,
				max: "100",
				value: "0",
				textContent: "",
				hidden: true,
				setAttribute: vi.fn(),
				querySelector: () => null,
				dataset: {
					audioToggle: audio.id,
					playLabel: "Play",
					pauseLabel: "Pause",
				},
			});

		const button = el();

		const root = {
			querySelector: (s: string) => (s === "audio" ? audio : el()),
		};

		Object.assign(doc, {
			querySelectorAll: (s: string) =>
				s === "audio,video"
					? [audio]
					: s === "[data-player]"
						? [root]
						: s === "[data-audio-toggle]"
							? [button]
							: [],
		});

		setupMusicPlayback();
		button.dispatchEvent(new Event("click"));
		await Promise.resolve();
		clock = 92_000;
		audio.currentTime = 92;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);
		expect(events.some((e) => e.event === "complete")).toBe(true);
		const firstId = events[0].playthroughId;

		button.dispatchEvent(new Event("click"));
		audio.readyState = 0;
		audio.currentTime = 0;
		button.dispatchEvent(new Event("click"));
		await Promise.resolve();
		expect(isAudioStreamRecovering(audio)).toBe(true);

		audio.readyState = 4;
		audio.seekable = ranges([[0, 100]]);
		fire("loadedmetadata");
		fire("seeked");
		expect(isAudioStreamRecovering(audio)).toBe(false);
		expect(audio.currentTime).toBe(92);

		clock = 95_000;
		audio.currentTime = 95;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);
		expect(events.filter((e) => e.event === "replay")).toHaveLength(0);

		audio.currentTime = 100;
		audio.ended = true;
		audio.paused = true;
		fire("ended");
		audio.ended = false;
		audio.currentTime = 0;
		button.dispatchEvent(new Event("click"));
		await Promise.resolve();
		clock = 96_000;
		audio.currentTime = 1;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);

		const replays = events.filter((e) => e.event === "replay");
		expect(replays).toHaveLength(1);
		expect(replays[0].playthroughId).not.toBe(firstId);
	});
});
