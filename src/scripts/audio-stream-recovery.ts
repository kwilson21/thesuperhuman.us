type RecoveryEntry = { abort: () => void; isRestoring: () => boolean };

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

/** Abort any in-flight stream recovery on this element and restore mute state. */
export const abortAudioStreamRecovery = (media: HTMLMediaElement) =>
	activeRecoveries.get(media)?.abort();

/** Replace or add a monotonic cache-busting `?r=<stamp>` query parameter. */
export function cacheBustedSrc(baseSrc: string, stamp: number): string {
	if (/^(?:blob|data):/i.test(baseSrc)) return baseSrc;

	const abs = /^[a-z][a-z0-9+.-]*:/i.test(baseSrc);

	try {
		const url = new URL(baseSrc, abs ? undefined : "https://audio.local");
		url.searchParams.set("r", String(stamp));

		if (abs) return url.toString();

		const prefix = baseSrc.startsWith("//") ? `//${url.host}` : "";
		const path = baseSrc.startsWith("/") ? url.pathname : url.pathname.slice(1);

		return `${prefix}${path}${url.search}${url.hash}`;
	} catch {
		return baseSrc;
	}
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
	const opts = { signal: controller.signal };
	const init = audio.readyState > 0 && !audio.ended ? audio.currentTime : 0;
	let lastKnown = Number.isFinite(init) ? init : 0;
	let hasLoaded = audio.readyState > 0 || lastKnown > 0;
	let attempts = 0;
	let lastStamp = 0;
	let gen = 0;
	let recovering = false;
	let suppressPause = false;
	let playPending = false;
	let pendingSeek: number | null = null;
	let savedMuted: boolean | null = null;
	let stallTimer: ReturnType<typeof setTimeout> | undefined;
	let stallOrigin = 0;

	const sourceUrl = () =>
		audio.getAttribute("src") || audio.currentSrc || audio.src;

	const isPlaying = () => !audio.paused && !audio.ended;

	const clearStall = () => {
		clearTimeout(stallTimer);
		stallTimer = undefined;
	};

	const ignoringPause = (fn: () => void) => {
		suppressPause = true;

		try {
			fn();
		} finally {
			suppressPause = false;
		}
	};

	const finish = (forceSync = false, aborted = false) => {
		const active =
			forceSync ||
			recovering ||
			pendingSeek !== null ||
			savedMuted !== null ||
			stallTimer !== undefined;

		clearStall();
		pendingSeek = null;
		recovering = false;

		if (savedMuted !== null) {
			const original = savedMuted;
			savedMuted = null;
			audio.muted = original;
		}

		if (active) options.onSync?.(aborted);
	};

	const completeRecovery = () => {
		finish();

		if (isPlaying()) armStall(gen);
	};

	const stop = (exhausted = false, aborted = false) => {
		const wasPending = playPending;
		gen += 1;
		playPending = false;

		if (exhausted) ignoringPause(() => audio.pause());

		finish(wasPending, aborted);

		if (exhausted) options.onExhausted?.();
	};

	const savePos = (allowZero = false) => {
		if (recovering || audio.readyState === 0) return;

		hasLoaded = true;
		const t = audio.currentTime;

		if (audio.ended) {
			if (allowZero) lastKnown = 0;

			return;
		}

		if (
			Number.isFinite(t) &&
			(allowZero || (t > 0 && (lastKnown < 0.5 || t >= 0.5)))
		)
			lastKnown = t;
	};

	const trySeek = () => {
		if (!recovering || pendingSeek === null) return;

		if (audio.paused && !playPending) return finish();

		const r = audio.seekable;

		if (audio.readyState < 1 || !r?.length) return;

		const min = r.start(0);
		const end = r.end(r.length - 1);

		if (!Number.isFinite(min) || !Number.isFinite(end) || end <= min) return;

		const wanted = pendingSeek;
		const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
		const cap = dur > 0 ? Math.min(end, dur) : end;
		const target = Math.max(min, Math.min(wanted, cap));
		pendingSeek = null;

		if (Math.abs(audio.currentTime - target) <= 0.05) return completeRecovery();

		try {
			audio.currentTime = target;

			if (recovering || isPlaying()) armStall(gen);
		} catch {
			pendingSeek = wanted;
		}
	};

	const retry = (): boolean => {
		if (attempts >= maxRetries || !sourceUrl()) {
			stop(true);

			return false;
		}

		void attempt(true).catch((e) => {
			if (e instanceof Error && e.name === "NotAllowedError") stop(true);
		});

		return true;
	};

	const armStall = (id: number) => {
		clearStall();
		stallOrigin = audio.currentTime;
		stallTimer = setTimeout(() => {
			stallTimer = undefined;

			if (id !== gen || audio.ended) return;

			if (audio.paused && !playPending) return finish();

			if (
				recovering &&
				!audio.seeking &&
				audio.readyState >= 3 &&
				audio.currentTime > 0.05
			)
				return finish();

			if (!recovering && Math.abs(audio.currentTime - stallOrigin) >= 0.05)
				return void (attempts = 0);

			retry();
		}, stallMs);
	};

	const attempt = async (reload: boolean): Promise<void> => {
		const id = ++gen;
		clearStall();

		if (reload) {
			const src = sourceUrl();

			if (attempts >= maxRetries || !src) {
				stop(Boolean(src));

				throw new Error("Audio stream recovery failed");
			}

			attempts += 1;
			lastStamp = Math.max(now(), lastStamp + 1);
			const nextSrc = cacheBustedSrc(src, lastStamp);
			recovering = true;
			pendingSeek = lastKnown > 0 ? lastKnown : null;

			if (pendingSeek !== null) {
				if (savedMuted === null) savedMuted = audio.muted;
				audio.muted = true;
			}

			playPending = true;

			try {
				ignoringPause(() => {
					audio.src = nextSrc;
					audio.load();
				});
			} catch (error) {
				stop();

				throw error;
			}

			if (id !== gen) return;
		}

		armStall(id);
		playPending = true;

		try {
			await audio.play();

			if (id !== gen) return;

			playPending = false;

			if (recovering && savedMuted === null) completeRecovery();
			else if (recovering) trySeek();
		} catch (error) {
			if (id !== gen) return;

			playPending = false;
			const name = error instanceof Error ? error.name : "";

			if (name === "AbortError" || name === "NotAllowedError") {
				stop();

				if (name === "NotAllowedError") throw error;

				return;
			}

			if (attempts < maxRetries) return attempt(true);

			stop(true);

			throw error;
		}
	};

	const on = (el: EventTarget | undefined, type: string, fn: EventListener) =>
		el?.addEventListener(type, fn, opts);

	on(audio, "loadedmetadata", () => {
		hasLoaded = true;

		if (recovering && audio.paused && !playPending) finish();
		else trySeek();
	});

	for (const t of ["durationchange", "canplay", "progress", "playing"])
		on(audio, t, trySeek);

	on(audio, "timeupdate", () => {
		if (recovering) return trySeek();

		savePos();

		if (stallTimer && Math.abs(audio.currentTime - stallOrigin) >= 0.05) {
			clearStall();
			attempts = 0;
		}
	});
	on(audio, "seeking", () => savePos(true));
	on(audio, "seeked", () => {
		if (!recovering || pendingSeek !== null) return savePos(true);

		finish();
		savePos();

		if (isPlaying()) armStall(gen);
	});
	on(audio, "pause", () => {
		if (suppressPause || !audio.paused) return;

		savePos();

		if (recovering || playPending || stallTimer) stop();
	});
	on(audio, "ended", () => {
		attempts = 0;
		lastKnown = 0;
		stop();
	});

	for (const t of ["waiting", "stalled"])
		on(audio, t, () => {
			if (isPlaying() && !stallTimer) armStall(gen);
		});

	on(globalThis.document, "visibilitychange", () => savePos());
	on(globalThis.window, "pagehide", () => savePos());
	on(globalThis.window, "pageshow", (e) => {
		savePos();

		if ("persisted" in e && Boolean(e.persisted)) attempts = 0;
	});
	on(globalThis.window, "online", () => {
		savePos();
		attempts = 0;

		if (isPlaying() && (audio.error || audio.readyState < 3)) retry();
	});

	const abort = () => stop(false, true);
	activeRecoveries.set(audio, {
		abort,
		isRestoring: () => recovering && savedMuted !== null,
	});

	return {
		play: () => {
			savePos();
			attempts = 0;
			const evicted = audio.readyState === 0 && (hasLoaded || lastKnown > 0);
			const broken = Boolean(audio.error) || audio.networkState === 3;

			return attempt(
				evicted || broken || (lastKnown >= 0.5 && audio.currentTime < 0.5),
			);
		},
		abort,
		handleError: () =>
			suppressPause || (!playPending && !recovering && audio.paused)
				? false
				: retry(),
		toggleMute: () => {
			if (savedMuted !== null) return (savedMuted = !savedMuted);

			audio.muted = !audio.muted;

			return audio.muted;
		},
		isRecovering: () => recovering,
		isTemporarilyMuted: () => savedMuted !== null,
		lastKnownTime: () => lastKnown,
		destroy: () => {
			abort();
			activeRecoveries.delete(audio);
			controller.abort();
		},
	};
}
