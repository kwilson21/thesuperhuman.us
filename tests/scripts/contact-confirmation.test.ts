import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupContactPage } from "~/scripts/contact-page";

const markup = readFileSync("src/components/ContactForm.astro", "utf8");

type StandInElement = {
	tagName: string;
	id?: string;
	name?: string;
	value: string;
	checked?: boolean;
	textContent: string;
	placeholder: string;
	hidden: boolean;
	disabled: boolean;
	tabIndex?: number;
	dataset: Record<string, string>;
	attrs: Record<string, string>;
	focus: ReturnType<typeof vi.fn>;
	setAttribute: (k: string, v: string) => void;
	getAttribute: (k: string) => string | null;
	removeAttribute: (k: string) => void;
	querySelectorAll?: (sel: string) => StandInElement[];
	addEventListener: (name: string, fn: (event: Event) => void) => void;
	dispatch: (name: string, event?: Event) => void;
};

function makeNode(
	tagName: string,
	initial: Partial<StandInElement> = {},
): StandInElement {
	const listeners = new Map<string, Array<(event: Event) => void>>();
	const attrs = new Map(Object.entries(initial.attrs ?? {}));
	const dataset = new Map(Object.entries(initial.dataset ?? {}));

	if (initial.name) attrs.set("name", initial.name);

	return {
		tagName,
		value: "",
		textContent: "",
		placeholder: "",
		hidden: false,
		disabled: false,
		dataset: Object.fromEntries(dataset),
		attrs: Object.fromEntries(attrs),
		focus: vi.fn(),
		setAttribute(k, v) {
			attrs.set(k, v);
		},
		getAttribute(k) {
			return attrs.get(k) ?? null;
		},
		removeAttribute(k) {
			attrs.delete(k);
		},
		addEventListener(name, fn) {
			const list = listeners.get(name) ?? [];
			list.push(fn);
			listeners.set(name, list);
		},
		dispatch(name, event = new Event(name)) {
			for (const fn of listeners.get(name) ?? []) fn(event);
		},
		...initial,
	};
}

class FakeSelect extends EventTarget {
	value: string;
	attrs: Record<string, string>;
	constructor(value = "general") {
		super();
		this.value = value;
		this.attrs = { name: "topic" };
	}
	setAttribute(k: string, v: string) {
		this.attrs[k] = v;
	}
	getAttribute(k: string) {
		return k in this.attrs ? this.attrs[k] : null;
	}
	removeAttribute(k: string) {
		delete this.attrs[k];
	}
}

function mount(search = "") {
	const fieldValues = new Map<string, string>([
		["name", "Alex Example"],
		["email", "alex@example.com"],
		["company", "Example Co"],
		["topic", "general"],
		["path", "webapp"],
		["timing", "month"],
		["budgetNote", "$4,000 fixed"],
		["description", "Interested in discussing an engineering role."],
		["cf-turnstile-response", "turnstile-token"],
	]);

	const topicSelect = new FakeSelect("general");
	const contractFields = makeNode("DIV", { hidden: true });
	const announcement = makeNode("P");
	const messageLabel = makeNode("LABEL", { textContent: "Message" });
	const messageBox = makeNode("TEXTAREA", { name: "description" });
	const nameBox = makeNode("INPUT", { name: "name" });
	const emailBox = makeNode("INPUT", { name: "email" });
	const pathBox = makeNode("INPUT", { name: "path", value: "webapp" });

	const turnstileContainer = makeNode("DIV", {
		dataset: { turnstileSiteKey: "site-key" },
	});

	const button = makeNode("BUTTON", { textContent: "Send message" });
	const status = makeNode("P");

	const errorNodes = [
		"name",
		"email",
		"company",
		"path",
		"timing",
		"budgetNote",
		"description",
		"turnstileToken",
	].map((field) =>
		makeNode("P", { hidden: true, dataset: { formError: field } }),
	);

	const contactReply = makeNode("P");
	const contactEmailNote = makeNode("P");

	const contactSuccess = Object.assign(makeNode("DIV", { hidden: true }), {
		querySelector: (sel: string) =>
			sel === "[data-contact-reply]"
				? contactReply
				: sel === "[data-contact-email-note]"
					? contactEmailNote
					: null,
	});

	const contractThanks = makeNode("P");
	const contractCopyStatus = makeNode("P");
	const contractRef = makeNode("P", { hidden: true });

	const contractSuccess = Object.assign(makeNode("DIV", { hidden: true }), {
		querySelector: (sel: string) =>
			sel === "[data-contract-thanks]"
				? contractThanks
				: sel === "[data-contract-copy-status]"
					? contractCopyStatus
					: sel === "[data-contract-ref]"
						? contractRef
						: null,
	});

	const elements: unknown[] = [
		nameBox,
		emailBox,
		topicSelect,
		pathBox,
		messageBox,
	];

	const form = Object.assign(
		makeNode("FORM", {
			id: "contact-form",
			dataset: { available: "true" },
		}),
		{
			elements,
			querySelector: (sel: string) => {
				if (sel === "#cf-topic") return topicSelect;

				if (sel === "[data-contract-fields]") return contractFields;

				if (sel === "[data-topic-announcement]") return announcement;

				if (sel === "[data-message-label]") return messageLabel;

				if (sel === "#cf-description") return messageBox;

				if (sel === "[data-contact-turnstile]") return turnstileContainer;

				if (sel === 'button[type="submit"]') return button;

				if (sel === "[data-form-status]") return status;

				const err = errorNodes.find(
					(n) => sel === `[data-form-error="${n.dataset.formError}"]`,
				);

				return err ?? null;
			},
			querySelectorAll: (sel: string) =>
				sel === "[data-form-error]" ? errorNodes : [],
		},
	);

	// Minimal global shims for HTMLElement / HTMLSelectElement / FormData
	const scripts = new Map<string, ReturnType<typeof makeNode>>();
	const turnstileReset = vi.fn();
	const turnstileRender = vi.fn(() => "widget-1");
	const fetchMock = vi.fn();
	const appendChild = vi.fn();

	vi.stubGlobal("HTMLElement", Object);
	vi.stubGlobal("HTMLSelectElement", FakeSelect);
	vi.stubGlobal("window", {
		location: { search },
		turnstile: { render: turnstileRender, reset: turnstileReset },
	});
	vi.stubGlobal(
		"FormData",
		class {
			get(key: string) {
				if (key === "topic") return topicSelect.value;

				return fieldValues.get(key) ?? "";
			}
		},
	);
	vi.stubGlobal("fetch", fetchMock);
	vi.stubGlobal("document", {
		head: { appendChild },
		createElement: (tag: string) => makeNode(tag.toUpperCase()),
		querySelector: (sel: string) =>
			sel === "#contact-form" ? form : (scripts.get(sel) ?? null),
		querySelectorAll: () => [],
		getElementById: (id: string) =>
			id === "contact-success"
				? contactSuccess
				: id === "contract-success"
					? contractSuccess
					: null,
	});

	contractFields.querySelectorAll = (sel: string) =>
		sel === "[data-form-error]"
			? errorNodes.filter((n) => n.dataset.formError === "path")
			: [];

	return {
		form,
		topicSelect,
		contractFields,
		announcement,
		messageLabel,
		messageBox,
		button,
		status,
		errorNodes,
		contactSuccess,
		contactReply,
		contactEmailNote,
		contractSuccess,
		contractThanks,
		contractCopyStatus,
		contractRef,
		turnstileRender,
		turnstileReset,
		fetchMock,
		fieldValues,
		async submit() {
			const event = new Event("submit");
			event.preventDefault = vi.fn();
			form.dispatch("submit", event);
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
			await Promise.resolve();
			await Promise.resolve();
		},
	};
}

// Type-safe helper on StandInElement
declare module "vitest" {}

beforeEach(() => {
	vi.restoreAllMocks();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

it("keeps unified receipt markup for both message and contract submissions", () => {
	expect(markup).toContain("<h3>Message sent.</h3>");
	expect(markup).toContain("<h3>Your brief is in.</h3>");
	expect(markup).toContain(
		"I reply with a fixed-price first milestone, or a question or two.",
	);
	expect(markup).not.toContain("contact-hold");
});

it("initializes contract fields progressively from ?topic=contract and topic changes", () => {
	const ui = mount("?topic=contract");
	setupContactPage();

	expect(ui.topicSelect.value).toBe("contract");
	expect(ui.contractFields.hidden).toBe(false);
	expect(ui.messageLabel.textContent).toBe("Project overview");
	expect(ui.turnstileRender).toHaveBeenCalledOnce();

	ui.topicSelect.value = "hiring";
	ui.topicSelect.dispatchEvent(new Event("change"));
	expect(ui.contractFields.hidden).toBe(true);
	expect(ui.messageLabel.textContent).toBe("Message");
	expect(ui.announcement.textContent).toBe(
		"Project type, timeline, and budget fields hidden.",
	);
});

it("submits hiring/general messages to /api/contact with a [Topic: ...] prefix and renders receipt", async () => {
	const ui = mount("?topic=hiring");
	ui.fetchMock.mockResolvedValueOnce({
		ok: true,
		status: 200,
		json: async () => ({ ok: true }),
	});
	setupContactPage();

	await ui.submit();

	expect(ui.fetchMock).toHaveBeenCalledWith(
		"/api/contact",
		expect.objectContaining({ method: "POST" }),
	);

	const body = JSON.parse(String(ui.fetchMock.mock.calls[0][1].body));
	expect(body.description).toContain("[Topic: Hiring / full-time role]");
	expect(body.description).toContain(
		"Interested in discussing an engineering role.",
	);
	expect(ui.form.hidden).toBe(true);
	expect(ui.contactSuccess.hidden).toBe(false);
	expect(ui.contactEmailNote.textContent).toContain("alex@example.com");
	expect(ui.turnstileReset).toHaveBeenCalled();
});

it("submits contract inquiries to /api/software-inquiry and renders personalized brief receipt", async () => {
	const ui = mount("?topic=contract");
	ui.fieldValues.set("path", "workflow");
	ui.fetchMock.mockResolvedValueOnce({
		ok: true,
		status: 200,
		json: async () => ({
			ok: true,
			brief: { name: "Alex Example", email: "alex@example.com" },
			clientCopyStatus: "sent",
		}),
	});
	setupContactPage();

	await ui.submit();

	expect(ui.fetchMock).toHaveBeenCalledWith(
		"/api/software-inquiry",
		expect.objectContaining({ method: "POST" }),
	);

	const body = JSON.parse(String(ui.fetchMock.mock.calls[0][1].body));
	expect(body.path).toBe("workflow");
	expect(body.today).toBe("Interested in discussing an engineering role.");
	expect(ui.form.hidden).toBe(true);
	expect(ui.contractSuccess.hidden).toBe(false);
	expect(ui.contractThanks.textContent).toBe(
		"Thanks, Alex. I’ll read it myself and reply within two business days.",
	);
	expect(ui.contractCopyStatus.textContent).toBe(
		"A copy is on its way to alex@example.com.",
	);
	expect(ui.contractRef.hidden).toBe(false);
	expect(ui.contractRef.textContent).toMatch(/^Brief reference: /);
});

it("maps contract appGoal errors to description and focuses first invalid control", async () => {
	const ui = mount("?topic=contract");
	ui.fetchMock.mockResolvedValueOnce({
		ok: false,
		status: 400,
		json: async () => ({
			ok: false,
			errors: { appGoal: "Tell me a bit about the project." },
		}),
	});
	setupContactPage();

	await ui.submit();

	const descError = ui.errorNodes.find(
		(n) => n.dataset.formError === "description",
	);

	expect(descError?.textContent).toBe("Tell me a bit about the project.");
	expect(descError?.hidden).toBe(false);
	expect(ui.status.textContent).toBe("Please check the highlighted fields.");
	expect(ui.form.hidden).toBe(false);
	expect(ui.contractSuccess.hidden).toBe(true);
});
