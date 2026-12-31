import { isObject, isText } from "~/lib/type-guards";
import { createAudioStreamRecovery } from "./audio-stream-recovery";

/** Native media remains the source of truth for every visible control. */
export function setupAudioControls() {
	document.querySelectorAll<HTMLElement>("[data-player]").forEach((root) => {
		const audio = root.querySelector<HTMLAudioElement>("audio")!;
		const controls = root.querySelector<HTMLElement>(".player-controls")!;
		const seek = root.querySelector<HTMLInputElement>("[data-seek]")!;
		const current = root.querySelector<HTMLElement>("[data-current-time]")!;
		const mute = root.querySelector<HTMLButtonElement>("[data-mute]")!;
		const status = root.querySelector<HTMLElement>("[data-media-status]")!;

		const buttons = [
			...document.querySelectorAll<HTMLButtonElement>("[data-audio-toggle]"),
		].filter((b) => b.dataset.audioToggle === audio.id);

		let requestId = 0;
		let activeRequest = 0;
		let failed = false;

		const format = (value: number) =>
			`${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;

		const muteLabel = (muted: boolean) =>
			`${muted ? "Unmute" : "Mute"} ${audio.getAttribute("aria-label")}`;

		const sync = () => {
			for (const button of buttons) {
				button.disabled = false;
				button.dataset.playing = String(!audio.paused);

				const label = audio.paused
					? button.dataset.playLabel!
					: button.dataset.pauseLabel!;

				button.setAttribute("aria-label", label);
				const text = button.querySelector("[data-action-label]");

				if (text) text.textContent = label;
			}

			if (Number.isFinite(audio.duration)) {
				seek.max = String(audio.duration);
				seek.disabled = false;
			}

			const time = recovery.displayTime();
			seek.value = String(time);
			seek.setAttribute("aria-valuetext", format(time));
			current.textContent = format(time);

			if (!recovery.isTemporarilyMuted()) {
				mute.setAttribute("aria-pressed", String(audio.muted));
				mute.setAttribute("aria-label", muteLabel(audio.muted));
			}
		};

		const setStatus = (text: string, isError = false) => {
			failed = isError;
			status.textContent = text;
		};

		const fail = () => {
			activeRequest = 0;
			setStatus("Audio is unavailable. Please try Play again.", true);
			sync();
		};

		const recovery = createAudioStreamRecovery(audio, {
			onSync: (aborted) => {
				if (aborted) activeRequest = 0;

				if (!recovery.isBusy() && (!failed || !audio.paused)) setStatus("");
				sync();
			},
			onExhausted: fail,
		});

		buttons.forEach((button) =>
			button.addEventListener("click", async () => {
				if (!audio.paused || activeRequest !== 0 || recovery.isBusy()) {
					activeRequest = 0;
					audio.pause();
					recovery.abort();
					setStatus("");
					sync();

					return;
				}

				const id = ++requestId;
				activeRequest = id;
				setStatus("Loading the song…");
				audio.dispatchEvent(new Event("music-request-play"));

				try {
					await recovery.play();

					if (activeRequest === id && !recovery.isBusy())
						status.textContent = "";
				} catch (error) {
					const name =
						isObject(error) && "name" in error && isText(error.name)
							? error.name
							: "";

					if (activeRequest === id && name !== "AbortError")
						setStatus("The song couldn’t start. Please try Play again.", true);
				} finally {
					if (activeRequest === id) activeRequest = 0;
					sync();
				}
			}),
		);
		seek.addEventListener("input", () => {
			const target = Number(seek.value);
			recovery.setPosition(target);
			audio.dispatchEvent(new Event("music-seek"));

			if (!recovery.isRecovering() && audio.readyState > 0) {
				try {
					audio.currentTime = target;
				} catch {
					/* Evicted media restores target after reload. */
				}
			}

			sync();
		});
		mute.addEventListener("click", () => {
			const muted = recovery.toggleMute();

			if (!recovery.isTemporarilyMuted()) return sync();

			mute.setAttribute("aria-pressed", String(muted));
			mute.setAttribute("aria-label", muteLabel(muted));
		});
		[
			"play",
			"pause",
			"ended",
			"timeupdate",
			"loadedmetadata",
			"durationchange",
			"volumechange",
		].forEach((event) => audio.addEventListener(event, sync));
		audio.addEventListener("waiting", () => {
			if (!audio.paused) setStatus("Buffering…");
		});
		audio.addEventListener("playing", () => {
			if (!recovery.isBusy()) setStatus("");
		});
		audio.addEventListener("ended", () => {
			activeRequest = 0;

			if (!failed) status.textContent = "";
		});
		audio.addEventListener("pause", () => {
			if (recovery.isBusy() || !audio.paused) return;
			activeRequest = 0;

			if (!failed) status.textContent = "";
		});
		audio.addEventListener("error", () => {
			if (!recovery.handleError()) fail();
		});
		controls.hidden = false;
		audio.controls = false;
		audio.hidden = true;
		sync();
	});
}
