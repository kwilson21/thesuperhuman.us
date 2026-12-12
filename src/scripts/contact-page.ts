import { openMessages } from "~/scripts/form-messages";
import { greetingName } from "~/scripts/form-submission";

type TopicValue = "hiring" | "contract" | "general";

const TOPIC_LABELS: Record<Exclude<TopicValue, "contract">, string> = {
	hiring: "Hiring / full-time role",
	general: "General",
};

function contractErrorField(field: string): string {
	if (field === "appGoal" || field === "today") return "description";

	return field;
}

function isTopicValue(value: string | null): value is TopicValue {
	return value === "hiring" || value === "contract" || value === "general";
}

function isContactResult(value: unknown): value is {
	ok?: boolean;
	errors?: Record<string, string>;
	error?: string;
	brief?: unknown;
	clientCopyStatus?: unknown;
} {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBriefRecord(value: unknown): value is Record<string, string> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * /contact: unified message and software-contract form with progressive disclosure
 * and explicit Turnstile widget lifecycle.
 */
export function setupContactPage() {
	const form = document.querySelector<HTMLFormElement>("#contact-form");

	if (!form) return;

	const topicNode = form.querySelector("#cf-topic");

	// The DOM typing in use rejects HTMLSelectElement as querySelector's type argument, so it is narrowed instead.
	const topicSelect = topicNode instanceof HTMLSelectElement ? topicNode : null;

	const contractFields = form.querySelector<HTMLElement>(
		"[data-contract-fields]",
	);

	const announcement = form.querySelector<HTMLElement>(
		"[data-topic-announcement]",
	);

	const messageLabel = form.querySelector<HTMLElement>("[data-message-label]");
	const messageBox = form.querySelector<HTMLTextAreaElement>("#cf-description");

	const turnstileContainer = form.querySelector<HTMLElement>(
		"[data-contact-turnstile]",
	);

	const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
	const status = form.querySelector<HTMLElement>("[data-form-status]");
	const contactSuccess = document.getElementById("contact-success");
	const contractSuccess = document.getElementById("contract-success");

	if (!topicSelect || !button || !status || !contactSuccess || !contractSuccess)
		return;

	const errors = [...form.querySelectorAll<HTMLElement>("[data-form-error]")];
	const buttonLabel = button.textContent ?? "Send message";
	let pending = false;
	let submissionId = crypto.randomUUID();
	let turnstileWidget: string | undefined;

	button.disabled = form.dataset.available !== "true";

	const controlsFor = (name: string) =>
		[...form.elements].filter(
			(element): element is HTMLElement =>
				element instanceof HTMLElement && element.getAttribute("name") === name,
		);

	for (const error of errors) {
		error.id = `${form.id}-${error.dataset.formError}-error`;

		for (const control of controlsFor(error.dataset.formError ?? "")) {
			const description = control.getAttribute("aria-describedby");
			control.setAttribute(
				"aria-describedby",
				[description, error.id].filter(Boolean).join(" "),
			);
		}
	}

	function clearContractErrors() {
		if (!contractFields) return;

		for (const error of contractFields.querySelectorAll<HTMLElement>(
			"[data-form-error]",
		)) {
			error.textContent = "";
			error.hidden = true;
		}

		for (const control of contractFields.querySelectorAll("[aria-invalid]"))
			control.removeAttribute("aria-invalid");
	}

	function syncTopic(announce = false) {
		const isContract = topicSelect!.value === "contract";

		if (contractFields) contractFields.hidden = !isContract;

		if (messageLabel)
			messageLabel.textContent = isContract ? "Project overview" : "Message";

		if (messageBox)
			messageBox.placeholder = isContract
				? "What should it do, who is it for, and what does a useful first version look like?"
				: "What would you like to talk about?";

		if (!isContract) clearContractErrors();

		if (announce && announcement) {
			announcement.textContent = isContract
				? "Project type, timeline, and budget fields shown."
				: "Project type, timeline, and budget fields hidden.";
		}
	}

	const urlTopic = new URLSearchParams(window.location.search).get("topic");

	if (isTopicValue(urlTopic)) topicSelect.value = urlTopic;
	syncTopic(false);
	topicSelect.addEventListener("change", () => syncTopic(true));

	function renderTurnstile(sitekey: string) {
		const api = window.turnstile;

		if (turnstileWidget || !api || !turnstileContainer) return;
		turnstileWidget = api.render(turnstileContainer, { sitekey });

		const error = form!.querySelector<HTMLElement>(
			'[data-form-error="turnstileToken"]',
		);

		if (error) {
			error.textContent = "";
			error.hidden = true;
		}
	}

	function initTurnstile() {
		if (!turnstileContainer) return;

		const sitekey =
			turnstileContainer.dataset.turnstileSiteKey ??
			turnstileContainer.dataset.sitekey ??
			"";

		if (!sitekey) return;

		if (window.turnstile) {
			renderTurnstile(sitekey);

			return;
		}

		const existing = document.querySelector<HTMLScriptElement>(
			'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
		);

		if (existing) {
			existing.addEventListener(
				"load",
				() => {
					if (window.turnstile) renderTurnstile(sitekey);
				},
				{ once: true },
			);

			return;
		}

		const script = document.createElement("script");
		script.src =
			"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		script.async = true;
		script.defer = true;
		script.onload = () => {
			if (window.turnstile) renderTurnstile(sitekey);
		};

		script.onerror = () => {
			const error = form!.querySelector<HTMLElement>(
				'[data-form-error="turnstileToken"]',
			);

			if (error) {
				error.textContent =
					"The verification check did not load. Reload the page to try again, or email me directly.";
				error.hidden = false;
			}
		};

		document.head.appendChild(script);
	}

	initTurnstile();

	function showGeneralReceipt(email: string) {
		const reply = contactSuccess!.querySelector<HTMLElement>(
			"[data-contact-reply]",
		);

		const note = contactSuccess!.querySelector<HTMLElement>(
			"[data-contact-email-note]",
		);

		if (reply)
			reply.textContent =
				"Message sent. I reply personally, usually within one business day.";

		const trimmedEmail = email.trim();

		if (note && trimmedEmail) {
			note.textContent = `I’ll reply to ${trimmedEmail}. A short confirmation email should arrive soon. If it doesn’t, check your spam folder.`;
		}

		form!.hidden = true;
		contactSuccess!.hidden = false;
		contactSuccess!.focus();
	}

	function showContractReceipt(
		result: { brief?: unknown; clientCopyStatus?: unknown },
		sentName: string,
		sentEmail: string,
		sentId: string,
	) {
		const brief = isBriefRecord(result.brief) ? result.brief : {};
		const firstName = greetingName(brief.name || sentName);
		const recipient = brief.email || sentEmail.trim();

		const thanks = contractSuccess!.querySelector<HTMLElement>(
			"[data-contract-thanks]",
		);

		const copyStatus = contractSuccess!.querySelector<HTMLElement>(
			"[data-contract-copy-status]",
		);

		const refLine = contractSuccess!.querySelector<HTMLElement>(
			"[data-contract-ref]",
		);

		if (thanks) {
			thanks.textContent = `Thanks, ${firstName}. I’ll read it myself and reply within two business days.`;
		}

		if (copyStatus) {
			const sent = result.clientCopyStatus === "sent";
			const uncertain = result.clientCopyStatus === "uncertain";

			copyStatus.textContent = sent
				? `A copy is on its way to ${recipient}.`
				: uncertain
					? "Your copy should arrive shortly. If it doesn’t, your brief is still saved and I’ll still reply."
					: "I couldn’t send your copy just now, but your brief is saved and I’ll still reply.";
		}

		if (refLine) {
			refLine.textContent = `Brief reference: ${sentId}`;
			refLine.hidden = false;
		}

		form!.hidden = true;
		contractSuccess!.hidden = false;
		contractSuccess!.focus();
	}

	form.addEventListener("submit", async (event) => {
		event.preventDefault();

		if (pending || button.disabled) return;
		pending = true;
		button.disabled = true;
		button.textContent = "Sending…";
		form.setAttribute("aria-busy", "true");

		for (const error of errors) {
			error.textContent = "";
			error.hidden = true;
		}

		for (const control of form.querySelectorAll("[aria-invalid]"))
			control.removeAttribute("aria-invalid");

		openMessages(form, button, () => {
			status.textContent = "Sending…";
		});

		try {
			const data = new FormData(form);

			const topic = isTopicValue(topicSelect.value)
				? topicSelect.value
				: "general";

			const turnstileToken = String(data.get("cf-turnstile-response") ?? "");
			const name = String(data.get("name") ?? "");
			const email = String(data.get("email") ?? "");
			const company = String(data.get("company") ?? "");
			const rawMessage = String(data.get("description") ?? "");

			const isContract = topic === "contract";
			const endpoint = isContract ? "/api/software-inquiry" : "/api/contact";

			const body = isContract
				? (() => {
						const selectedPath =
							String(data.get("path") ?? "") === "workflow"
								? "workflow"
								: "webapp";

						const timing =
							String(data.get("timing") ?? "flexible") || "flexible";

						const budgetNote = String(data.get("budgetNote") ?? "");

						return JSON.stringify({
							path: selectedPath,
							name,
							email,
							company,
							timing,
							timingDate: "",
							timingReason: "",
							budgetStatus: "",
							budgetNote,
							approver: "",
							approverRole: "",
							...(selectedPath === "webapp"
								? { appGoal: rawMessage, firstVersion: "" }
								: { today: rawMessage, audience: "", firstResult: "" }),
							submissionId,
							turnstileToken,
						});
					})()
				: (() => {
						const generalTopic: Exclude<TopicValue, "contract"> =
							topic === "hiring" ? "hiring" : "general";

						const topicLabel = TOPIC_LABELS[generalTopic];

						const description =
							rawMessage.trim().length > 0
								? `[Topic: ${topicLabel}]\n\n${rawMessage}`
								: "";

						return JSON.stringify({
							name,
							email,
							company,
							description,
							turnstileToken,
						});
					})();

			const response = await fetch(endpoint, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body,
				keepalive: true,
				signal: AbortSignal.timeout(30_000),
			});

			const parsed: unknown = await response.json();
			const result = isContactResult(parsed) ? parsed : {};

			if (response.ok && result.ok === true) {
				const sentId = submissionId;
				submissionId = crypto.randomUUID();

				if (isContract) showContractReceipt(result, name, email, sentId);
				else showGeneralReceipt(email);

				return;
			}

			if (response.status === 409) submissionId = crypto.randomUUID();

			openMessages(form, button, () => {
				let firstInvalid: HTMLElement | undefined;
				let hasDisplayedErrors = false;
				const generalErrors: string[] = [];

				for (const [rawField, message] of Object.entries(result.errors ?? {})) {
					const field = contractErrorField(rawField);

					const error = errors.find(
						(element) => element.dataset.formError === field,
					);

					const controls = controlsFor(field);

					if (error) {
						error.textContent = message;
						error.hidden = false;
						hasDisplayedErrors = true;

						if (!controls.length) error.tabIndex = -1;
					}

					for (const control of controls)
						control.setAttribute("aria-invalid", "true");
					firstInvalid ??= controls[0] ?? error;

					if (!error && !controls.length) generalErrors.push(message);
				}

				status.textContent =
					generalErrors.join(" ") ||
					result.error ||
					(hasDisplayedErrors
						? "Please check the highlighted fields."
						: "We couldn’t confirm your message was sent. Try again or use email.");
				(firstInvalid ?? status).focus();
			});
		} catch {
			openMessages(form, button, () => {
				status.textContent =
					"We couldn’t confirm your message was sent. Your text is still here. Try again or use email.";
				status.focus();
			});
		} finally {
			pending = false;
			button.disabled = form.dataset.available !== "true";
			button.textContent = buttonLabel;
			form.removeAttribute("aria-busy");

			try {
				window.turnstile?.reset();
			} catch {
				/* Verification can still be loading. */
			}
		}
	});
}
