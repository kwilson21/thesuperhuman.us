import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	abortAudioStreamRecovery,
	cacheBustedSrc,
	createAudioStreamRecovery,
	isRestoringAudioPosition,
} from "~/scripts/audio-stream-recovery";
import { setupAudioControls } from "~/scripts/music-controls";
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

function stubControlsDom(doc: EventTarget, audio: FakeAudio) {
	const makeEl = () =>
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

	const button = makeEl();
	const status = makeEl();
	const mute = makeEl();

	const root = {
		querySelector: (s: string) =>
			s === "audio"
				? audio
				: s === "[data-media-status]"
					? status
					: s === "[data-mute]"
						? mute
						: makeEl(),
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

	return { button, status, mute };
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
		expect(cacheBustedSrc("audio/a.mp3?v=1", 3)).toBe("audio/a.mp3?v=1&r=3");
		expect(cacheBustedSrc("blob:https://audio.example/id", 4)).toBe(
			"blob:https://audio.example/id",
		);
		expect(cacheBustedSrc("http://[::1", 5)).toBe("http://[::1");

		const { doc, win } = stubEnv();
		const { audio, fire } = fakeAudio({ currentTime: 42.5 });
		const r = createAudioStreamRecovery(audio);
		fire("pause");
		doc.dispatchEvent(new Event("visibilitychange"));
		win.dispatchEvent(new Event("pagehide"));
		audio.readyState = 0;
		audio.currentTime = 0;
		fire("timeupdate");
		win.dispatchEvent(
			Object.assign(new Event("pageshow"), { persisted: true }),
		);
		win.dispatchEvent(new Event("online"));
		expect(r.lastKnownTime()).toBe(42.5);

		// Intentional seek to 0:00 before seeked fires updates lastKnownTime immediately.
		audio.readyState = 4;
		audio.currentTime = 0;
		fire("seeking");
		expect(r.lastKnownTime()).toBe(0);

		audio.currentTime = 80;
		fire("timeupdate");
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
		expect(isRestoringAudioPosition(audio)).toBe(true);
		expect(audio.muted).toBe(true);
		expect(audio.currentTime).toBe(0);

		expect(r.toggleMute()).toBe(true);
		audio.seekable = ranges([[0, 100]]);
		fire("canplay");
		expect(audio.currentTime).toBe(55);
		expect(audio.muted).toBe(true);
		fire("seeked");
		expect(isRestoringAudioPosition(audio)).toBe(false);
		expect(audio.muted).toBe(true);
		r.destroy();
	});

	it("bounds retries with monotonic stamps, preserves position and mute on exhaustion, and handles missing src", async () => {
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
			f.audio.playImpl = () => {
				f.audio.paused = false;
				f.audio.readyState = 3;
				f.audio.currentTime = 0.8;

				return Promise.reject(new Error("Network"));
			};

			await expect(r.play()).rejects.toThrow("Network");
			expect(f.loads).toEqual([
				"/music/file/old-news/master?r=5000",
				"/music/file/old-news/master?r=5001",
			]);
			expect(onExhausted).toHaveBeenCalledOnce();
			expect(r.isRecovering()).toBe(false);
			expect(f.audio.muted).toBe(muted);
			expect(f.audio.paused).toBe(true);
			expect(r.lastKnownTime()).toBe(30);
			r.destroy();
		}

		const noSrcExhausted = vi.fn();
		const empty = fakeAudio({ src: "", paused: false });

		const er = createAudioStreamRecovery(empty.audio, {
			onExhausted: noSrcExhausted,
		});

		expect(er.handleError()).toBe(false);
		expect(noSrcExhausted).toHaveBeenCalledOnce();
		er.destroy();
	});

	it("recovers stalled streams, re-arms seek timeout budget, and enforces cleanup invariants", async () => {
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

		// Slow metadata load (450ms) followed by range seek gets a fresh 500ms budget instead of reloading at 500ms.
		await vi.advanceTimersByTimeAsync(450);
		stalled.audio.readyState = 3;
		stalled.audio.seekable = ranges([[0, 100]]);
		stalled.audio.seeking = true;
		stalled.fire("loadedmetadata");
		await vi.advanceTimersByTimeAsync(200);
		expect(stalled.loads).toEqual(["/music/file/old-news/master?r=2000"]);

		// A genuinely stalled seek (full 500ms after seek started) retries instead of unmuting early.
		await vi.advanceTimersByTimeAsync(300);
		expect(stalled.loads).toEqual([
			"/music/file/old-news/master?r=2000",
			"/music/file/old-news/master?r=2001",
		]);

		// Pausing during deferred seek past 0.5s preserves lastKnownTime.
		stalled.audio.seeking = false;
		stalled.audio.readyState = 3;
		stalled.audio.currentTime = 0.8;
		stalled.audio.pause();
		expect(sr.isRecovering()).toBe(false);
		expect(stalled.audio.muted).toBe(false);
		expect(sr.lastKnownTime()).toBe(64);
		sr.destroy();

		// Unseekable fallback unmutes and syncs once playing past 0.05s.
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

		// Passive metadata-only load never leaves recovering stuck true.
		const passive = fakeAudio({ readyState: 0 });
		const pr = createAudioStreamRecovery(passive.audio);
		passive.audio.readyState = 1;
		passive.fire("loadedmetadata");
		expect(pr.isRecovering()).toBe(false);
		pr.destroy();

		// Abort while paused restores mute state and clears recovering.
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

		// NotAllowedError restores mute state without extra retries.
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

		// Synchronous abort during audio.load() skips audio.play() and restores mute state.
		const syncAbort = fakeAudio({ currentTime: 25 });
		const sar = createAudioStreamRecovery(syncAbort.audio);
		syncAbort.fire("pause");
		syncAbort.audio.readyState = 0;
		syncAbort.audio.onLoad = () => sar.abort();
		await sar.play();
		expect(syncAbort.audio.play).not.toHaveBeenCalled();
		expect(sar.isRecovering()).toBe(false);
		expect(syncAbort.audio.muted).toBe(false);
		sar.destroy();
	});

	it("prevents stale play generations from clobbering active recovery or controls state", async () => {
		const { doc } = stubEnv();
		const { audio, fire } = fakeAudio({ currentTime: 48 });
		const { button, status } = stubControlsDom(doc, audio);
		let rejectFirst!: (reason: DOMException) => void;
		let rejectSecond!: (reason: DOMException) => void;
		let calls = 0;

		audio.playImpl = () =>
			new Promise<void>((_resolve, reject) => {
				calls += 1;
				audio.paused = true;

				if (calls === 1) rejectFirst = reject;
				else rejectSecond = reject;
			});

		setupAudioControls();
		audio.readyState = 0;
		audio.currentTime = 0;

		// Play #1 -> Pause -> Play #2 while Play #1's promise rejects late.
		button.dispatchEvent(new Event("click"));
		expect(status.textContent).toBe("Loading the song…");
		button.dispatchEvent(new Event("click"));
		expect(status.textContent).toBe("");
		button.dispatchEvent(new Event("click"));
		expect(status.textContent).toBe("Loading the song…");

		rejectFirst(new DOMException("Aborted", "AbortError"));
		await Promise.resolve();
		await Promise.resolve();

		// Stale Play #1 must not clear Play #2's status or playPending (loadedmetadata while paused stays recovering).
		audio.readyState = 1;
		audio.seekable = ranges([]);
		fire("loadedmetadata");
		expect(status.textContent).toBe("Loading the song…");
		expect(isRestoringAudioPosition(audio)).toBe(true);

		// Aborting a paused recovering player via pauseOthers clears stale loading status.
		abortAudioStreamRecovery(audio);
		expect(status.textContent).toBe("");
		expect(isRestoringAudioPosition(audio)).toBe(false);

		// Play #3 rejecting with NotAllowedError still surfaces error message after earlier abort.
		rejectSecond(new DOMException("Aborted", "AbortError"));
		await vi.advanceTimersByTimeAsync(0);
		audio.playImpl = () =>
			Promise.reject(new DOMException("Blocked", "NotAllowedError"));
		button.dispatchEvent(new Event("click"));
		await vi.advanceTimersByTimeAsync(0);
		expect(status.textContent).toBe(
			"The song couldn’t start. Please try Play again.",
		);
	});

	it("suppresses false meter.restart(0) replay telemetry during recovery and emits genuine replays including post-eviction", async () => {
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
		const { button } = stubControlsDom(doc, audio);

		setupMusicPlayback();
		button.dispatchEvent(new Event("click"));
		await Promise.resolve();
		clock = 92_000;
		audio.currentTime = 92;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);
		expect(events.some((e) => e.event === "complete")).toBe(true);
		const firstId = events[0].playthroughId;

		// Evicted mid-song recovery at 92s must suppress false replay telemetry.
		button.dispatchEvent(new Event("click"));
		audio.readyState = 0;
		audio.currentTime = 0;
		button.dispatchEvent(new Event("click"));
		await Promise.resolve();
		expect(isRestoringAudioPosition(audio)).toBe(true);

		audio.readyState = 4;
		audio.seekable = ranges([[0, 100]]);
		fire("loadedmetadata");
		fire("seeked");
		expect(isRestoringAudioPosition(audio)).toBe(false);
		expect(audio.currentTime).toBe(92);

		clock = 95_000;
		audio.currentTime = 95;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);
		expect(events.filter((e) => e.event === "replay")).toHaveLength(0);

		// Ended song followed by eviction still emits a genuine replay when restarted from 0:00.
		audio.currentTime = 100;
		audio.ended = true;
		audio.paused = true;
		fire("ended");
		audio.ended = false;
		audio.readyState = 0;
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
