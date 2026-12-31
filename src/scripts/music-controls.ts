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

			seek.value = String(audio.currentTime);
			seek.setAttribute("aria-valuetext", format(audio.currentTime));
			current.textContent = format(audio.currentTime);

			if (!recovery.isTemporarilyMuted()) {
				mute.setAttribute("aria-pressed", String(audio.muted));
				mute.setAttribute("aria-label", muteLabel(audio.muted));
			}
		};

		const recovery = createAudioStreamRecovery(audio, {
			onSync: (aborted) => {
				if (aborted) activeRequest = 0;

				if (!recovery.isRecovering()) status.textContent = "";
				sync();
			},
			onExhausted: () => {
				activeRequest = 0;
				status.textContent = "Audio is unavailable. Please try Play again.";
				sync();
			},
		});

		buttons.forEach((button) =>
			button.addEventListener("click", async () => {
				if (!audio.paused || activeRequest !== 0 || recovery.isRecovering()) {
					activeRequest = 0;
					audio.pause();
					recovery.abort();
					status.textContent = "";
					sync();

					return;
				}

				const id = ++requestId;
				activeRequest = id;
				status.textContent = "Loading the song…";
				audio.dispatchEvent(new Event("music-request-play"));

				try {
					await recovery.play();

					if (activeRequest === id && !recovery.isRecovering())
						status.textContent = "";
				} catch (error) {
					if (
						activeRequest === id &&
						!(error instanceof DOMException && error.name === "AbortError")
					)
						status.textContent =
							"The song couldn’t start. Please try Play again.";
				} finally {
					if (activeRequest === id) activeRequest = 0;
					sync();
				}
			}),
		);
		seek.addEventListener("input", () => {
			audio.currentTime = Number(seek.value);
			sync();
		});
		mute.addEventListener("click", () => {
			const muted = recovery.toggleMute();

			if (recovery.isTemporarilyMuted()) {
				mute.setAttribute("aria-pressed", String(muted));
				mute.setAttribute("aria-label", muteLabel(muted));

				return;
			}

			sync();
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
			if (!audio.paused) status.textContent = "Buffering…";
		});
		audio.addEventListener("playing", () => {
			if (!recovery.isRecovering()) status.textContent = "";
		});
		audio.addEventListener("pause", () => {
			if (recovery.isRecovering() || !audio.paused) return;
			activeRequest = 0;
			status.textContent = "";
		});
		audio.addEventListener("error", () => {
			if (recovery.handleError()) return;
			activeRequest = 0;
			status.textContent = "Audio is unavailable. Please try Play again.";
			sync();
		});
		controls.hidden = false;
		audio.controls = false;
		audio.hidden = true;
		sync();
	});
}
