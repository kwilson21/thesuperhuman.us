const recoveringMedia = new WeakSet<HTMLMediaElement>();
const recoveryAborters = new WeakMap<HTMLMediaElement, () => void>();

type Options = {
	maxRetries?: number;
	stallTimeoutMs?: number;
	now?: () => number;
	onSync?: () => void;
	onExhausted?: () => void;
};

/** True while stream recovery owns an audio.load() cycle on this element. */
export const isAudioStreamRecovering = (media: HTMLMediaElement) =>
	recoveringMedia.has(media);

/** Abort any in-flight stream recovery on this element and restore mute state. */
export const abortAudioStreamRecovery = (media: HTMLMediaElement) =>
	recoveryAborters.get(media)?.();

/** Replace or add a monotonic cache-busting `?r=<stamp>` query parameter. */
export function cacheBustedSrc(baseSrc: string, stamp: number): string {
	const abs = /^[a-z][a-z0-9+.-]*:/i.test(baseSrc);
	const url = new URL(baseSrc, abs ? undefined : "https://audio.local");
	url.searchParams.set("r", String(stamp));

	return abs
		? url.toString()
		: `${baseSrc.startsWith("//") ? `//${url.host}` : ""}${url.pathname}${url.search}${url.hash}`;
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
	let reloading = false;
	let playPending = false;
	let pendingSeek: number | null = null;
	let savedMuted: boolean | null = null;
	let stallTimer: ReturnType<typeof setTimeout> | undefined;
	let stallOrigin = 0;

	const finish = () => {
		clearTimeout(stallTimer);
		stallTimer = undefined;
		pendingSeek = null;
		recovering = false;
		recoveringMedia.delete(audio);

		if (savedMuted !== null) {
			const original = savedMuted;
			savedMuted = null;
			audio.muted = original;
		}

		options.onSync?.();
	};

	const stop = (exhausted = false) => {
		gen += 1;
		playPending = false;
		finish();

		if (!exhausted) return;

		audio.pause();
		options.onExhausted?.();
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

		const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
		const cap = dur > 0 ? Math.min(end, dur) : end;
		const target = Math.max(min, Math.min(pendingSeek, cap));
		pendingSeek = null;

		if (Math.abs(audio.currentTime - target) <= 0.05) return finish();

		try {
			audio.currentTime = target;
		} catch {
			pendingSeek = target;
		}
	};

	const retry = (): boolean => {
		if (attempts >= maxRetries) {
			stop(true);

			return false;
		}

		void attempt(true).catch((e) => {
			if (e instanceof Error && e.name === "NotAllowedError") stop(true);
		});

		return true;
	};

	const armStall = (id: number) => {
		clearTimeout(stallTimer);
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
		clearTimeout(stallTimer);
		stallTimer = undefined;

		if (reload) {
			const src = audio.getAttribute("src") || audio.currentSrc || audio.src;

			if (attempts >= maxRetries || !src) {
				stop(Boolean(src));

				throw new Error("Audio stream recovery failed");
			}

			attempts += 1;
			lastStamp = Math.max(now(), lastStamp + 1);
			recovering = true;
			recoveringMedia.add(audio);
			pendingSeek = lastKnown > 0 ? lastKnown : null;

			if (pendingSeek !== null) {
				if (savedMuted === null) savedMuted = audio.muted;
				audio.muted = true;
			}

			playPending = true;
			reloading = true;

			try {
				audio.src = cacheBustedSrc(src, lastStamp);
				audio.load();
			} finally {
				reloading = false;
			}
		}

		armStall(id);
		playPending = true;

		try {
			await audio.play();
			playPending = false;

			if (id !== gen) return;

			if (recovering && savedMuted === null) finish();
			else if (recovering) trySeek();
		} catch (error) {
			playPending = false;

			if (id !== gen) return;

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
			clearTimeout(stallTimer);
			stallTimer = undefined;
			attempts = 0;
		}
	});
	on(audio, "seeked", () => {
		if (!recovering || pendingSeek !== null) return savePos(true);

		finish();
		savePos();

		if (!audio.paused && !audio.ended) armStall(gen);
	});
	on(audio, "pause", () => {
		if (reloading || !audio.paused) return;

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
			if (!audio.paused && !audio.ended && !stallTimer) armStall(gen);
		});

	on(globalThis.document, "visibilitychange", () => savePos());
	on(globalThis.window, "pageshow", (e) => {
		savePos();

		if ("persisted" in e && Boolean(e.persisted)) attempts = 0;
	});
	on(globalThis.window, "online", () => {
		savePos();
		attempts = 0;

		if (!audio.paused && !audio.ended && (audio.error || audio.readyState < 3))
			retry();
	});

	const abort = () => stop();
	recoveryAborters.set(audio, abort);

	return {
		play: async () => {
			savePos();
			attempts = 0;
			const evicted = audio.readyState === 0 && (hasLoaded || lastKnown > 0);
			const broken = Boolean(audio.error) || audio.networkState === 3;
			await attempt(
				evicted || broken || (lastKnown >= 0.5 && audio.currentTime < 0.5),
			);
		},
		abort,
		handleError: () =>
			!playPending && !recovering && audio.paused ? false : retry(),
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
			recoveryAborters.delete(audio);
			controller.abort();
		},
	};
}
