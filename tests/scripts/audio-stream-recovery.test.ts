import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	abortAudioStreamRecovery,
	cacheBustedSrc,
	createAudioStreamRecovery,
	getAudioResumePosition,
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
	asyncPause?: boolean;
};

type RecoveryOpts = Parameters<typeof createAudioStreamRecovery>[1];

const ranges = (list: Array<readonly [number, number]>): TimeRanges => ({
	length: list.length,
	start: (i: number) => list[i][0],
	end: (i: number) => list[i][1],
});

let doc: EventTarget;
let win: EventTarget;
const cleanups: Array<() => void> = [];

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
			const wasPlaying = !audio.paused;
			audio.currentTime = 0;
			audio.readyState = 0;
			audio.error = null;
			rejectPending?.(new DOMException("Aborted", "AbortError"));
			rejectPending = undefined;

			if (wasPlaying && audio.asyncPause) {
				audio.paused = true;
				setTimeout(() => target.dispatchEvent(new Event("pause")), 0);
			}

			audio.onLoad?.();
		}),
		pause: vi.fn(() => {
			const playing = !audio.paused;
			audio.paused = true;

			if (!playing) return;

			if (audio.asyncPause)
				setTimeout(() => target.dispatchEvent(new Event("pause")), 0);
			else target.dispatchEvent(new Event("pause"));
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

	const evict = () => {
		fire("pause");
		audio.readyState = 0;
		audio.currentTime = 0;
	};

	const ready = (seekable: Array<readonly [number, number]> = [[0, 100]]) => {
		audio.readyState = 3;
		audio.seekable = ranges(seekable);
		fire("loadedmetadata");
	};

	return { audio, loads, hangOnce, fire, evict, ready };
}

function makeRecovery(init: Partial<FakeAudio> = {}, opts?: RecoveryOpts) {
	const f = fakeAudio(init);
	const recovery = createAudioStreamRecovery(f.audio, opts);
	cleanups.push(recovery.destroy);

	return { ...f, recovery };
}

function mountControls(audio: FakeAudio, withVideo = false) {
	const el = (hidden = true, videoTrigger?: string) =>
		Object.assign(new EventTarget(), {
			disabled: false,
			max: "100",
			value: "0",
			textContent: "",
			hidden,
			setAttribute: vi.fn(),
			querySelector: () => null,
			dataset: {
				audioToggle: audio.id,
				playLabel: "Play",
				pauseLabel: "Pause",
				videoTrigger: videoTrigger ?? "",
			},
		});

	const button = el();
	const seek = el();
	const status = el();
	const mute = el();

	const rootNodes = new Map<string, EventTarget>([
		["audio", audio],
		["[data-seek]", seek],
		["[data-media-status]", status],
		["[data-mute]", mute],
	]);

	const root = { querySelector: (s: string) => rootNodes.get(s) ?? el() };

	const video = withVideo
		? fakeAudio({ id: "video-el", tagName: "VIDEO", dataset: {}, hidden: true })
				.audio
		: null;

	const videoTrigger = el(true, "video-old-news");

	const stageNodes = new Map<string, EventTarget | null>([
		["video", video],
		["audio", audio],
		["[data-poster]", el(false)],
		["[data-video-status]", el(false)],
	]);

	const stage = video
		? {
				id: "video-old-news",
				getBoundingClientRect: () => ({ bottom: 0 }),
				scrollIntoView: vi.fn(),
				querySelector: (s: string) => stageNodes.get(s) ?? null,
			}
		: null;

	const docLists = new Map<
		string,
		Array<EventTarget | typeof root | NonNullable<typeof stage>>
	>([
		["audio,video", video ? [audio, video] : [audio]],
		["audio", [audio]],
		["[data-player]", [root]],
		["[data-audio-toggle]", [button]],
		["[data-video-stage]", stage ? [stage] : []],
		["[data-video-trigger]", stage ? [videoTrigger] : []],
	]);

	Object.assign(doc, {
		querySelectorAll: (s: string) => docLists.get(s) ?? [],
	});

	const click = () => button.dispatchEvent(new Event("click"));

	const scrub = (seconds: number) => {
		seek.value = String(seconds);
		seek.dispatchEvent(new Event("input"));
	};

	return { button, seek, status, mute, click, scrub, video, videoTrigger };
}

beforeEach(() => {
	vi.useFakeTimers();
	doc = new EventTarget();
	win = new EventTarget();
	vi.stubGlobal("document", doc);
	vi.stubGlobal("window", win);
});

afterEach(() => {
	for (const fn of cleanups.splice(0)) fn();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("audio stream recovery", () => {
	it("cache-busts monotonically and preserves lastKnownTime across lifecycle events", () => {
		for (const [src, stamp, out] of [
			["/music/file/a/master", 10, "/music/file/a/master?r=10"],
			[
				"/music/file/a/master?v=1&r=10#t=5",
				11,
				"/music/file/a/master?v=1&r=11#t=5",
			],
			["https://audio.example/a.mp3?r=1", 2, "https://audio.example/a.mp3?r=2"],
			["//audio.example/a.mp3", 3, "//audio.example/a.mp3?r=3"],
			["audio/a.mp3?v=1", 3, "audio/a.mp3?v=1&r=3"],
			["blob:https://audio.example/id", 4, "blob:https://audio.example/id"],
		] as const)
			expect(cacheBustedSrc(src, stamp)).toBe(out);

		const { audio, fire, evict, recovery } = makeRecovery({
			currentTime: 42.5,
		});

		evict();
		doc.dispatchEvent(new Event("visibilitychange"));
		win.dispatchEvent(new Event("pagehide"));
		fire("timeupdate");
		win.dispatchEvent(
			Object.assign(new Event("pageshow"), { persisted: true }),
		);
		win.dispatchEvent(new Event("online"));
		expect(recovery.lastKnownTime()).toBe(42.5);

		audio.readyState = 4;
		audio.currentTime = 0;
		fire("seeking");
		expect(recovery.lastKnownTime()).toBe(0);

		audio.currentTime = 80;
		fire("timeupdate");
		audio.ended = true;
		fire("ended");
		expect(recovery.lastKnownTime()).toBe(0);
	});

	it("recovers evicted streams with empty/progressive/unknown-duration seekable deferral, temporary mute, and online retry", async () => {
		const { audio, loads, fire, evict, recovery } = makeRecovery(
			{ currentTime: 55 },
			{ now: () => 1000 },
		);

		evict();
		audio.seekable = ranges([]);
		audio.duration = Number.NaN;
		audio.onLoad = () => {
			audio.readyState = 1;
			fire("loadedmetadata");
		};

		await recovery.play();
		expect(loads).toEqual(["/music/file/old-news/master?r=1000"]);
		expect(isRestoringAudioPosition(audio)).toBe(true);
		expect(audio.muted).toBe(true);

		// Partial seekable with unknown duration (NaN) or known duration must defer instead of seeking to 10s.
		audio.seekable = ranges([[0, 10]]);
		fire("progress");
		expect(audio.currentTime).toBe(0);
		audio.duration = 100;
		fire("durationchange");
		expect(audio.currentTime).toBe(0);

		expect(recovery.toggleMute()).toBe(true);
		audio.seekable = ranges([[0, 100]]);
		fire("canplay");
		expect(audio.currentTime).toBe(55);
		fire("seeked");
		expect(isRestoringAudioPosition(audio)).toBe(false);
		expect(audio.muted).toBe(true);

		audio.readyState = 1;
		win.dispatchEvent(new Event("online"));
		await Promise.resolve();
		expect(loads).toHaveLength(2);
	});

	it("bounds retries, preserves mute/position on exhaustion, and notifies exhaustion on background load errors", async () => {
		for (const muted of [false, true]) {
			const onExhausted = vi.fn();
			// SAFETY: recovery checks MediaError truthiness only.
			const error = { code: 2 } as MediaError;

			const f = makeRecovery(
				{ currentTime: 30, muted },
				{ maxRetries: 2, now: () => 5000, onExhausted },
			);

			f.fire("pause");
			f.audio.error = error;
			f.audio.playImpl = () => {
				f.audio.paused = false;
				f.audio.readyState = 3;
				f.audio.currentTime = 0.8;

				return Promise.reject(new Error("Network"));
			};

			await expect(f.recovery.play()).rejects.toThrow("Network");
			expect(f.loads).toEqual([
				"/music/file/old-news/master?r=5000",
				"/music/file/old-news/master?r=5001",
			]);
			expect(onExhausted).toHaveBeenCalledOnce();
			expect(f.recovery.isRecovering()).toBe(false);
			expect(f.audio.muted).toBe(muted);
			expect(f.audio.paused).toBe(true);
			expect(f.recovery.lastKnownTime()).toBe(30);
		}

		// Background retry whose audio.load() throws calls onExhausted cleanly instead of swallowing.
		const bgExhausted = vi.fn();

		const bg = makeRecovery(
			{ currentTime: 20, paused: false },
			{ stallTimeoutMs: 200, onExhausted: bgExhausted },
		);

		bg.audio.onLoad = () => {
			throw new Error("Load failed");
		};

		bg.fire("stalled");
		await vi.advanceTimersByTimeAsync(200);
		expect(bgExhausted).toHaveBeenCalledOnce();
		expect(bg.recovery.isRecovering()).toBe(false);
		expect(bg.audio.muted).toBe(false);

		const noSrcExhausted = vi.fn();

		const empty = makeRecovery(
			{ src: "", paused: false },
			{ onExhausted: noSrcExhausted },
		);

		expect(empty.recovery.handleError()).toBe(false);
		expect(noSrcExhausted).toHaveBeenCalledOnce();
	});

	it("re-arms seek budget, checks stallOrigin progress, preserves unresolved targets, and honors user scrubs", async () => {
		const f = makeRecovery(
			{ readyState: 3, currentTime: 64 },
			{ stallTimeoutMs: 500, now: () => 2000 },
		);

		f.fire("pause");
		f.hangOnce();
		const p = f.recovery.play();
		await vi.advanceTimersByTimeAsync(500);
		await p;
		expect(f.loads).toEqual(["/music/file/old-news/master?r=2000"]);

		// Slow metadata (450ms) + seek gets a fresh 500ms budget; stalling at 64s with !seeking retries (not false finish).
		await vi.advanceTimersByTimeAsync(450);
		f.ready();
		expect(f.audio.currentTime).toBe(64);
		await vi.advanceTimersByTimeAsync(200);
		expect(f.loads).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(300);
		expect(f.loads).toEqual([
			"/music/file/old-news/master?r=2000",
			"/music/file/old-news/master?r=2001",
		]);

		// Pausing during deferred seek past 0.5s preserves 64s across visibilitychange and the next play().
		f.audio.readyState = 3;
		f.audio.currentTime = 0.8;
		f.audio.pause();
		expect(f.recovery.isRecovering()).toBe(false);
		expect(f.audio.muted).toBe(false);
		doc.dispatchEvent(new Event("visibilitychange"));
		expect(f.recovery.lastKnownTime()).toBe(64);

		await f.recovery.play();
		expect(f.loads).toHaveLength(3);
		f.ready();
		expect(f.audio.currentTime).toBe(64);

		// Missed seeked with genuine progress past stallOrigin (64 -> 64.4) finishes cleanly.
		f.audio.currentTime = 64.4;
		await vi.advanceTimersByTimeAsync(500);
		expect(f.recovery.isRecovering()).toBe(false);
		expect(f.audio.muted).toBe(false);
		expect(f.loads).toHaveLength(3);

		// User scrub during active recovery replaces resumeTarget instead of yanking back to 64s.
		f.evict();
		f.audio.seekable = ranges([]);
		await f.recovery.play();
		f.recovery.setPosition(22);
		f.ready();
		expect(f.audio.currentTime).toBe(22);
		f.fire("seeked");
		expect(f.recovery.isRecovering()).toBe(false);

		// Non-recovering seeked during active stall watchdog refreshes full 500ms budget.
		f.fire("waiting");
		await vi.advanceTimersByTimeAsync(400);
		f.audio.currentTime = 30;
		f.fire("seeked");
		await vi.advanceTimersByTimeAsync(300);
		expect(f.loads).toHaveLength(4);
	});

	it("retries empty seekable without losing position and enforces all cleanup invariants", async () => {
		const onExhausted = vi.fn();

		const u = makeRecovery(
			{ currentTime: 35 },
			{ maxRetries: 2, stallTimeoutMs: 200, now: () => 3000, onExhausted },
		);

		u.evict();
		u.audio.seekable = ranges([]);
		await u.recovery.play();
		u.audio.readyState = 3;
		u.audio.currentTime = 0.4;
		await vi.advanceTimersByTimeAsync(200);
		expect(u.loads).toEqual([
			"/music/file/old-news/master?r=3000",
			"/music/file/old-news/master?r=3001",
		]);
		u.audio.readyState = 3;
		u.audio.currentTime = 0.4;
		await vi.advanceTimersByTimeAsync(200);
		expect(onExhausted).toHaveBeenCalledOnce();
		expect(u.recovery.isRecovering()).toBe(false);
		expect(u.audio.muted).toBe(false);
		expect(u.audio.paused).toBe(true);
		expect(u.recovery.lastKnownTime()).toBe(35);

		// Passive metadata-only load never leaves recovering stuck true.
		const passive = makeRecovery({ readyState: 0 });
		passive.audio.readyState = 1;
		passive.fire("loadedmetadata");
		expect(passive.recovery.isRecovering()).toBe(false);

		// Abort while paused restores mute state and clears recovering.
		const paused = makeRecovery({ currentTime: 40 });
		paused.evict();
		paused.audio.playImpl = () =>
			new Promise<void>(() => {
				paused.audio.paused = true;
			});

		void paused.recovery.play();
		expect(paused.recovery.isRecovering()).toBe(true);
		expect(paused.audio.muted).toBe(true);
		paused.recovery.abort();
		expect(paused.recovery.isRecovering()).toBe(false);
		expect(paused.audio.muted).toBe(false);

		// NotAllowedError restores mute state without extra retries.
		const blocked = makeRecovery({ currentTime: 25 }, { maxRetries: 2 });
		blocked.evict();
		blocked.audio.playImpl = () =>
			Promise.reject(new DOMException("Blocked", "NotAllowedError"));
		await expect(blocked.recovery.play()).rejects.toThrow("Blocked");
		expect(blocked.loads).toHaveLength(1);
		expect(blocked.recovery.isRecovering()).toBe(false);
		expect(blocked.audio.muted).toBe(false);

		// Synchronous abort during audio.load() skips audio.play() and restores mute state.
		const syncAbort = makeRecovery({ currentTime: 25 });
		syncAbort.evict();
		syncAbort.audio.onLoad = () => syncAbort.recovery.abort();
		await syncAbort.recovery.play();
		expect(syncAbort.audio.play).not.toHaveBeenCalled();
		expect(syncAbort.recovery.isRecovering()).toBe(false);
		expect(syncAbort.audio.muted).toBe(false);

		// Initial preload="none" failure marks element loaded so next Play reloads freshly.
		const cold = makeRecovery({ readyState: 0 }, { maxRetries: 1 });
		cold.audio.playImpl = () => Promise.reject(new Error("Offline"));
		await expect(cold.recovery.play()).rejects.toThrow("Offline");
		expect(cold.loads).toHaveLength(1);
		cold.audio.playImpl = undefined;
		await cold.recovery.play();
		expect(cold.loads).toHaveLength(2);
	});

	it("preserves loading/error status across early seeked, out-of-order retry settle, seek scrub, and async browser pause", async () => {
		const { audio, loads, fire, ready } = fakeAudio({
			currentTime: 48,
			asyncPause: true,
		});

		const { seek, status, click, scrub } = mountControls(audio);

		const pending: Array<{
			resolve: () => void;
			reject: (reason: DOMException) => void;
		}> = [];

		audio.playImpl = () =>
			new Promise<void>((resolve, reject) => {
				audio.paused = true;
				pending.push({ resolve, reject });
			});

		setupAudioControls();
		audio.readyState = 0;
		audio.currentTime = 0;

		// Early seeked before play() resolves keeps loading status and re-arms stall watchdog.
		click();
		expect(status.textContent).toBe("Loading the song…");
		audio.currentTime = 0.4;
		fire("timeupdate");
		expect(seek.value).toBe("48");
		ready();
		fire("seeked");
		expect(audio.currentTime).toBe(48);
		expect(audio.muted).toBe(false);
		expect(status.textContent).toBe("Loading the song…");

		// Retry completing BEFORE superseded pending[0] settles still clears loading status immediately.
		await vi.advanceTimersByTimeAsync(4000);
		expect(loads).toHaveLength(2);
		ready();
		fire("seeked");
		expect(status.textContent).toBe("Loading the song…");
		audio.paused = false;
		pending[1].resolve();
		await Promise.resolve();
		expect(status.textContent).toBe("");
		pending[0].reject(new DOMException("Aborted", "AbortError"));
		await Promise.resolve();

		// Exhausting retries with spec-compliant async pause preserves "Audio is unavailable..." status.
		audio.playImpl = () => {
			audio.paused = false;

			return Promise.resolve();
		};

		audio.seekable = ranges([]);
		audio.readyState = 0;
		audio.currentTime = 0;
		fire("stalled");
		await vi.advanceTimersByTimeAsync(4000);
		await vi.advanceTimersByTimeAsync(4000);
		await vi.advanceTimersByTimeAsync(4000);
		expect(status.textContent).toBe(
			"Audio is unavailable. Please try Play again.",
		);
		// Queued async pause event fires on next timer tick and must not erase the error status.
		await vi.advanceTimersByTimeAsync(10);
		expect(status.textContent).toBe(
			"Audio is unavailable. Please try Play again.",
		);

		// Dragging the seek slider while evicted updates the resume target and keeps slider position visible before Play.
		audio.readyState = 0;
		audio.currentTime = 0;
		scrub(15);
		expect(seek.value).toBe("15");
		audio.playImpl = undefined;
		click();
		await vi.advanceTimersByTimeAsync(0);
		ready();
		expect(audio.currentTime).toBe(15);
		fire("seeked");
		expect(status.textContent).toBe("");

		// Background retry where load() queues async pause before NotAllowedError keeps unavailable status.
		audio.playImpl = () =>
			Promise.reject(new DOMException("Blocked", "NotAllowedError"));
		fire("error");
		await vi.advanceTimersByTimeAsync(10);
		expect(status.textContent).toBe(
			"Audio is unavailable. Please try Play again.",
		);

		// Direct Play NotAllowedError keeps start-failed status even if an async pause fires after.
		click();
		await vi.advanceTimersByTimeAsync(0);
		fire("pause");
		expect(status.textContent).toBe(
			"The song couldn’t start. Please try Play again.",
		);

		// Play -> Pause -> Play while old play() rejects late must not clobber the new request.
		audio.playImpl = () =>
			new Promise<void>((resolve, reject) => {
				audio.paused = true;
				pending.push({ resolve, reject });
			});
		click();
		click();
		expect(status.textContent).toBe("");
		click();
		expect(status.textContent).toBe("Loading the song…");
		pending[2].reject(new DOMException("Aborted", "AbortError"));
		await Promise.resolve();
		await Promise.resolve();
		ready([]);
		expect(status.textContent).toBe("Loading the song…");
		expect(isRestoringAudioPosition(audio)).toBe(true);
		abortAudioStreamRecovery(audio);
		expect(status.textContent).toBe("");
		expect(isRestoringAudioPosition(audio)).toBe(false);
	});

	it("suppresses false replay telemetry, counts genuine post-eviction replays, and keeps video-to-audio switch position", async () => {
		const events: Array<{ event: string; playthroughId: string }> = [];
		let clock = 0;
		vi.stubGlobal("performance", { now: () => clock });
		vi.stubGlobal("location", { search: "" });
		vi.stubGlobal("innerHeight", 800);
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_u: string, init?: { body?: string }) => {
				if (init?.body) events.push(JSON.parse(init.body));

				return { ok: true, status: 200 };
			}),
		);

		const { audio, loads, fire, ready } = fakeAudio({
			currentTime: 0,
			duration: 100,
		});

		const { click, scrub, video, videoTrigger } = mountControls(audio, true);
		setupMusicPlayback();

		click();
		await Promise.resolve();
		clock = 92_000;
		audio.currentTime = 92;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);
		expect(events.some((e) => e.event === "complete")).toBe(true);
		const firstId = events[0].playthroughId;

		// Evicted mid-song recovery at 92s suppresses false replay telemetry.
		click();
		audio.readyState = 0;
		audio.currentTime = 0;
		click();
		await Promise.resolve();
		expect(isRestoringAudioPosition(audio)).toBe(true);

		ready();
		fire("seeked");
		expect(isRestoringAudioPosition(audio)).toBe(false);
		expect(audio.currentTime).toBe(92);

		clock = 95_000;
		audio.currentTime = 95;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);
		expect(events.filter((e) => e.event === "replay")).toHaveLength(0);

		// Switching to lyric video during deferred audio recovery and returning keeps the video's position (Greptile P1).
		click();
		audio.readyState = 0;
		audio.currentTime = 0;
		audio.seekable = ranges([]);
		click();
		await Promise.resolve();
		audio.readyState = 3;
		audio.currentTime = 0.8;

		videoTrigger.dispatchEvent(new Event("click"));
		await Promise.resolve();
		expect(video!.currentTime).toBe(95);
		expect(isRestoringAudioPosition(audio)).toBe(false);
		video!.currentTime = 75;

		const loadsBeforeReturn = loads.length;
		click();
		await Promise.resolve();
		expect(loads).toHaveLength(loadsBeforeReturn);
		expect(audio.currentTime).toBe(75);

		// Returning from video after audio was evicted reloads to the video's 82s position, not the old 95s target.
		videoTrigger.dispatchEvent(new Event("click"));
		await Promise.resolve();
		video!.currentTime = 82;
		audio.readyState = 0;
		audio.currentTime = 0;
		click();
		await Promise.resolve();
		ready();
		expect(audio.currentTime).toBe(82);
		fire("seeked");

		// Scrubbing evicted audio while video was last active overrides video's position on Play.
		videoTrigger.dispatchEvent(new Event("click"));
		await Promise.resolve();
		video!.currentTime = 88;
		audio.readyState = 0;
		audio.currentTime = 0;
		scrub(18);
		click();
		await Promise.resolve();
		ready();
		expect(audio.currentTime).toBe(18);
		fire("seeked");

		// Direct hardware Play on a completed evicted track restores position without emitting a false replay.
		click();
		audio.readyState = 0;
		audio.currentTime = 0;
		audio.paused = false;
		fire("play");
		await Promise.resolve();
		ready();
		expect(audio.currentTime).toBe(18);
		fire("seeked");
		expect(events.filter((e) => e.event === "replay")).toHaveLength(0);

		// Ended song followed by eviction still emits a genuine replay when restarted from 0:00.
		audio.currentTime = 100;
		audio.ended = true;
		audio.paused = true;
		fire("ended");
		audio.ended = false;
		audio.readyState = 0;
		audio.currentTime = 0;
		click();
		await Promise.resolve();
		clock = 96_000;
		audio.currentTime = 1;
		fire("timeupdate");
		await vi.advanceTimersByTimeAsync(0);

		const replays = events.filter((e) => e.event === "replay");
		expect(replays).toHaveLength(1);
		expect(replays[0].playthroughId).not.toBe(firstId);
	});

	it("preserves seeks during zero-start reloads, resets mute on zero-scrub retry, absorbs async load pause, handles cross-realm errors, and recovers direct play", async () => {
		// Greptile P1 (r5111622329): dragging seek to a nonzero target during a reload starting at 0 must mute and defer until seekable.
		const zero = makeRecovery(
			{ readyState: 0, currentTime: 0, seekable: ranges([]) },
			{ now: () => 6000 },
		);

		zero.audio.readyState = 3;
		zero.fire("loadedmetadata");
		zero.evict();

		let resolvePlay!: () => void;
		zero.audio.playImpl = () =>
			new Promise<void>((resolve) => {
				zero.audio.paused = false;
				resolvePlay = resolve;
			});

		const zeroPlay = zero.recovery.play();
		expect(zero.loads).toEqual(["/music/file/old-news/master?r=6000"]);
		expect(zero.audio.muted).toBe(false);

		// User scrubs to 35s while play() is pending and seekable is empty.
		zero.recovery.setPosition(35);
		expect(zero.audio.muted).toBe(true);
		expect(zero.recovery.isRecovering()).toBe(true);
		expect(isRestoringAudioPosition(zero.audio)).toBe(true);
		expect(zero.recovery.displayTime()).toBe(35);

		// play() resolves before seekable populates: must stay recovering and muted instead of dropping 35s.
		resolvePlay();
		await zeroPlay;
		expect(zero.recovery.isRecovering()).toBe(true);
		expect(zero.audio.muted).toBe(true);
		expect(zero.recovery.lastKnownTime()).toBe(35);

		zero.ready([[0, 100]]);
		expect(zero.audio.currentTime).toBe(35);
		zero.fire("seeked");
		expect(zero.recovery.isRecovering()).toBe(false);
		expect(zero.audio.muted).toBe(false);

		// Symmetric case: scrubbing to 0 mid-recovery while currentTime > 0.05 restores mute when retry reloads at 0.
		zero.evict();
		zero.audio.seekable = ranges([]);
		zero.audio.playImpl = undefined;
		await zero.recovery.play();
		zero.audio.readyState = 3;
		zero.audio.currentTime = 0.4;
		zero.recovery.setPosition(0);
		await vi.advanceTimersByTimeAsync(4000);
		expect(zero.audio.muted).toBe(false);
		expect(zero.recovery.isRecovering()).toBe(false);

		// Async browser pause queued by audio.load() must not abort retry before an async play() failure settles.
		const bgExhausted = vi.fn();

		const asyncFail = makeRecovery(
			{ currentTime: 40, paused: false, asyncPause: true },
			{ maxRetries: 1, stallTimeoutMs: 200, onExhausted: bgExhausted },
		);

		asyncFail.audio.playImpl = () =>
			new Promise<void>((_resolve, reject) => {
				setTimeout(() => reject({ name: "NotAllowedError" }), 20);
			});

		asyncFail.fire("stalled");
		await vi.advanceTimersByTimeAsync(200);
		// Tick 0 fires queued pause from audio.load(); tick 20 rejects play() with cross-realm NotAllowedError.
		await vi.advanceTimersByTimeAsync(50);
		expect(asyncFail.loads).toHaveLength(1);
		expect(bgExhausted).toHaveBeenCalledOnce();
		expect(asyncFail.recovery.isRecovering()).toBe(false);
		expect(asyncFail.audio.muted).toBe(false);

		// Cross-realm AbortError and NotAllowedError (non-Error objects) do not trigger extra retries or start-failed status.
		const cross = fakeAudio({ currentTime: 20 });
		const crossUi = mountControls(cross.audio);
		setupAudioControls();
		cross.evict();
		cross.audio.playImpl = () => Promise.reject({ name: "AbortError" });
		crossUi.click();
		await Promise.resolve();
		await Promise.resolve();
		expect(cross.loads).toHaveLength(1);
		expect(crossUi.status.textContent).toBe("");
		expect(cross.audio.muted).toBe(false);

		// Direct browser play() (e.g. hardware media key) on an evicted track recovers saved position instead of wiping it.
		const direct = makeRecovery({ currentTime: 52 }, { now: () => 9000 });
		direct.evict();
		expect(getAudioResumePosition(direct.audio)).toBe(52);
		direct.audio.paused = false;
		direct.fire("play");
		expect(direct.loads).toEqual(["/music/file/old-news/master?r=9000"]);
		expect(direct.audio.muted).toBe(true);
		direct.ready([[0, 100]]);
		expect(direct.audio.currentTime).toBe(52);
		direct.fire("seeked");
		expect(direct.audio.muted).toBe(false);
		expect(direct.recovery.isRecovering()).toBe(false);

		// Visibility return while active and unready arms the stall watchdog and recovers cleanly.
		direct.audio.readyState = 1;
		doc.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(4000);
		expect(direct.loads).toHaveLength(2);
	});

	it("clears prior failure status when direct hardware play recovers across an evicted stream", async () => {
		const directErr = fakeAudio({ currentTime: 42 });
		const directErrUi = mountControls(directErr.audio);
		setupAudioControls();

		directErr.fire("loadedmetadata");
		directErr.fire("error");
		expect(directErrUi.status.textContent).toBe(
			"Audio is unavailable. Please try Play again.",
		);

		directErr.evict();
		directErr.audio.seekable = ranges([]);
		directErr.audio.paused = false;
		directErr.fire("play");
		directErr.fire("playing");
		await Promise.resolve();

		directErr.ready([[0, 100]]);
		directErr.fire("seeked");

		expect(directErr.audio.currentTime).toBe(42);
		expect(directErr.audio.muted).toBe(false);
		expect(directErrUi.status.textContent).toBe("");
	});
});
