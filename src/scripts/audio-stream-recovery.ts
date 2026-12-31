import { isObject, isText } from "~/lib/type-guards";

type RecoveryEntry = {
	abort: () => void;
	isRestoring: () => boolean;
	position: () => number;
	setPosition: (time: number) => void;
};

const activeRecoveries = new WeakMap<HTMLMediaElement, RecoveryEntry>();

type Options = {
	maxRetries?: number;
	stallTimeoutMs?: number;
	now?: () => number;
	onSync?: (aborted: boolean) => void;
	onExhausted?: () => void;
};

/** True while stream recovery is restoring a non-zero position across reload. */
export const isRestoringAudioPosition = (media: HTMLMediaElement) =>
	Boolean(activeRecoveries.get(media)?.isRestoring());

/** Preserved playback position while evicted or recovering, else live currentTime. */
export const getAudioResumePosition = (media: HTMLMediaElement) =>
	activeRecoveries.get(media)?.position() ?? media.currentTime;

/** Abort any in-flight stream recovery on this element and restore mute state. */
export const abortAudioStreamRecovery = (media: HTMLMediaElement) =>
	activeRecoveries.get(media)?.abort();

/** Replace any pending recovery target after an explicit user or media switch. */
export const setAudioResumePosition = (media: HTMLMediaElement, time: number) =>
	activeRecoveries.get(media)?.setPosition(time);

/** Replace or add a monotonic cache-busting `?r=<stamp>` query parameter. */
export function cacheBustedSrc(baseSrc: string, stamp: number): string {
	if (!baseSrc || /^(?:blob|data):/i.test(baseSrc)) return baseSrc;

	const hashAt = baseSrc.indexOf("#");
	const head = hashAt < 0 ? baseSrc : baseSrc.slice(0, hashAt);
	const qAt = head.indexOf("?");
	const params = new URLSearchParams(qAt < 0 ? "" : head.slice(qAt + 1));
	params.set("r", String(stamp));

	return `${qAt < 0 ? head : head.slice(0, qAt)}?${params}${hashAt < 0 ? "" : baseSrc.slice(hashAt)}`;
}

/** Position-preserving stream recovery for evicted, errored, or stalled audio. */
export function createAudioStreamRecovery(
	audio: HTMLAudioElement,
	options: Options = {},
) {
	const maxRetries = options.maxRetries ?? 2;
	const stallMs = options.stallTimeoutMs ?? 4000;
	const now = options.now ?? (() => Date.now());
	const controller = new AbortController();
	const init = audio.readyState > 0 && !audio.ended ? audio.currentTime : 0;
	let lastKnown = Number.isFinite(init) ? init : 0;
	let hasLoaded = audio.readyState > 0 || lastKnown > 0;
	let attempts = 0;
	let lastStamp = 0;
	let gen = 0;
	let recovering = false;
	let suppressPause = false;
	let playPending = false;
	let resumeTarget: number | null = null;
	let seekIssued = false;
	let savedMuted: boolean | null = null;
	let stallTimer: ReturnType<typeof setTimeout> | undefined;
	let stallOrigin = 0;
	const url = () => audio.getAttribute("src") || audio.currentSrc || audio.src;
	const isActive = () => !audio.ended && (!audio.paused || playPending);

	const needsReload = () =>
		(audio.readyState === 0 && hasLoaded) ||
		Boolean(audio.error) ||
		audio.networkState === 3 ||
		resumeTarget !== null ||
		(lastKnown >= 0.5 && audio.currentTime < 0.5);

	const displayTime = () =>
		recovering || resumeTarget !== null || audio.readyState === 0
			? (resumeTarget ?? lastKnown)
			: audio.currentTime;

	const progressed = () =>
		!audio.paused &&
		!audio.ended &&
		!audio.seeking &&
		audio.readyState >= 2 &&
		audio.currentTime - stallOrigin >= 0.05;

	const clearStall = () => {
		clearTimeout(stallTimer);
		stallTimer = undefined;
	};

	const muteForSeek = () => {
		savedMuted ??= audio.muted;
		audio.muted = true;
	};

	const restoreMute = () => {
		if (savedMuted !== null) {
			const original = savedMuted;
			savedMuted = null;
			audio.muted = original;
		}
	};

	const ignoringPause = (fn: () => void) => {
		const hadPending = suppressPause;
		const wasPlaying = !audio.paused;
		let firedSync = false;

		const markSync = () => {
			firedSync = true;
		};

		suppressPause = true;
		audio.addEventListener("pause", markSync, { once: true });

		try {
			fn();
		} finally {
			audio.removeEventListener("pause", markSync);
			// Real browsers queue pause asynchronously on load()/pause(); keep suppressing
			// until that queued pause or a subsequent play arrives.
			suppressPause =
				!firedSync && (hadPending || (wasPlaying && audio.paused));
		}
	};

	const finish = (forceSync = false, aborted = false) => {
		const active = forceSync || recovering || stallTimer !== undefined;
		clearStall();
		seekIssued = false;
		recovering = false;
		restoreMute();

		if (active) options.onSync?.(aborted);
	};

	const completeRecovery = (rearm = true) => {
		resumeTarget = null;
		finish();
		savePos();

		if (rearm && isActive()) armStall(gen);
	};

	const stop = (exhausted = false, aborted = false) => {
		const wasPending = playPending;
		gen += 1;
		playPending = false;
		suppressPause = false;

		if (exhausted) ignoringPause(() => audio.pause());

		finish(wasPending, aborted);

		if (exhausted) options.onExhausted?.();
	};

	const savePos = (userSeek = false) => {
		if (recovering || audio.readyState === 0) return;

		hasLoaded = true;
		const t = audio.ended ? 0 : audio.currentTime;

		if (
			!Number.isFinite(t) ||
			(!userSeek &&
				(resumeTarget !== null ||
					audio.ended ||
					t <= 0 ||
					(lastKnown >= 0.5 && t < 0.5)))
		)
			return;

		if (userSeek) resumeTarget = null;
		lastKnown = t;
	};

	const trySeek = () => {
		hasLoaded ||= audio.readyState > 0;

		if (!recovering) return;

		if (audio.paused && !playPending) return finish();

		const r = audio.seekable;
		const wanted = resumeTarget;

		if (wanted === null || seekIssued || audio.readyState < 1 || !r?.length)
			return;

		const min = r.start(0);
		const end = r.end(r.length - 1);
		const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
		const need = dur > 0 ? Math.min(wanted, Math.max(0, dur - 0.5)) : wanted;

		if (!Number.isFinite(end - min) || end <= min || end < need) return;

		const cap = dur > 0 ? Math.min(end, dur) : end;
		const target = Math.max(min, Math.min(wanted, cap));
		seekIssued = true;

		if (Math.abs(audio.currentTime - target) <= 0.05) return completeRecovery();

		try {
			audio.currentTime = target;

			if (recovering || isActive()) armStall(gen);
		} catch {
			seekIssued = false;
		}
	};

	const setPosition = (time: number) => {
		if (!Number.isFinite(time) || time < 0) return;

		lastKnown = time;

		if (!recovering) {
			resumeTarget = null;

			if (stallTimer) armStall(gen, time);

			return;
		}

		resumeTarget = time;
		seekIssued = false;

		if (time === 0 && audio.currentTime <= 0.05) {
			completeRecovery();

			return;
		}

		muteForSeek();
		trySeek();
	};

	const retry = () => {
		if (attempts >= maxRetries || !url()) {
			stop(true);

			return false;
		}

		void attempt(true, true).catch(() => {});

		return true;
	};

	const armStall = (id: number, origin = audio.currentTime) => {
		clearStall();
		stallOrigin = origin;
		stallTimer = setTimeout(() => {
			stallTimer = undefined;

			if (id !== gen || audio.ended) return;

			if (audio.paused && !playPending) return finish();

			const seekReady =
				!recovering ||
				((resumeTarget === null || seekIssued) && audio.readyState >= 3);

			if (progressed() && seekReady) {
				attempts = 0;

				if (recovering) completeRecovery(false);

				return;
			}

			retry();
		}, stallMs);
	};

	const attempt = async (
		reload: boolean,
		background = false,
	): Promise<void> => {
		const id = ++gen;
		clearStall();
		playPending = true;

		if (reload) {
			const src = url();

			if (attempts >= maxRetries || !src) {
				stop(Boolean(src));

				throw new Error("Audio stream recovery failed");
			}

			attempts += 1;
			hasLoaded = true;
			lastStamp = Math.max(now(), lastStamp + 1);
			const target = resumeTarget ?? lastKnown;
			recovering = true;
			seekIssued = false;

			if (target > 0) {
				resumeTarget = target;
				muteForSeek();
			} else {
				resumeTarget = null;
				restoreMute();
			}

			try {
				ignoringPause(() => {
					audio.src = cacheBustedSrc(src, lastStamp);
					audio.load();
				});
			} catch (error) {
				stop(background);

				throw error;
			}

			if (id !== gen) return;
		}

		armStall(id);

		try {
			await audio.play();

			if (id !== gen) return;

			playPending = false;

			if (recovering && resumeTarget === null) completeRecovery();
			else if (recovering) trySeek();
			else options.onSync?.(false);
		} catch (error) {
			if (id !== gen) return;

			playPending = false;

			const name =
				isObject(error) && "name" in error && isText(error.name)
					? error.name
					: "";

			if (name === "AbortError") return stop();

			if (name !== "NotAllowedError" && attempts < maxRetries)
				return attempt(true, background);

			stop(background || name !== "NotAllowedError");

			throw error;
		}
	};

	const on = (el: EventTarget | undefined, type: string, fn: EventListener) =>
		el?.addEventListener(type, fn, { signal: controller.signal });

	const save = () => savePos();

	const onWait = () => {
		if (isActive() && !stallTimer) armStall(gen);
	};

	on(audio, "loadedmetadata", trySeek);
	on(audio, "durationchange", trySeek);
	on(audio, "canplay", trySeek);
	on(audio, "progress", trySeek);
	on(audio, "playing", trySeek);
	on(audio, "waiting", onWait);
	on(audio, "stalled", onWait);
	on(audio, "timeupdate", () => {
		if (recovering) return trySeek();

		savePos();

		if (stallTimer && progressed()) {
			clearStall();
			attempts = 0;
		}
	});
	on(audio, "seeking", () => savePos(true));
	on(audio, "seeked", () => {
		if (recovering) {
			if (seekIssued) completeRecovery();

			return;
		}

		savePos(true);

		if (stallTimer) armStall(gen);
	});
	on(audio, "play", () => {
		suppressPause = false;

		if (recovering || playPending) return;

		savePos();

		if (needsReload()) {
			attempts = 0;
			void attempt(true, true).catch(() => {});
		}
	});
	on(audio, "pause", () => {
		if (suppressPause) {
			suppressPause = false;

			return;
		}

		if (!audio.paused) return;

		savePos();

		if (recovering || playPending || stallTimer) stop();
	});
	on(audio, "ended", () => {
		attempts = 0;
		lastKnown = 0;
		resumeTarget = null;
		stop();
	});
	on(globalThis.document, "visibilitychange", () => {
		savePos();

		if (
			!globalThis.document?.hidden &&
			isActive() &&
			(audio.error || audio.readyState < 3)
		)
			onWait();
	});
	on(globalThis.window, "pagehide", save);
	on(globalThis.window, "pageshow", (e) => {
		savePos();

		if ("persisted" in e && Boolean(e.persisted)) attempts = 0;

		if (isActive() && (audio.error || audio.readyState < 3)) onWait();
	});
	on(globalThis.window, "online", () => {
		savePos();
		attempts = 0;

		if (isActive() && (audio.error || audio.readyState < 3)) retry();
	});

	const abort = () => stop(false, true);
	activeRecoveries.set(audio, {
		abort,
		isRestoring: () =>
			(recovering && resumeTarget !== null && resumeTarget > 0) ||
			(!audio.paused &&
				!recovering &&
				!playPending &&
				needsReload() &&
				(resumeTarget ?? lastKnown) > 0),
		position: displayTime,
		setPosition,
	});

	return {
		play: () => {
			savePos();
			attempts = 0;

			return attempt(needsReload());
		},
		abort,
		setPosition,
		handleError: () =>
			playPending || recovering || !audio.paused ? retry() : false,
		toggleMute: () => {
			if (savedMuted !== null) return (savedMuted = !savedMuted);

			return (audio.muted = !audio.muted);
		},
		isRecovering: () => recovering,
		isBusy: () => recovering || playPending,
		isTemporarilyMuted: () => savedMuted !== null,
		displayTime,
		lastKnownTime: () => resumeTarget ?? lastKnown,
		destroy: () => {
			abort();
			activeRecoveries.delete(audio);
			controller.abort();
		},
	};
}
