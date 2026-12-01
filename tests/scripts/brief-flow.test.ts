import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { setupSuggestionPass } from "~/scripts/brief-suggestion-pass";
import {
	type BriefBoardCore,
	type InterpretAnswer,
	createBriefBoardCore,
} from "~/scripts/brief-board-core";
import {
	BOARD_STORAGE_KEY,
	answerCard,
	keepCard,
	laneChanges,
	laneFull,
	laneLabels,
	setAside,
} from "~/lib/brief-board";

class Node extends EventTarget {
	dataset: Record<string, string> = {};
	attrs: Record<string, string> = {};
	hidden = false;
	disabled = false;
	name = "";
	value = "";
	checked = false;
	type = "";
	required = false;
	maxLength = -1;
	textContent = "";
	placeholder = "";
	scrollTop = 0;
	style = { height: "" };
	offsetHeight = 200;
	clientHeight = 198;
	scrollHeight = 198;
	selectionStart = 0;
	selectionEnd = 0;
	children: Node[] = [];
	parentElement!: Node;
	section!: Node;
	nodes: Record<string, Node> = {};
	inputs: Node[] = [];
	focus = vi.fn();
	getAttribute(key: string) {
		return key === "name" ? this.name : (this.attrs[key] ?? null);
	}
	hasAttribute(key: string) {
		return key in this.attrs;
	}
	setAttribute(key: string, value: string) {
		this.attrs[key] = value;
	}
	removeAttribute(key: string) {
		delete this.attrs[key];
	}
	appendChild(node: Node) {
		this.children.push(node);

		return node;
	}
	replaceChildren(...nodes: Node[]) {
		this.children = nodes;
	}
	contains(node: Node) {
		return Object.values(this.nodes).includes(node);
	}
	closest() {
		return this.section;
	}
	querySelector(selector: string): Node | null {
		return this.nodes[selector] ?? null;
	}
	querySelectorAll(selector: string): Node[] {
		if (selector === "input, textarea") return this.inputs;

		return selector === "[data-form-error]"
			? Object.entries(this.nodes)
					.filter(([key]) => key.startsWith("[data-form-error="))
					.map(([, value]) => value)
			: [];
	}
	setSelectionRange(start: number, end: number) {
		this.selectionStart = start;
		this.selectionEnd = end;
	}
	checkValidity() {
		return (
			(!this.required || !!this.value) &&
			(this.type !== "email" || /.+@.+\..+/.test(this.value)) &&
			(this.type !== "number" || this.value === "" || Number(this.value) >= 0)
		);
	}
}

class Input extends Node {}

class Textarea extends Node {}

/** The form's controls: an array that the test gives the namedItem lookup of HTMLFormControlsCollection. */
type Elements = Node[] & { namedItem?: (key: string) => Node | undefined };

let form: Node & { elements: Elements },
	steps: Node[],
	controls: Node[],
	store: Map<string, string>,
	dots: Node[],
	kicker: Node;

let core: BriefBoardCore;

let observed: (records: { target: Node }[]) => void = () => {};

const make = (name = "", type = "", value = "") => {
	const node = new Input();
	Object.assign(node, { name, type, value });

	return node;
};

function fire(
	node: Node,
	event: string,
	props: Partial<
		Pick<KeyboardEvent, "ctrlKey" | "isComposing" | "key" | "keyCode">
	> & {
		pointerType?: string;
	} = {},
) {
	const message = new Event(event, { cancelable: true });
	Object.assign(message, props);
	node.dispatchEvent(message);

	return message;
}

function fill(name: string, value: string) {
	const node = controls.find((node) => node.name === name)!;
	node.value = value;
	node.setSelectionRange(value.length, value.length);
	fire(node, "input");
	// The page listens on the form, where an input event arrives with the box as its target.
	const message = new Event("input");
	Object.defineProperty(message, "target", { value: node });
	form.dispatchEvent(message);

	return node;
}

const field = (name: string) => controls.find((node) => node.name === name)!;

function click(selector: string) {
	fire(form.nodes[selector], "click");
}

// A path choice is a pointer choice (pointerdown first) unless a test chooses it with the keyboard.
function choose(name: string, value: string, pointer = true) {
	const node = controls.find(
		(node) => node.name === name && node.value === value,
	)!;

	if (name === "path" && pointer) fire(form, "pointerdown");
	controls
		.filter((node) => node.name === name)
		.forEach((node) => (node.checked = node.value === value));
	fire(form, "input");
	const message = new Event("change");
	Object.defineProperty(message, "target", { value: node });
	form.dispatchEvent(message);
}

const chooseByKey = (value: string) => {
	fire(form, "keydown", { key: "ArrowDown" });
	choose("path", value, false);
};

const current = () => steps.findIndex((node) => !node.hidden);

const backToStart = () => {
	while (current() > 0) click("[data-back]");
};

const visibleDots = () => dots.map((item) => item.hidden);

/** The silent pass, granted at once unless a test supplies its own. */
const grantedPass: typeof setupSuggestionPass = () => async () => true;

// requestedPath is the radio checked when the script starts; linkedPath is the path the link named,
// which the page renders as data-linked-path. They differ when a browser restores a radio on reload.
async function setup(
	requestedPath?: string,
	startSuggestionPass = grantedPass,
	linkedPath: string | null | undefined = requestedPath,
	// With the board, the page has the outline's three lane screens (data-step 9 to 11) and answers the board's route
	// with `interpret`; without it the page is as the server renders it with the switch off.
	board?: {
		interpret: (body: string, signal: AbortSignal) => Promise<InterpretAnswer>;
		// The page's board refuses to leave a lane screen with words it cannot add; the core alone has no editors.
		leaveField?: (core: BriefBoardCore) => boolean;
		// What the page's fields hold for a lane's notes while they are edited together.
		typedNotes?: (lane: string) => Record<string, string>;
		typedAnswers?: (lane: string) => Record<string, string>;
	},
) {
	form = Object.assign(new Node(), { elements: [] });
	form.dataset.available = "false";

	if (linkedPath) form.dataset.linkedPath = linkedPath;

	if (board) form.dataset.board = "true";
	steps = Array.from({ length: board ? 12 : 9 }, () => new Node());
	controls = [];

	for (const section of steps) section.nodes.h1 = new Node();

	for (const index of [1, 2]) {
		const section = steps[index],
			box = new Textarea();

		box.name = "";
		box.required = index === 1;
		box.section = section;
		box.attrs["data-answer"] = "";
		controls.push(box);

		for (const selector of [
			"[data-accept-hint]",
			"[data-answer-label]",
			"[data-question-hint]",
			"[data-accept]",
			"[data-suggestions-toggle]",
			"[data-suggestions-disclosure]",
			"[data-suggestions-off]",
			"[data-ghost-prefix]",
			"[data-ghost-text]",
			"[data-examples-list]",
		])
			section.nodes[selector] = new Node();
		section.nodes["[data-ghost-prefix]"].parentElement = new Node();
		section.nodes["[data-examples-list]"].hidden = true;
		section.nodes["[data-examples-toggle]"] = Object.assign(new Node(), {
			section,
			textContent: "See example answers",
		});
		section.nodes["[data-answer]"] = box;
		section.nodes.textarea = box;
		section.inputs = [box];
		section.nodes["[data-form-error]"] = new Node();
	}

	// Website-only screens: the link and notes (no suggestions) and who keeps it up to date.
	const website = steps[7],
		currentUrl = make("currentUrl", "url"),
		existing = new Textarea();

	existing.name = "existing";

	const updates = ["self", "help", "unsure"].map((value) =>
		make("updates", "radio", value),
	);

	website.inputs = [currentUrl, existing];
	website.nodes.currentUrl = currentUrl;
	website.nodes.existing = existing;
	steps[8].inputs = updates;
	controls.push(
		make("path", "radio", "website"),
		make("path", "radio", "webapp"),
		make("path", "radio", "workflow"),
		make("timing", "radio", "flexible"),
		make("timing", "radio", "date"),
		make("timing", "radio", "asap"),
		make("timingDate", "date"),
		make("budgetNote", "number"),
		make("name"),
		make("email", "email"),
		make("company"),
		currentUrl,
		existing,
		...updates,
	);
	controls.find((node) => node.name === "timing")!.checked = true;
	controls
		.filter((node) => node.name === "path")
		.forEach((node) => (node.checked = node.value === requestedPath));
	steps[4].inputs = [controls.find((node) => node.name === "budgetNote")!];

	for (const key of [
		"[data-next]",
		"[data-back]",
		"[type=submit]",
		"[data-form-status]",
		"[data-send-reassurance]",
		"[data-review]",
		"[data-date-field]",
		"[data-timing-hint]",
	])
		form.nodes[key] = new Node();
	form.nodes['button[type="submit"]'] = form.nodes["[type=submit]"];

	const skips = [2, 4, 7].map((i) => {
		const node = new Node();
		steps[i].nodes["[data-skip]"] = node;

		return node;
	});

	for (const node of controls) {
		const error = new Node();
		error.dataset.formError = node.name;
		form.nodes[`[data-form-error="${node.name}"]`] = error;
	}

	if (board) {
		for (const i of [9, 10, 11])
			steps[i].nodes["[data-board-write]"] = new Node();
	}

	form.querySelector = (selector: string): Node | null => {
		// A question's error paragraph follows the question it is configured for.
		const match = selector.match(/^\[data-form-error="(.+)"\]$/);

		const remapped = match
			? steps
					.map((node) => node.nodes["[data-form-error]"])
					.find((error) => error?.dataset.formError === match[1])
			: undefined;

		return remapped ?? form.nodes[selector] ?? null;
	};

	form.querySelectorAll = (selector: string) => {
		if (selector === "input, textarea, button")
			return [
				...controls,
				form.nodes["[data-back]"],
				form.nodes["[data-next]"],
				form.nodes["[type=submit]"],
				...skips,
				...form.nodes["[data-review]"].children
					.flatMap((node) => node.children)
					.filter((node) => node.type === "button"),
			];

		if (selector === "[data-step]") return steps;

		if (selector === "[data-answer]")
			return steps.slice(1, 3).map((node) => node.nodes["[data-answer]"]);

		if (selector === "[data-skip]") return skips;

		if (selector === "[data-board-write]")
			return steps.slice(9).map((node) => node.nodes[selector]);

		if (
			[
				"[data-suggestions-toggle]",
				"[data-suggestions-disclosure]",
				"[data-suggestions-off]",
			].includes(selector)
		)
			return steps.slice(1, 3).map((node) => node.nodes[selector]);

		if (selector === "[data-ghost-prefix], [data-ghost-text]")
			return steps
				.slice(1, 3)
				.flatMap((node) => [
					node.nodes["[data-ghost-prefix]"],
					node.nodes["[data-ghost-text]"],
				]);

		if (selector === "[data-examples-toggle]")
			return steps.slice(1, 3).map((node) => node.nodes[selector]);

		if (selector === "[data-accept]" || selector === "[data-accept-hint]")
			return steps.slice(1, 3).map((node) => node.nodes[selector]);

		if (selector === "[data-form-error]")
			return Object.entries(form.nodes)
				.filter(([key]) => key.startsWith("[data-form-error="))
				.map(([, value]) => value);
		const match = selector.match(/^\[name="(.+)"\]$/);

		return match ? controls.filter((node) => node.name === match[1]) : [];
	};

	form.elements = controls;
	form.elements.namedItem = (key: string) =>
		controls.find((node) => node.name === key && node.type !== "radio");
	vi.stubGlobal("HTMLElement", Node);
	vi.stubGlobal("HTMLInputElement", Input);
	vi.stubGlobal("HTMLTextAreaElement", Textarea);
	vi.stubGlobal(
		"FormData",
		class {
			get(name: string) {
				return (
					controls.find(
						(node) =>
							node.name === name &&
							!node.disabled &&
							(node.type !== "radio" || node.checked),
					)?.value ?? null
				);
			}
		},
	);
	vi.stubGlobal("window", new EventTarget());
	vi.stubGlobal(
		"MutationObserver",
		class {
			constructor(callback: typeof observed) {
				observed = callback;
			}
			observe() {}
		},
	);
	// The progress dots mirror the page: eight items, each with a visually hidden label.
	dots = Array.from({ length: board ? 11 : 8 }, () => {
		const item = new Node();
		item.nodes[".sr-only"] = new Node();

		return item;
	});
	kicker = new Node();
	vi.stubGlobal("document", {
		querySelector: (selector: string) =>
			selector === "[data-brief-kicker]" ? kicker : null,
		querySelectorAll: (selector: string) =>
			selector === ".intake-progress li" ? dots : [],
		getElementById: () => new Node(),
		createElement: () => new Node(),
		createTextNode: (text: string) =>
			Object.assign(new Node(), { textContent: text }),
	});
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json({ suggestion: " in a spreadsheet" })),
	);
	const { setupSoftwareInquiry } = await import("~/scripts/software-inquiry");
	// SAFETY: setupSoftwareInquiry and the helpers it passes form to read only dataset, id, elements, getAttribute, querySelector, querySelectorAll and addEventListener from form; the fake Node supplies each except id, which reads undefined, and its elements is a plain array, so form cannot be typed as an HTMLFormElement.
	setupSoftwareInquiry(
		form as never,
		startSuggestionPass,
		board
			? (options) => {
					core = createBriefBoardCore({
						...options,
						interpret: board.interpret,
						typedNotes: board.typedNotes,
						typedAnswers: board.typedAnswers,
					});

					const { leaveField } = board;

					return leaveField
						? { ...core, leaveField: () => leaveField(core) }
						: core;
				}
			: undefined,
	);
}

// Every flow can schedule suggestions; keep old forms from calling the next test's fetch.
beforeEach(async () => {
	vi.useFakeTimers();
	store = new Map();
	await setup();
});

afterEach(() => {
	vi.clearAllTimers();
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("enforces required answers, traverses all questions, Back and individual summary Edit", () => {
	click("[data-next]");
	expect(current()).toBe(0);
	choose("path", "workflow");
	expect(current()).toBe(1);
	click("[data-next]");
	expect(current()).toBe(1);
	fill("today", "We track clients.");
	click("[data-next]");
	expect(current()).toBe(2);
	click("[data-back]");
	expect(current()).toBe(1);
	click("[data-next]");
	fire(steps[2].nodes["[data-skip]"], "click");
	expect(current()).toBe(3);
	choose("timing", "date");
	click("[data-next]");
	expect(current()).toBe(3);
	fill("timingDate", "2027-01-01");
	click("[data-next]");
	expect(current()).toBe(4);
	fire(steps[4].nodes["[data-skip]"], "click");
	expect(current()).toBe(5);
	click("[data-next]");
	expect(current()).toBe(5);
	fill("name", "Alex");
	fill("email", "bad");
	click("[data-next]");
	expect(current()).toBe(5);
	fill("email", "alex@example.com");
	click("[data-next]");
	expect(current()).toBe(6);
	const rows = form.nodes["[data-review]"].children;
	expect(rows.map((node) => node.textContent)).toContain("2027-01-01");
	expect(rows.map((node) => node.textContent).join(" ")).not.toMatch(
		/First result|Budget|Company/,
	);
	fire(rows[3].children[1], "click");
	expect(current()).toBe(1);
	expect(steps[1].nodes.h1.focus).toHaveBeenCalled();
});

it("restores untrimmed answers, step and identity and supports keyboard continuation", async () => {
	choose("path", "webapp");
	fill("appGoal", "An idea with space ");
	const saved = JSON.parse(store.get("software-brief-draft")!);
	await setup();
	expect(current()).toBe(1);
	expect(field("appGoal").value).toBe("An idea with space ");
	fire(form, "keydown", { ctrlKey: true, key: "Enter" });
	expect(current()).toBe(2);
	expect(JSON.parse(store.get("software-brief-draft")!).submissionId).toBe(
		saved.submissionId,
	);
});

it("suggests only after a pause and accepts Tab, arrow and the accessible button explicitly", async () => {
	vi.useFakeTimers();
	choose("path", "workflow");
	const box = fill("today", "We track new clients");
	const chip = steps[1].nodes["[data-accept]"];
	await vi.advanceTimersByTimeAsync(399);
	expect(fetch).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(box.value).toBe("We track new clients");
	expect(chip.hidden).toBe(false);
	expect(chip.attrs["aria-label"]).toBe("Add suggestion: in a spreadsheet");
	expect(
		fire(box, "keydown", { key: "Tab", isComposing: false }).defaultPrevented,
	).toBe(true);
	expect(box.value).toBe("We track new clients in a spreadsheet");
	await vi.advanceTimersByTimeAsync(400);
	fire(box, "keydown", { key: "ArrowRight" });
	expect(box.value).toBe(
		"We track new clients in a spreadsheet in a spreadsheet",
	);
	await vi.advanceTimersByTimeAsync(400);
	fire(chip, "click");
	expect(box.value).toBe(
		"We track new clients in a spreadsheet in a spreadsheet in a spreadsheet",
	);
});

it("ignores suggestions when typing, moving the cursor or switching questions, and remembers off", async () => {
	vi.useFakeTimers();
	choose("path", "workflow");
	const box = fill("today", "We track new clients");
	await vi.advanceTimersByTimeAsync(400);
	fire(box, "keydown", { key: "x" });
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(true);
	fill("today", "We track other clients");
	box.selectionStart = 0;
	fire(box, "select");
	await vi.advanceTimersByTimeAsync(400);
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(true);
	fire(steps[1].nodes["[data-suggestions-toggle]"], "click");
	expect(steps[1].nodes["[data-suggestions-disclosure]"].hidden).toBe(true);
	expect(steps[1].nodes["[data-suggestions-off]"].hidden).toBe(false);
	await setup();
	expect(steps[1].nodes["[data-suggestions-toggle]"].textContent).toBe(
		"Turn on",
	);
});

it("never sends contact fields, and only supplies earlier project answers for question three", async () => {
	vi.useFakeTimers();
	choose("path", "workflow");
	fill("name", "Private");
	fill("email", "private@example.com");
	fill("company", "Private");
	fill("today", "We track new clients");
	await vi.advanceTimersByTimeAsync(400);
	expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))).toEqual({
		question: "What happens today?",
		text: "We track new clients",
		earlier: { path: "workflow" },
	});
	click("[data-next]");
	fill("firstResult", "A simpler way to");
	await vi.advanceTimersByTimeAsync(400);
	expect(
		JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]!.body)).earlier,
	).toEqual({ path: "workflow", today: "We track new clients" });
});

it("keeps writing with unavailable browser storage", async () => {
	await setup();
	vi.stubGlobal("localStorage", {
		getItem: () => {
			throw new Error();
		},
		setItem: () => {
			throw new Error();
		},
	});
	choose("path", "workflow");
	fill("today", "We track clients");
	click("[data-next]");
	expect(current()).toBe(2);
});

it("discloses browser drafts and Workers AI accurately, with reassurance only at send", () => {
	const privacy = readFileSync("src/pages/privacy.astro", "utf8");

	for (const sentence of [
		"isn’t used to train models without your explicit consent",
		"The name, email and company fields are never sent for suggestions.",
		"Neither are a website brief’s link and notes on what you already have; those boxes show no suggestions.",
		"Anything you type in a box that shows suggestions is sent, even if you don’t accept one.",
		"You can turn suggestions off",
		"in your browser",
		"strictly necessary security cookie that expires after 30 minutes",
		"Updated November 22, 2026",
		"kept for up to two days",
		"Project brief suggestions use",
		"While you write a project brief,",
		"Project briefs, including website briefs, include the project answers you enter, an optional link to your current website, your name, email and optional company, and the timing and optional budget you choose to share. I use them to review your project, including any current site you link to, and reply to you.",
	])
		expect(privacy).toContain(sentence);
	expect(privacy).not.toContain("Software brief suggestions use");
	expect(privacy).not.toContain("While you write a software brief");
	expect(privacy).not.toContain("Updated October 10, 2026");
	expect(privacy).not.toContain("Updated October 29, 2026");
	expect(privacy).not.toContain("approximate counter");
	expect(
		readFileSync("src/pages/software/start.astro", "utf8").match(
			/No booking or payment at this stage\./g,
		),
	).toHaveLength(1);
});

it("preserves drafts on failed delivery and clears them after a saved receipt", async () => {
	choose("path", "workflow");
	fill("today", "We track clients");
	click("[data-next]");
	fire(steps[2].nodes["[data-skip]"], "click");
	click("[data-next]");
	fire(steps[4].nodes["[data-skip]"], "click");
	fill("name", "Alex");
	fill("email", "alex@example.com");
	click("[data-next]");
	form.dataset.available = "true";
	form.nodes["[type=submit]"].disabled = false;
	vi.mocked(fetch).mockResolvedValueOnce(
		Response.json({ ok: false, error: "Try again." }, { status: 503 }),
	);
	fire(form, "submit");
	await vi.waitFor(() =>
		expect(form.nodes["[data-form-status]"].textContent).toBe("Try again."),
	);
	expect(store.has("software-brief-draft")).toBe(true);
	vi.stubGlobal("document", { querySelector: () => new Node() });
	vi.mocked(fetch).mockResolvedValueOnce(
		Response.json({
			ok: true,
			brief: { name: "Alex", email: "alex@example.com" },
			clientCopyStatus: "sent",
		}),
	);
	fire(form, "submit");
	await vi.waitFor(() => expect(form.hidden).toBe(true));
	expect(store.has("software-brief-draft")).toBe(false);
});

it("discards a late suggestion after navigation", async () => {
	vi.useFakeTimers();
	choose("path", "workflow");
	let resolve!: (value: Response) => void;
	vi.mocked(fetch).mockImplementationOnce(
		() =>
			new Promise((done) => {
				resolve = done;
			}),
	);
	fill("today", "We track new clients");
	await vi.advanceTimersByTimeAsync(400);
	click("[data-next]");
	resolve(Response.json({ suggestion: " in a spreadsheet" }));
	await vi.advanceTimersByTimeAsync(1);
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(true);
	expect(current()).toBe(2);
});

it("preserves both paths across switching and refresh, but sends only the selected answers", async () => {
	choose("path", "workflow");
	fill("today", "Workflow writing ");
	fill("firstResult", "Workflow result");
	choose("path", "webapp");
	expect(field("appGoal").value).toBe("");
	fill("appGoal", "Web app writing ");
	fill("firstVersion", "Web app version");
	await setup();
	choose("path", "workflow");
	expect(field("today").value).toBe("Workflow writing ");
	expect(field("firstResult").value).toBe("Workflow result");
	choose("path", "webapp");
	expect(field("appGoal").value).toBe("Web app writing ");
	expect(field("firstVersion").value).toBe("Web app version");
	click("[data-next]");
	click("[data-next]");
	click("[data-next]");
	click("[data-next]");
	fill("name", "Alex");
	fill("email", "alex@example.com");
	click("[data-next]");
	form.dataset.available = "true";
	form.nodes["[type=submit]"].disabled = false;
	fire(form, "submit");
	await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
	const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body));
	expect(body.appGoal).toBe("Web app writing");
	expect(body.firstVersion).toBe("Web app version");
	expect(body).not.toHaveProperty("today");
	expect(body).not.toHaveProperty("firstResult");
});

it.each(["storage", "submit"])(
	"notices a sent draft through %s before sending with a new identity",
	async (trigger) => {
		choose("path", "workflow");
		fill("today", "We track clients");
		const oldId = JSON.parse(store.get("software-brief-draft")!).submissionId;
		click("[data-next]");
		fire(steps[2].nodes["[data-skip]"], "click");
		click("[data-next]");
		fire(steps[4].nodes["[data-skip]"], "click");
		fill("name", "Alex");
		fill("email", "alex@example.com");
		click("[data-next]");
		store.set("software-brief-sent", oldId);
		store.delete("software-brief-draft");
		form.dataset.available = "true";
		form.nodes["[type=submit]"].disabled = false;

		if (trigger === "storage")
			window.dispatchEvent(
				Object.assign(new Event("storage"), { key: "software-brief-sent" }),
			);
		else fire(form, "submit");
		expect(fetch).not.toHaveBeenCalled();
		expect(form.nodes["[data-form-status]"].textContent).toBe(
			"This brief was already sent from another tab. Your changes here will be sent as a new brief.",
		);
		fire(form, "submit");
		await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
		expect(
			JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).submissionId,
		).not.toBe(oldId);
	},
);

it("keeps the sent identity stable if another tab finishes while delivery is pending", async () => {
	choose("path", "workflow");
	fill("today", "We track clients");
	click("[data-next]");
	fire(steps[2].nodes["[data-skip]"], "click");
	click("[data-next]");
	fire(steps[4].nodes["[data-skip]"], "click");
	fill("name", "Alex");
	fill("email", "alex@example.com");
	click("[data-next]");
	const sentId = JSON.parse(store.get("software-brief-draft")!).submissionId;
	form.dataset.available = "true";
	form.nodes["[type=submit]"].disabled = false;
	let resolve!: (response: Response) => void;
	vi.mocked(fetch).mockImplementationOnce(
		() =>
			new Promise((done) => {
				resolve = done;
			}),
	);
	fire(form, "submit");
	store.set("software-brief-sent", sentId);
	window.dispatchEvent(
		Object.assign(new Event("storage"), { key: "software-brief-sent" }),
	);
	expect(JSON.parse(store.get("software-brief-draft")!).submissionId).toBe(
		sentId,
	);
	vi.stubGlobal("document", { querySelector: () => new Node() });
	resolve(
		Response.json({
			ok: true,
			brief: { name: "Alex", email: "alex@example.com" },
			clientCopyStatus: "sent",
		}),
	);
	await vi.waitFor(() => expect(form.hidden).toBe(true));
	expect(store.get("software-brief-sent")).toBe(sentId);
});

it.each(["different", "invalid", "missing"])(
	"preserves a %s saved draft when delivery succeeds",
	async (draft) => {
		choose("path", "workflow");
		fill("today", "We track clients");
		click("[data-next]");
		fire(steps[2].nodes["[data-skip]"], "click");
		click("[data-next]");
		fire(steps[4].nodes["[data-skip]"], "click");
		fill("name", "Alex");
		fill("email", "alex@example.com");
		click("[data-next]");
		const sentId = JSON.parse(store.get("software-brief-draft")!).submissionId;
		form.dataset.available = "true";
		form.nodes["[type=submit]"].disabled = false;
		let resolve!: (response: Response) => void;
		vi.mocked(fetch).mockImplementationOnce(
			() =>
				new Promise((done) => {
					resolve = done;
				}),
		);
		fire(form, "submit");

		const saved =
			draft === "different"
				? JSON.stringify({
						answers: { today: "Another tab writing" },
						step: 1,
						submissionId: crypto.randomUUID(),
					})
				: draft === "invalid"
					? "{"
					: undefined;

		if (saved !== undefined) store.set("software-brief-draft", saved);
		else store.delete("software-brief-draft");
		vi.stubGlobal("document", { querySelector: () => new Node() });
		resolve(
			Response.json({
				ok: true,
				brief: { name: "Alex", email: "alex@example.com" },
				clientCopyStatus: "sent",
			}),
		);
		await vi.waitFor(() => expect(form.hidden).toBe(true));
		expect(store.get("software-brief-draft")).toBe(saved);
		expect(store.get("software-brief-sent")).toBe(sentId);
	},
);

it("offers no suggestion when the silent pass requires interaction", async () => {
	await setup(undefined, () => async () => false);
	vi.useFakeTimers();
	choose("path", "workflow");
	fill("today", "We track new clients");
	await vi.advanceTimersByTimeAsync(400);
	expect(fetch).not.toHaveBeenCalled();
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(true);
});

it("renews an expired pass once and retries the current suggestion", async () => {
	const pass = vi.fn(async (_renew = false) => true);

	await setup(undefined, () => pass);
	vi.useFakeTimers();
	choose("path", "workflow");
	vi.mocked(fetch).mockResolvedValueOnce(
		Response.json({ suggestion: "", passRequired: true }),
	);
	fill("today", "We track new clients");
	await vi.advanceTimersByTimeAsync(400);
	expect(pass.mock.calls.filter((args) => args[0] === true)).toHaveLength(1);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(false);
});

it("allows a later suggestion after typing cancels a successfully renewed retry", async () => {
	const pass = vi.fn(async (_renew = false) => true);

	await setup(undefined, () => pass);
	vi.useFakeTimers();
	choose("path", "workflow");
	vi.mocked(fetch)
		.mockResolvedValueOnce(
			Response.json({ suggestion: "", passRequired: true }),
		)
		.mockImplementationOnce(
			(_url, options) =>
				new Promise((_resolve, reject) => {
					options!.signal!.addEventListener(
						"abort",
						() => reject(new DOMException("Cancelled", "AbortError")),
						{ once: true },
					);
				}),
		);
	fill("today", "We track new clients");
	await vi.advanceTimersByTimeAsync(400);
	expect(fetch).toHaveBeenCalledTimes(2);
	fill("today", "We track other clients");
	await vi.advanceTimersByTimeAsync(400);
	expect(fetch).toHaveBeenCalledTimes(3);
	expect(pass.mock.calls.filter((args) => args[0] === true)).toHaveLength(1);
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(false);
});

it.each(["check fails", "retry still expired", "retry throws"])(
	"stays silent for the page after renewal: %s",
	async (failure) => {
		const pass = vi.fn(
			async (renew = false) => !renew || failure !== "check fails",
		);

		await setup(undefined, () => pass);
		vi.useFakeTimers();
		choose("path", "workflow");
		vi.mocked(fetch).mockImplementation(async () =>
			Response.json({ suggestion: "", passRequired: true }),
		);

		if (failure === "retry throws")
			vi.mocked(fetch)
				.mockResolvedValueOnce(
					Response.json({ suggestion: "", passRequired: true }),
				)
				.mockRejectedValueOnce(new Error("unavailable"));
		fill("today", "We track new clients");
		await vi.advanceTimersByTimeAsync(400);
		const calls = vi.mocked(fetch).mock.calls.length;
		fill("today", "We track other clients");
		await vi.advanceTimersByTimeAsync(400);
		expect(fetch).toHaveBeenCalledTimes(calls);
		expect(pass.mock.calls.filter((args) => args[0] === true)).toHaveLength(1);
		expect(steps[1].nodes["[data-accept]"].hidden).toBe(true);
		expect(form.nodes["[data-form-status]"].textContent).toBe("");
	},
);

it("accepts taps only on ghost text and updates the hint for touch and keyboard", async () => {
	choose("path", "workflow");
	fire(form, "pointerdown", { pointerType: "touch" });
	fire(steps[1].nodes["[data-answer]"], "keydown", {
		key: "Unidentified",
		keyCode: 229,
	});
	const box = fill("today", "We track new clients");
	await vi.advanceTimersByTimeAsync(400);

	const hint = steps[1].nodes["[data-accept-hint]"],
		ghost = steps[1].nodes["[data-ghost-text]"];

	expect(hint.hidden).toBe(false);
	expect(hint.textContent).toBe("Tap to accept");
	fire(box, "click");
	expect(box.value).toBe("We track new clients");
	expect(fire(ghost, "pointerdown").defaultPrevented).toBe(true);
	fire(ghost, "click");
	expect(box.value).toBe("We track new clients in a spreadsheet");
	expect(hint.hidden).toBe(true);
	await vi.advanceTimersByTimeAsync(400);
	fire(box, "keydown", { key: "Shift" });
	expect(hint.textContent).toBe("Tab to accept");
	expect(hint.hidden).toBe(true);
});

it("keeps the decorative mirror on phones and the accessible accept control visually hidden", () => {
	const page = readFileSync("src/pages/software/start.astro", "utf8");
	const css = readFileSync("src/styles/software-intake.css", "utf8");
	expect(page).toContain('class="sr-only" data-accept hidden');
	expect(page).toContain('class="brief-ghost" aria-hidden="true"');
	expect(css).toContain("[data-ghost-text]{pointer-events:auto");
	expect(css).toContain("pointer-events:none;z-index:1");
	expect(css).not.toContain(".brief-ghost{visibility:hidden}");
	expect(
		readFileSync("src/scripts/brief-autocomplete.ts", "utf8"),
	).not.toContain("Use:");
});

it("leaves normal Tab navigation alone without a suggestion or with a selection", async () => {
	choose("path", "workflow");
	const box = fill("today", "We track new clients");
	expect(fire(box, "keydown", { key: "Tab" }).defaultPrevented).toBe(false);
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(true);
	await vi.advanceTimersByTimeAsync(400);
	box.selectionStart = 0;
	expect(fire(box, "keydown", { key: "ArrowRight" }).defaultPrevented).toBe(
		false,
	);
	expect(box.value).toBe("We track new clients");
	expect(steps[1].nodes["[data-accept-hint]"].hidden).toBe(true);
});

it.each(["webapp", "workflow"])(
	"explicit %s entry restores its answers at the first question over another saved path",
	async (requested) => {
		choose("path", "workflow");
		fill("today", "Workflow answer");
		fill("firstResult", "Workflow result");
		choose("path", "webapp");
		fill("appGoal", "Web app answer");
		fill("firstVersion", "Web app version");
		choose("path", requested === "webapp" ? "workflow" : "webapp");
		click("[data-next]");
		click("[data-next]");
		await setup(requested);
		expect(current()).toBe(1);
		expect(
			controls.find((node) => node.name === "path" && node.checked)!.value,
		).toBe(requested);
		expect(steps[1].nodes["[data-answer]"].value).toBe(
			requested === "webapp" ? "Web app answer" : "Workflow answer",
		);
		expect(steps[2].nodes["[data-answer]"].value).toBe(
			requested === "webapp" ? "Web app version" : "Workflow result",
		);
	},
);

it("opens an explicit path at its first question with no draft", async () => {
	await setup("webapp");
	expect(current()).toBe(1);
});

it.each(["website", "webapp", "workflow"])(
	"opens an explicit %s link at its first question when the draft was left on the choice screen",
	async (requested) => {
		choose("path", requested);
		click("[data-back]");
		expect(JSON.parse(store.get("software-brief-draft")!).step).toBe(0);
		await setup(requested);
		expect(current()).toBe(1);
		expect(
			controls.find((node) => node.name === "path" && node.checked)!.value,
		).toBe(requested);
	},
);

it("resumes on the choice screen when the draft was left there and the link names no path", async () => {
	choose("path", "workflow");
	click("[data-back]");
	await setup();
	expect(current()).toBe(0);
});

it("starts on the choice screen when a reload restored a radio without a path link and there is no draft", async () => {
	await setup("workflow", grantedPass, null);
	expect(current()).toBe(0);
	expect(form.dataset.ready).toBe("");
});

it("resumes on the choice screen after a reload that restored the chosen radio without a path link", async () => {
	choose("path", "workflow");
	click("[data-back]");
	await setup("workflow", grantedPass, null);
	expect(current()).toBe(0);
});

it("clears remapped question errors and invalid markers when switching paths", () => {
	choose("path", "webapp");
	click("[data-next]");
	expect(steps[1].nodes["[data-form-error]"].hidden).toBe(false);
	expect(steps[1].nodes["[data-answer]"].getAttribute("aria-invalid")).toBe(
		"true",
	);
	click("[data-back]");
	choose("path", "workflow");
	expect(steps[1].nodes["[data-form-error]"].hidden).toBe(true);
	expect(steps[1].nodes["[data-form-error]"].textContent).toBe("");
	expect(
		steps[1].nodes["[data-answer]"].getAttribute("aria-invalid"),
	).toBeNull();
});

it("grows the answer to fit typed text and the tappable suggestion without scrolling", async () => {
	choose("path", "workflow");
	const box = fill("today", "We track new clients");
	const overlay = steps[1].nodes["[data-ghost-prefix]"].parentElement;
	box.scrollHeight = 300;
	overlay.scrollHeight = 360;
	await vi.advanceTimersByTimeAsync(400);
	expect(box.style.height).toBe("362px");
	fire(box, "keydown", { key: "x" });
	expect(box.style.height).toBe("362px");
	const css = readFileSync("src/styles/software-intake.css", "utf8");
	expect(css).toMatch(/brief-answer textarea\{[^}]*overflow:hidden/);
	expect(css).not.toContain("scrollbar-gutter");
});

it.each(["webapp", "workflow"])(
	"refresh of the same explicit %s path restores the saved step",
	async (requested) => {
		choose("path", requested);
		fill(requested === "webapp" ? "appGoal" : "today", "A saved answer");
		click("[data-next]");
		click("[data-next]");
		await setup(requested);
		expect(current()).toBe(3);
	},
);

function modelAnswerHeight(box: Node) {
	Object.defineProperty(box, "offsetHeight", {
		get: () => parseFloat(box.style.height) || 200,
	});
	Object.defineProperty(box, "clientHeight", {
		get: () => box.offsetHeight - 2,
	});
	Object.defineProperty(box, "scrollHeight", {
		get: () => Math.max(box.clientHeight, box.value.length > 100 ? 300 : 100),
	});
}

it("shrinks a grown answer after deletion while keeping the six-row minimum", () => {
	choose("path", "workflow");
	const box = steps[1].nodes["[data-answer]"];
	modelAnswerHeight(box);
	fill("today", "Long answer ".repeat(20));
	expect(box.style.height).toBe("302px");
	fill("today", "Short");
	expect(box.style.height).toBe("200px");
	fill("today", "");
	expect(box.style.height).toBe("200px");
	expect(readFileSync("src/pages/software/start.astro", "utf8")).toContain(
		'rows="6" data-answer',
	);
});

it("shrinks the reused answer box when switching to a shorter answer", () => {
	choose("path", "workflow");
	const box = steps[1].nodes["[data-answer]"];
	modelAnswerHeight(box);
	fill("today", "Long answer ".repeat(20));
	expect(box.style.height).toBe("302px");
	click("[data-back]");
	choose("path", "webapp");
	fill("appGoal", "Short");
	click("[data-back]");
	choose("path", "workflow");
	expect(box.style.height).toBe("302px");
	click("[data-back]");
	choose("path", "webapp");
	expect(box.value).toBe("Short");
	expect(box.style.height).toBe("200px");
});

it("fits the full suggestion after a grown answer shrinks", async () => {
	choose("path", "workflow");
	const box = steps[1].nodes["[data-answer]"];
	modelAnswerHeight(box);
	fill("today", "Long answer ".repeat(20));
	expect(box.style.height).toBe("302px");
	fill("today", "We track new clients");
	expect(box.style.height).toBe("200px");
	steps[1].nodes["[data-ghost-prefix]"].parentElement.scrollHeight = 260;
	await vi.advanceTimersByTimeAsync(400);
	expect(box.style.height).toBe("262px");
	expect(steps[1].nodes["[data-ghost-text]"].textContent).toBe(
		" in a spreadsheet",
	);
	expect(steps[1].nodes["[data-accept]"].hidden).toBe(false);
});

it.each(["flexible", "asap"])(
	"clears a rejected date immediately when timing changes to %s",
	(timing) => {
		choose("path", "workflow");
		fill("today", "We track clients");
		click("[data-next]");
		fire(steps[2].nodes["[data-skip]"], "click");
		choose("timing", "date");
		click("[data-next]");
		const date = controls.find((node) => node.name === "timingDate")!;
		const error = form.nodes['[data-form-error="timingDate"]'];
		expect(error.textContent).toBe("Add a valid date.");
		expect(date.getAttribute("aria-invalid")).toBe("true");
		expect(form.nodes["[data-form-status]"].textContent).toBe(
			"Please check the highlighted fields.",
		);
		choose("timing", timing);
		expect(error.textContent).toBe("");
		expect(error.hidden).toBe(true);
		expect(date.getAttribute("aria-invalid")).toBeNull();
		expect(form.nodes["[data-form-status]"].textContent).toBe("");
		choose("timing", "date");
		expect(error.hidden).toBe(true);
	},
);

it("throws a TypeError when the form has no timingDate control as timing moves off a date", async () => {
	const changeListeners = new Map<EventTarget, EventListener>();
	const addEventListener = EventTarget.prototype.addEventListener;

	vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(
		function (
			this: EventTarget,
			type: string,
			listener: EventListenerOrEventListenerObject | null,
			options?: boolean | AddEventListenerOptions,
		) {
			if (type === "change" && listener instanceof Function)
				changeListeners.set(this, listener);

			return addEventListener.call(this, type, listener, options);
		},
	);

	await setup();
	controls.splice(
		controls.findIndex((node) => node.name === "timingDate"),
		1,
	);

	const change = new Event("change");

	Object.defineProperty(change, "target", {
		value: controls.find(
			(node) => node.name === "timing" && node.value === "flexible",
		),
	});

	expect(() => changeListeners.get(form)!(change)).toThrow(TypeError);
});

it.each(["success", "server failure", "network failure"])(
	"locks editing during delivery and restores controls after %s",
	async (outcome) => {
		choose("path", "workflow");
		fill("today", "We track clients");
		click("[data-next]");
		fire(steps[2].nodes["[data-skip]"], "click");
		click("[data-next]");
		fire(steps[4].nodes["[data-skip]"], "click");
		fill("name", "Alex");
		fill("email", "alex@example.com");
		click("[data-next]");
		form.dataset.available = "true";
		form.nodes["[type=submit]"].disabled = false;

		const edits = form.nodes["[data-review]"].children
			.flatMap((node) => node.children)
			.filter((node) => node.type === "button");

		const company = controls.find((node) => node.name === "company")!;
		company.disabled = true;
		let resolve!: (response: Response) => void, reject!: (error: Error) => void;
		vi.mocked(fetch).mockImplementationOnce(
			() =>
				new Promise((done, fail) => {
					resolve = done;
					reject = fail;
				}),
		);
		const draft = store.get("software-brief-draft");
		fire(form, "submit");
		expect(form.nodes["[data-back]"].disabled).toBe(true);
		expect(edits.length).toBeGreaterThan(0);
		expect(edits.every((node) => node.disabled)).toBe(true);
		expect(controls.every((node) => node.disabled)).toBe(true);
		expect(form.nodes["[type=submit]"].disabled).toBe(true);
		expect(form.nodes["[type=submit]"].textContent).toBe("Sending…");
		expect(
			JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).today,
		).toBe("We track clients");
		expect(store.get("software-brief-draft")).toBe(draft);
		vi.stubGlobal("document", {
			querySelector: () => new Node(),
			querySelectorAll: () => [],
		});

		if (outcome === "network failure") reject(new Error("offline"));
		else
			resolve(
				Response.json(
					outcome === "success"
						? { ok: true, brief: { name: "Alex", email: "alex@example.com" } }
						: { ok: false, error: "Try again." },
					{ status: outcome === "success" ? 200 : 503 },
				),
			);
		await vi.waitFor(() => expect(form.getAttribute("aria-busy")).toBeNull());
		expect(form.nodes["[data-back]"].disabled).toBe(false);
		expect(edits.every((node) => !node.disabled)).toBe(true);
		expect(
			controls
				.filter((node) => node !== company)
				.every((node) => !node.disabled),
		).toBe(true);
		expect(company.disabled).toBe(true);

		if (outcome === "success") {
			expect(form.hidden).toBe(true);
			expect(store.has("software-brief-draft")).toBe(false);
		} else {
			expect(form.hidden).toBe(false);
			expect(store.get("software-brief-draft")).toBe(draft);
			fire(edits[0], "click");
			expect(current()).toBe(0);
			click("[data-next]");
			fill("today", "Corrected answer");
			expect(JSON.parse(store.get("software-brief-draft")!).answers.today).toBe(
				"Corrected answer",
			);
		}
	},
);

// Website and web app briefs.
it("starts a project brief on its first screen and labels it as a project brief", () => {
	expect(kicker.textContent).toBe("Project brief");
	expect(visibleDots()).toEqual([
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		true,
	]);
});

it("walks a website brief through its own screens, the link and notes, updates, timing and review", () => {
	choose("path", "website");
	expect(kicker.textContent).toBe("Website brief");
	expect(visibleDots()).toEqual(Array(8).fill(false));
	expect(dots[0].nodes[".sr-only"].textContent).toBe("Question 1 of 8");
	expect(dots[1].attrs["aria-current"]).toBe("step");
	expect(dots[0].attrs["aria-current"]).toBeUndefined();
	expect(current()).toBe(1);
	expect(steps[1].nodes.h1.textContent).toBe("What’s the website for?");
	click("[data-next]");
	expect(current()).toBe(1);
	expect(steps[1].nodes["[data-form-error]"].textContent).toBe(
		"This answer is required.",
	);
	fill("purpose", "A site for my pottery studio.");
	click("[data-next]");
	expect(current()).toBe(7);
	expect(dots[2].attrs["aria-current"]).toBe("step");
	expect(dots[2].nodes[".sr-only"].textContent).toBe("Question 3 of 8");
	fill("currentUrl", "yourstudio.com");
	click("[data-next]");
	expect(current()).toBe(7);
	expect(form.nodes['[data-form-error="currentUrl"]'].textContent).toBe(
		"Add https:// to the start of the link.",
	);
	fill("currentUrl", "https://yourstudio.com");
	fill("existing", "A logo and about 30 class photos.");
	click("[data-next]");
	expect(current()).toBe(8);
	click("[data-next]");
	expect(current()).toBe(8);
	expect(form.nodes['[data-form-error="updates"]'].textContent).toBe(
		"Choose one.",
	);
	choose("updates", "self");
	click("[data-next]");
	expect(current()).toBe(3);
	expect(form.nodes["[data-timing-hint]"].hidden).toBe(false);
	click("[data-next]");
	expect(current()).toBe(4);
	fire(steps[4].nodes["[data-skip]"], "click");
	expect(current()).toBe(5);
	fill("name", "Alex");
	fill("email", "alex@example.com");
	click("[data-next]");
	expect(current()).toBe(6);
	const rows = form.nodes["[data-review]"].children;
	const text = rows.map((node) => node.textContent).join(" ");
	expect(text).toContain("Website design");
	expect(text).toContain("Me or someone on my team");
	expect(text).toContain("What you already have");

	const edit = rows
		.flatMap((node) => node.children)
		.find((node) => node.attrs["aria-label"] === "Edit Current website")!;

	fire(edit, "click");
	expect(current()).toBe(7);
	expect(steps[7].nodes.h1.focus).toHaveBeenCalled();
});

it("links the second answer box to its error once a path names that box, without duplicating the link", () => {
	choose("path", "website", false);

	const box = steps[2].nodes["[data-answer]"],
		error = steps[2].nodes["[data-form-error]"];

	// The markup gives the box its help text. Website names no second box, so form-submission had nothing to link at setup.
	box.attrs["aria-describedby"] = "brief-help-2";
	error.dataset.formError = "firstResult";
	Object.assign(error, { id: "software-inquiry-firstResult-error" });

	const described = () =>
		(box.getAttribute("aria-describedby") ?? "").split(" ");

	choose("path", "workflow", false);
	expect(box.name).toBe("firstResult");
	expect(described()).toEqual([
		"brief-help-2",
		"software-inquiry-firstResult-error",
	]);
	choose("path", "webapp", false);
	choose("path", "workflow", false);
	expect(box.name).toBe("firstResult");
	expect(described()).toEqual([
		"brief-help-2",
		"software-inquiry-firstResult-error",
	]);
});

it("skips the website link and notes together and moves on to who keeps it up to date", () => {
	choose("path", "website");
	fill("purpose", "A site for my pottery studio.");
	click("[data-next]");
	fill("currentUrl", "https://yourstudio.com");
	fill("existing", "A logo.");
	fire(steps[7].nodes["[data-skip]"], "click");
	expect(current()).toBe(8);
	expect(field("currentUrl").value).toBe("");
	expect(field("existing").value).toBe("");
});

it("sends only the answers for the chosen path, website answers for a website brief", async () => {
	choose("path", "website");
	fill("purpose", "A site for my pottery studio.");
	click("[data-next]");
	fill("currentUrl", "https://yourstudio.com");
	fill("existing", "A logo.");
	click("[data-next]");
	choose("updates", "self");
	click("[data-next]");
	click("[data-next]");
	fire(steps[4].nodes["[data-skip]"], "click");
	fill("name", "Alex");
	fill("email", "alex@example.com");
	click("[data-next]");
	expect(current()).toBe(6);
	form.dataset.available = "true";
	form.nodes["[type=submit]"].disabled = false;
	fire(form, "submit");
	await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
	const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body));
	expect(body).toMatchObject({
		path: "website",
		purpose: "A site for my pottery studio.",
		currentUrl: "https://yourstudio.com",
		existing: "A logo.",
		updates: "self",
	});

	for (const key of ["today", "firstResult", "appGoal", "firstVersion", "idea"])
		expect(body).not.toHaveProperty(key);
});

it("sends no website answers for a workflow brief, even after website answers were typed", async () => {
	choose("path", "website");
	fill("purpose", "A site for my pottery studio.");
	fill("currentUrl", "https://yourstudio.com");
	fill("existing", "A logo.");
	backToStart();
	choose("path", "workflow");
	expect(current()).toBe(1);
	fill("today", "We track clients in a spreadsheet.");
	click("[data-next]");
	expect(current()).toBe(2);
	fire(steps[2].nodes["[data-skip]"], "click");
	expect(current()).toBe(3);
	click("[data-next]");
	fire(steps[4].nodes["[data-skip]"], "click");
	fill("name", "Alex");
	fill("email", "alex@example.com");
	click("[data-next]");
	expect(current()).toBe(6);
	form.dataset.available = "true";
	form.nodes["[type=submit]"].disabled = false;
	fire(form, "submit");
	await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
	const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body));
	expect(body).toMatchObject({
		path: "workflow",
		today: "We track clients in a spreadsheet.",
	});

	for (const key of [
		"purpose",
		"currentUrl",
		"existing",
		"updates",
		"appGoal",
		"firstVersion",
	])
		expect(body).not.toHaveProperty(key);
});

it("keeps website-only answers through a path switch and a refresh", async () => {
	choose("path", "website");
	fill("purpose", "A site for my pottery studio.");
	click("[data-next]");
	fill("currentUrl", "https://yourstudio.com");
	fill("existing", "A logo.");
	click("[data-next]");
	choose("updates", "help");
	backToStart();
	choose("path", "workflow");
	backToStart();
	choose("path", "website");
	expect(field("purpose").value).toBe("A site for my pottery studio.");
	expect(field("currentUrl").value).toBe("https://yourstudio.com");
	expect(field("existing").value).toBe("A logo.");
	expect(
		controls.find((node) => node.name === "updates" && node.checked)!.value,
	).toBe("help");
	await setup();
	expect(
		controls.find((node) => node.name === "path" && node.checked)!.value,
	).toBe("website");
	expect(field("purpose").value).toBe("A site for my pottery studio.");
	expect(field("currentUrl").value).toBe("https://yourstudio.com");
	expect(field("existing").value).toBe("A logo.");
	expect(
		controls.find((node) => node.name === "updates" && node.checked)!.value,
	).toBe("help");
});

it("shows the web app brief with seven screens, its own first question and no timing hint", () => {
	choose("path", "webapp");
	expect(kicker.textContent).toBe("Web app brief");
	expect(visibleDots()).toEqual([
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		true,
	]);
	expect(dots[0].nodes[".sr-only"].textContent).toBe("Question 1 of 7");
	expect(steps[1].nodes.h1.textContent).toBe(
		"What should the app let people do?",
	);
	fill("appGoal", "Let my students book and pay for lessons.");
	click("[data-next]");
	expect(current()).toBe(2);
	expect(steps[2].nodes.h1.textContent).toBe("Have a first version in mind?");
	click("[data-next]");
	expect(current()).toBe(3);
	expect(form.nodes["[data-timing-hint]"].hidden).toBe(true);
});

it("lists example answers under each written question and swaps them with the path", async () => {
	const { briefQuestions } = await import("~/scripts/software-inquiry");

	const listed = (index: number) =>
		steps[index].nodes["[data-examples-list]"].children.map(
			(item) => item.textContent,
		);

	for (const path of ["workflow", "webapp", "website"] as const) {
		backToStart();
		choose("path", path);
		briefQuestions[path].forEach((question, i) => {
			expect(listed(i + 1)).toEqual(question.examples);
			expect(field(question.key).placeholder).toBe(question.placeholder);
		});
	}
});

it("opens and closes each question's example answers from its own toggle", () => {
	choose("path", "workflow");

	const toggle = steps[1].nodes["[data-examples-toggle]"],
		list = steps[1].nodes["[data-examples-list]"];

	fire(toggle, "click");
	expect(list.hidden).toBe(false);
	expect(toggle.attrs["aria-expanded"]).toBe("true");
	expect(toggle.textContent).toBe("Hide example answers");
	expect(steps[2].nodes["[data-examples-list]"].hidden).toBe(true);
	fire(toggle, "click");
	expect(list.hidden).toBe(true);
	expect(toggle.attrs["aria-expanded"]).toBe("false");
	expect(toggle.textContent).toBe("See example answers");
});

it("gives every written question a placeholder and a few different examples, kept within its limit", async () => {
	const { briefQuestions } = await import("~/scripts/software-inquiry");

	for (const question of Object.values(briefQuestions).flat()) {
		expect(question.placeholder).not.toBe("");
		expect(question.examples.length).toBeGreaterThanOrEqual(2);
		expect(new Set(question.examples).size).toBe(question.examples.length);
		expect(question.examples).not.toContain(question.placeholder);

		for (const text of [question.placeholder, ...question.examples])
			expect(text.length).toBeLessThanOrEqual(question.max);
	}

	const page = readFileSync("src/pages/software/start.astro", "utf8");

	expect(page).toContain(
		'<button type="button" data-examples-toggle aria-expanded="false" aria-controls={`brief-examples-${index}`}>See example answers</button></p>',
	);
	expect(page).toContain(
		'<ul class="brief-examples" id={`brief-examples-${index}`} role="list" aria-label="Example answers" data-examples-list hidden></ul>',
	);
	expect(page).toContain("Amount in US dollars (optional)");
});

it("restores an old idea draft as a web app brief with its idea as the first answer", async () => {
	store.set(
		"software-brief-draft",
		JSON.stringify({
			answers: { path: "idea", idea: "Old idea text" },
			step: 1,
		}),
	);
	await setup();
	expect(
		controls.find((node) => node.name === "path" && node.checked)!.value,
	).toBe("webapp");
	expect(field("appGoal").value).toBe("Old idea text");
	expect(current()).toBe(1);
	expect(kicker.textContent).toBe("Web app brief");
});

it.each([
	[
		"website",
		"I’ll look at what you have and reply with a fixed-price first milestone, or a question or two.",
	],
	[
		"workflow",
		"I reply with a fixed-price first milestone, or a question or two.",
	],
])("sets the receipt first step for a %s brief", async (path, line) => {
	const firstStep = new Node();
	firstStep.textContent =
		"I reply with a fixed-price first milestone, or a question or two.";
	vi.stubGlobal("document", {
		querySelector: (selector: string) =>
			selector === "[data-receipt-first-step]"
				? firstStep
				: selector === "#software-inquiry"
					? null
					: new Node(),
	});
	const { renderSoftwareReceipt } = await import("~/scripts/software-inquiry");
	renderSoftwareReceipt(
		{
			brief: { name: "Alex", email: "alex@example.com" },
			clientCopyStatus: "sent",
		},
		path,
	);
	expect(firstStep.textContent).toBe(line);
});

it("sends the web app first answer as earlier context for the second question", async () => {
	vi.useFakeTimers();
	choose("path", "webapp");
	fill("appGoal", "Let my students book and pay for lessons.");
	click("[data-next]");
	fill("firstVersion", "A booking page with a calendar");
	await vi.advanceTimersByTimeAsync(400);
	expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))).toEqual({
		question: "Have a first version in mind?",
		text: "A booking page with a calendar",
		earlier: {
			path: "webapp",
			appGoal: "Let my students book and pay for lessons.",
		},
	});
});

// Keyboard and screen-reader choices wait for Next, so arrow keys reach every starting point.
it("moves through the starting points with arrow keys without advancing, then continues with Next", () => {
	click("[data-next]");
	expect(form.nodes['[data-form-error="path"]'].textContent).toBe(
		"Choose a starting point.",
	);
	chooseByKey("website");
	expect(current()).toBe(0);
	expect(form.nodes['[data-form-error="path"]'].textContent).toBe("");
	expect(form.nodes['[data-form-error="path"]'].hidden).toBe(true);
	expect(visibleDots()).toEqual(Array(8).fill(false));
	expect(kicker.textContent).toBe("Project brief");
	chooseByKey("webapp");
	chooseByKey("workflow");
	expect(current()).toBe(0);
	expect(
		controls.find((node) => node.name === "path" && node.checked)!.value,
	).toBe("workflow");
	expect(visibleDots()).toEqual([
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		true,
	]);
	click("[data-next]");
	expect(current()).toBe(1);
});

it("clears a sent receipt's page kicker and progress, and tolerates a page without a kicker", async () => {
	const { renderSoftwareReceipt } = await import("~/scripts/software-inquiry");

	const pageKicker = new Node(),
		progress = new Node();

	vi.stubGlobal("document", {
		querySelector: (selector: string) =>
			selector === "[data-brief-kicker]"
				? pageKicker
				: selector === "[data-intake-progress]"
					? progress
					: new Node(),
	});
	renderSoftwareReceipt(
		{
			brief: { name: "Alex", email: "alex@example.com" },
			clientCopyStatus: "sent",
		},
		"workflow",
	);
	expect(pageKicker.hidden).toBe(true);
	expect(progress.hidden).toBe(true);
	vi.stubGlobal("document", {
		querySelector: (selector: string) =>
			selector === "[data-brief-kicker]" ? null : new Node(),
	});
	expect(() =>
		renderSoftwareReceipt(
			{
				brief: { name: "Alex", email: "alex@example.com" },
				clientCopyStatus: "sent",
			},
			"workflow",
		),
	).not.toThrow();
});

it("maps an old idea answer to the web app goal even when the draft switched to workflow", async () => {
	store.set(
		"software-brief-draft",
		JSON.stringify({
			answers: {
				path: "workflow",
				idea: "Old idea text",
				today: "We track clients.",
			},
			step: 1,
		}),
	);
	await setup();
	click("[data-back]");
	choose("path", "webapp");
	expect(current()).toBe(1);
	expect(field("appGoal").value).toBe("Old idea text");
});

it.each([
	["an unknown path", { path: "bogus", today: "We track clients." }],
	["no path", { today: "We track clients." }],
])(
	"opens a draft with %s at its first screen, whatever step it saved",
	async (_label, answers) => {
		store.set("software-brief-draft", JSON.stringify({ answers, step: 3 }));
		await setup();
		expect(current()).toBe(0);
	},
);

it.each([
	["webapp", 7],
	["workflow", 7],
	["website", 8],
])(
	"opens the first written question for a saved step past the last screen of a %s draft",
	async (path, step) => {
		store.set(
			"software-brief-draft",
			JSON.stringify({ answers: { path }, step }),
		);
		await setup();
		expect(current()).toBe(1);
	},
);

it("gives AI suggestions only to the project answer screens, never the website link and notes", () => {
	const page = readFileSync("src/pages/software/start.astro", "utf8");

	const section = (marker: string) => {
		const start = page.indexOf(marker);
		expect(start, marker).toBeGreaterThan(-1);

		return page.slice(start, page.indexOf("</section>", start));
	};

	expect(section('<section data-step="7"')).toContain('name="currentUrl"');
	expect(section('<section data-step="7"')).not.toContain("data-answer");
	expect(section('<section data-step="8"')).not.toContain("data-answer");
	expect(section("<section data-step={index}")).toContain("data-answer");
});

it("keeps website answers through a refresh while workflow is selected", async () => {
	choose("path", "website");
	fill("purpose", "A site for my pottery studio.");
	click("[data-next]");
	fill("currentUrl", "https://yourstudio.com");
	fill("existing", "A logo.");
	click("[data-next]");
	choose("updates", "self");
	backToStart();
	choose("path", "workflow");
	await setup();
	backToStart();
	expect(
		controls.find((node) => node.name === "path" && node.checked)!.value,
	).toBe("workflow");
	choose("path", "website");
	expect(field("purpose").value).toBe("A site for my pottery studio.");
	expect(field("currentUrl").value).toBe("https://yourstudio.com");
	expect(field("existing").value).toBe("A logo.");
	expect(
		controls.find((node) => node.name === "updates" && node.checked)!.value,
	).toBe("self");
});

it("sends each website review Edit button to its plan position", () => {
	choose("path", "website");
	fill("purpose", "A site for my pottery studio.");
	click("[data-next]");
	fill("currentUrl", "https://yourstudio.com");
	fill("existing", "A logo.");
	click("[data-next]");
	choose("updates", "self");
	click("[data-next]");
	click("[data-next]");
	fill("budgetNote", "500");
	click("[data-next]");
	fill("name", "Alex");
	fill("email", "alex@example.com");
	fill("company", "Pottery Studio");
	click("[data-next]");
	expect(current()).toBe(6);

	const edit = (label: string) =>
		form.nodes["[data-review]"].children
			.flatMap((node) => node.children)
			.find((node) => node.attrs["aria-label"] === `Edit ${label}`)!;

	const cases: [string, number][] = [
		["Project", 0],
		["What’s the website for?", 1],
		["Current website", 2],
		["What you already have", 2],
		["Who will keep it up to date?", 3],
		["Timing", 4],
		["Budget (USD)", 5],
		["Your name", 6],
		["Email", 6],
		["Company, if you have one", 6],
	];

	for (const [label, position] of cases) {
		fire(edit(label), "click");
		expect(
			dots.findIndex((item) => item.attrs["aria-current"] === "step"),
			label,
		).toBe(position);
	}
});

it("jumps to the website step that holds an invalid hidden control and ignores controls outside the plan", () => {
	choose("path", "website");
	const url = field("currentUrl");
	url.setAttribute("aria-invalid", "true");
	observed([{ target: url }]);
	expect(current()).toBe(7);
	expect(dots.findIndex((item) => item.attrs["aria-current"] === "step")).toBe(
		2,
	);
	expect(url.focus).toHaveBeenCalled();
});

it("does not jump when an invalid control belongs to a section outside the current plan", () => {
	choose("path", "workflow");
	const url = field("currentUrl");
	url.setAttribute("aria-invalid", "true");
	observed([{ target: url }]);
	expect(current()).toBe(1);
	expect(url.focus).not.toHaveBeenCalled();
});

it("no longer says the footnote sentence on any path, and keeps the example answers toggle", () => {
	for (const file of [
		"src/pages/software/start.astro",
		"src/scripts/software-inquiry.ts",
	])
		expect(readFileSync(file, "utf8")).not.toContain("Plain language is fine");
	expect(readFileSync("src/pages/software/start.astro", "utf8")).toContain(
		"See example answers",
	);
});

// ---- The outline as its own steps (docs/plans/2026-11-outline-steps-build.md, Task 3) -----------------------------

const ANSWER =
	"A home for my band on the web. Fans should hear new music, see upcoming shows near them and join the mailing list.";

const said = (lane: string, text: string, quote: string, ref = "") => ({
	ref,
	lane,
	text,
	basis: "said",
	quote,
});

const FIRST_REPLY = [
	said("audience", "Fans", "Fans should hear new music"),
	said("parts", "Music", "hear new music, see upcoming shows"),
	said("parts", "Shows", "see upcoming shows near them"),
	said("parts", "Mailing list", "join the mailing list"),
	{
		ref: "",
		lane: "questions",
		text: "Who will add new show dates?",
		basis: "suggested",
		reason: "Show dates change often",
	},
];

let bodies: { path: string; cards: { ref: string; text: string }[] }[] = [];
let waiting: ((answer: InterpretAnswer) => void)[] = [];

// SAFETY: the route's JSON is read from anything by the board (readBoardAnswer), so the test may hand it any shape.
const answer = (cards: unknown[]): InterpretAnswer => ({
	status: 200,
	json: { cards, refs: [] } as never,
});

// The route answers when the test says so, so a reply can land on any screen.
const route = {
	interpret: (body: string) => {
		bodies.push(JSON.parse(body));

		return new Promise<InterpretAnswer>((resolve) => waiting.push(resolve));
	},
};

const reply = async (cards: unknown[]) => {
	waiting.shift()!(answer(cards));
	await vi.advanceTimersByTimeAsync(0);
};

const boardSetup = async (
	path: string | undefined = "website",
	board: Parameters<typeof setup>[3] = route,
) => {
	bodies = [];
	waiting = [];
	await setup(path, grantedPass, path, board);
};

const savedBoard = () =>
	JSON.parse(store.get(BOARD_STORAGE_KEY) ?? "null")?.boards?.website;

const listed = (lane: string) =>
	core
		.board()
		.cards.filter((card) => card.lane === lane && card.status !== "dismissed")
		.map((card) => card.text);

const textOf = (node: Node): string =>
	node.textContent + node.children.map(textOf).join("");

const reviewRows = () => form.nodes["[data-review]"].children;

const groupAfter = (title: string) => {
	const at = reviewRows().findIndex((node) => node.textContent === title);

	return at < 0 ? null : textOf(reviewRows()[at + 1]);
};

// Fills what the later steps need, then presses Next up to the review.
function toReview() {
	fill("name", "Alex");
	fill("email", "alex@example.com");
	choose("updates", "self");

	for (let i = 0; i < 20 && current() !== 6; i++) click("[data-next]");
}

const buttonsIn = (node: Node): Node[] =>
	node.children.flatMap((child) => [
		...(child.type === "button" ? [child] : []),
		...buttonsIn(child),
	]);

const visit = () => {
	const seen = [current()];

	for (let i = 0; i < 20 && current() !== 6; i++) {
		click("[data-next]");
		seen.push(current());
	}

	return seen;
};

/** A second request waits for the four seconds between requests. */
const SECOND = 4500;

/** Asks the board once and lets the reply arrive: the answers written, a pause, the route's answer. */
async function readAnswers(cards: unknown[] = FIRST_REPLY) {
	await vi.advanceTimersByTimeAsync(1600);
	await reply(cards);
}

it("builds each path's plan from its written questions, the outline's lane screens and the rest", async () => {
	const { briefPlan } = await import("~/scripts/software-inquiry");

	expect(briefPlan("website", true)).toEqual([
		0, 1, 9, 10, 11, 7, 8, 3, 4, 5, 6,
	]);
	expect(briefPlan("webapp", true)).toEqual([0, 1, 2, 9, 10, 11, 3, 4, 5, 6]);
	expect(briefPlan("workflow", true)).toEqual([0, 1, 2, 9, 10, 11, 3, 4, 5, 6]);
	expect(briefPlan("website", false)).toEqual([0, 1, 7, 8, 3, 4, 5, 6]);
	expect(briefPlan("webapp", false)).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

it("walks the website's eleven screens with the outline in them, and the dots follow the plan", async () => {
	await boardSetup("website");
	expect(visibleDots()).toEqual(Array(11).fill(false));
	fill("purpose", ANSWER);
	fill("name", "Alex");
	fill("email", "alex@example.com");
	choose("updates", "self");
	expect(visit()).toEqual([1, 9, 10, 11, 7, 8, 3, 4, 5, 6]);
	expect(dots[1].nodes[".sr-only"].textContent).toBe("Question 2 of 11");
	expect(dots[10].attrs["aria-current"]).toBe("step");
});

it("walks the web app and workflow's ten screens with the outline in them", async () => {
	for (const [path, key] of [
		["webapp", "appGoal"],
		["workflow", "today"],
	]) {
		await boardSetup(path);
		expect(visibleDots()).toEqual([...Array(10).fill(false), true]);
		fill(key, ANSWER);
		fill("name", "Alex");
		fill("email", "alex@example.com");
		expect(visit()).toEqual([1, 2, 9, 10, 11, 3, 4, 5, 6]);
		expect(dots[2].nodes[".sr-only"].textContent).toBe("Question 3 of 10");
	}
});

it("focuses each lane screen's heading as the steps change", async () => {
	await boardSetup("webapp");
	fill("appGoal", ANSWER);
	click("[data-next]");
	click("[data-next]");
	expect(current()).toBe(9);
	expect(steps[9].nodes.h1.focus).toHaveBeenCalled();
});

it("keeps the website without lane screens when the server switch is off", () => {
	choose("path", "website");
	expect(current()).toBe(1);
	fill("purpose", ANSWER);
	click("[data-next]");
	expect(current()).toBe(7);
	expect(visibleDots()).toEqual(Array(8).fill(false));
});

it("records what a lane listed when the visitor leaves it, by Next, Back or Ctrl+Enter", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	expect(savedBoard().seen).toEqual({});
	click("[data-next]");
	expect(current()).toBe(9);
	expect(savedBoard().seen).toEqual({});
	click("[data-next]");
	expect(savedBoard().seen.audience).toEqual(["c1"]);
	click("[data-back]");
	expect(current()).toBe(9);
	expect(savedBoard().seen.parts).toEqual(["c2", "c3", "c4"]);
	fire(form, "keydown", { ctrlKey: true, key: "Enter" });
	fire(form, "keydown", { ctrlKey: true, key: "Enter" });
	expect(current()).toBe(11);
	click("[data-next]");
	expect(savedBoard().seen.questions).toEqual(["c5"]);
});

it("holds a reply for the lane on screen, updates the others and lists unseen cards in the review", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	// The first answer is edited and Next pressed at once: the second request is sent from the first lane screen.
	fill("purpose", `${ANSWER} We also sell merch at shows.`);
	click("[data-next]");
	await vi.advanceTimersByTimeAsync(SECOND);
	expect(bodies).toHaveLength(2);
	click("[data-next]");
	expect(current()).toBe(10);

	// The reply lands one screen later, on the pages lane.
	await reply([
		said("audience", "Fans", "Fans should hear new music", "c1"),
		said("audience", "Visitors hear new music", "Fans should hear new music"),
		said("parts", "New music", "hear new music, see upcoming shows", "c2"),
		said("parts", "Mailing list", "join the mailing list", "c4"),
		said("parts", "Shop", "We also sell merch at shows"),
		{
			ref: "c5",
			lane: "questions",
			text: "Who will add new show dates?",
			basis: "suggested",
			reason: "Show dates change often",
		},
	]);
	// Nothing listed on the lane on screen changed or left; what the reply adds there came at the end.
	expect(listed("parts")).toEqual(["Music", "Shows", "Mailing list", "Shop"]);
	// Another lane took the reply in full.
	expect(listed("audience")).toEqual(["Fans", "Visitors hear new music"]);
	click("[data-next]");
	expect(listed("parts")).toEqual(["New music", "Mailing list", "Shop"]);
	toReview();
	expect(current()).toBe(6);
	expect(groupAfter("New since you last looked")).toContain(
		`${laneLabels.website.audience}: Visitors hear new music`,
	);
	expect(groupAfter("New since you last looked")).not.toContain("Shop");

	// One line for the lane that has new items, with no origin text.
	const newAt = reviewRows().findIndex(
		(node) => node.textContent === "New since you last looked",
	);

	expect(textOf(reviewRows()[newAt + 1].children[0])).toBe(
		`${laneLabels.website.audience}: Visitors hear new music`,
	);
	expect(reviewRows()[newAt + 1].children[0].children).toHaveLength(1);
	expect(buttonsIn(reviewRows()[newAt + 1])).toHaveLength(1);
	expect(buttonsIn(reviewRows()[newAt + 1])[0].textContent).toBe("Edit");

	const row = reviewRows().find((node) => node.textContent === "Brief outline");
	expect(row).toBeDefined();
});

it("sends the visitor to a card's lane screen from the review, and stops listing it once they have looked", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers([FIRST_REPLY[0]]);
	// A request sent from the first lane screen is answered after the visitor has left that lane.
	fill("purpose", `${ANSWER} We also sell merch at shows.`);
	click("[data-next]");
	await vi.advanceTimersByTimeAsync(SECOND);
	click("[data-next]");
	await reply([
		FIRST_REPLY[0],
		said("audience", "Venues", "see upcoming shows near them"),
	]);
	toReview();
	expect(groupAfter("New since you last looked")).toContain("Venues");

	const at = reviewRows().findIndex(
		(node) => node.textContent === "New since you last looked",
	);

	expect(buttonsIn(reviewRows()[at + 1])).toHaveLength(1);
	fire(buttonsIn(reviewRows()[at + 1])[0], "click");
	expect(current()).toBe(9);
	click("[data-next]");
	toReview();
	expect(groupAfter("New since you last looked")).toBeNull();
});

it("shows what changed in a lane after the visitor went back and edited an answer", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	toReview();

	// Back to the first written question, edit, and read again while the pages lane is not on screen.
	while (current() !== 1) click("[data-back]");
	fill("purpose", `${ANSWER} We also sell merch at shows.`);
	await vi.advanceTimersByTimeAsync(SECOND);
	await reply([
		...FIRST_REPLY.filter((card) => card.text !== "Shows"),
		said("parts", "Shop", "We also sell merch at shows"),
	]);
	click("[data-next]");
	click("[data-next]");
	expect(current()).toBe(10);
	expect(core.statusLine("parts")).toBe(
		"1 new, 1 removed since you last looked",
	);

	// The visitor's own actions are not what the edited answer changed: the line still counts only the reply's.
	const open = core.board().cards.find((c) => c.lane === "parts");
	expect(open).toBeDefined();
	core.change(setAside(core.board(), open!.id));
	expect(core.tryAddNote("parts", "Press kit")).toBe(true);
	expect(laneChanges(core.board(), "parts")).toEqual({ added: 1, removed: 1 });
});

it("does what Turn off does from a lane screen: the screens stay, it redraws by hand, nothing is asked and a late reply is dropped", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	// A request is on its way when the visitor writes by hand.
	fill("purpose", `${ANSWER} We also sell merch at shows.`);
	click("[data-next]");
	await vi.advanceTimersByTimeAsync(SECOND);
	click("[data-next]");
	expect(current()).toBe(10);
	expect(core.byHand()).toBe(false);
	const asked = bodies.length;
	const before = core.board().cards;
	fire(steps[10].nodes["[data-board-write]"], "click");
	expect(current()).toBe(10);
	expect(core.byHand()).toBe(true);
	expect(store.get("software-suggestions")).toBe("off");
	expect(steps[1].nodes["[data-suggestions-toggle]"].textContent).toBe(
		"Turn on",
	);
	expect(visibleDots()).toEqual(Array(11).fill(false));
	expect(core.outline()).toBeDefined();
	// The late reply is dropped, and no later change asks again.
	await reply([said("parts", "Shop", "We also sell merch at shows")]);
	expect(core.board().cards).toEqual(before);
	fill(
		"purpose",
		`${ANSWER} We also sell merch at shows and photos from tour.`,
	);
	await vi.advanceTimersByTimeAsync(30000);
	expect(bodies).toHaveLength(asked);
	click("[data-back]");
	expect(current()).toBe(9);
	expect(visit().slice(0, 5)).toEqual([9, 10, 11, 7, 8]);
});

it("asks again when suggestions are turned back on, though nothing was written while they were off", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	const asked = bodies.length;
	fire(steps[1].nodes["[data-suggestions-toggle]"], "click");
	await vi.advanceTimersByTimeAsync(30000);
	expect(bodies).toHaveLength(asked);
	fire(steps[1].nodes["[data-suggestions-toggle]"], "click");
	await vi.advanceTimersByTimeAsync(30000);
	expect(bodies).toHaveLength(asked + 1);
});

it("keeps the lane screens when suggestions are turned off, and asks nothing", async () => {
	await boardSetup("website");
	fire(steps[1].nodes["[data-suggestions-toggle]"], "click");
	fill("purpose", ANSWER);
	await vi.advanceTimersByTimeAsync(30000);
	expect(bodies).toHaveLength(0);
	click("[data-next]");
	expect(current()).toBe(9);
	// By hand, and no card was made by the AI in this lane: nothing to say.
	expect(core.statusLine("audience")).toBe("");
	expect(visibleDots()).toEqual(Array(11).fill(false));
});

it("reads a draft saved by the old page: its step from the old plan, its plain flag and its cards", async () => {
	const draft = (step: number) =>
		JSON.stringify({
			answers: {
				path: "website",
				purpose: ANSWER,
				timing: "flexible",
				updates: "self",
			},
			step,
			submissionId: "00000000-0000-4000-8000-000000000001",
		});

	const board = (extra: { paused: boolean; plain: boolean }) =>
		JSON.stringify({
			boards: {
				website: {
					cards: [
						{
							id: "c1",
							lane: "purpose",
							text: "A home for my band on the web",
							status: "proposed",
							basis: "said",
							quote: "A home for my band on the web",
							reason: "",
							answer: "",
						},
						{
							id: "c2",
							lane: "audience",
							text: "Fans",
							status: "kept",
							basis: "said",
							quote: "Fans should hear new music",
							reason: "",
							answer: "",
						},
					],
				},
			},
			...extra,
		});

	// The old plan's fourth screen is "who keeps it up to date" (data-step 8), whichever plan the draft opens in. A draft
	// saved with the outline stopped ("plain" or "paused") opens with the lane screens in the plan and the AI off.
	for (const [flags, aiOff] of [
		[{ paused: false, plain: true }, true],
		[{ paused: true, plain: false }, true],
		[{ paused: false, plain: false }, false],
	] as const) {
		store.delete("software-suggestions");
		store.set("software-brief-draft", draft(3));
		store.set(BOARD_STORAGE_KEY, board(flags));
		await boardSetup(undefined);
		expect(current()).toBe(8);
		expect(visibleDots().filter((hidden) => !hidden)).toHaveLength(11);
		// The purpose card (c1) is not the outline's any more: only the audience card stays.
		expect(core.board().cards.map((card) => card.id)).toEqual(["c2"]);
		expect(core.board().seen).toEqual({});
		expect(core.byHand()).toBe(aiOff);
		expect(store.get("software-suggestions") === "off").toBe(aiOff);
	}

	// A step index beyond the plan opens the first written question.
	store.set("software-brief-draft", draft(40));
	store.set(BOARD_STORAGE_KEY, board({ paused: false, plain: true }));
	await boardSetup(undefined);
	expect(current()).toBe(1);
	store.set("software-brief-draft", draft(40));
	store.set(BOARD_STORAGE_KEY, board({ paused: false, plain: false }));
	await boardSetup(undefined);
	expect(current()).toBe(1);
});

it("restores a draft saved while the outline was skipped with the AI off and the lane screens in the plan", async () => {
	const draft = (section: number) =>
		JSON.stringify({
			answers: {
				path: "website",
				purpose: ANSWER,
				timing: "flexible",
				updates: "self",
			},
			section,
			outlineScreens: 3,
			submissionId: "00000000-0000-4000-8000-000000000001",
		});

	const skippedBoard = JSON.stringify({
		boards: {
			website: {
				cards: [
					{
						id: "c1",
						lane: "audience",
						text: "Fans",
						status: "wrote",
						basis: "none",
						quote: "",
						reason: "",
						answer: "",
					},
				],
			},
		},
		paused: false,
		plain: true,
	});

	// The same written question, the review, and a screen the plan does not have (the first written question).
	for (const [section, opens] of [
		[1, 1],
		[6, 6],
		[40, 1],
	] as const) {
		store.delete("software-suggestions");
		store.set("software-brief-draft", draft(section));
		store.set(BOARD_STORAGE_KEY, skippedBoard);
		await boardSetup(undefined);
		expect(current()).toBe(opens);
		expect(visibleDots().filter((hidden) => !hidden)).toHaveLength(11);
		expect(core.byHand()).toBe(true);
		expect(store.get("software-suggestions")).toBe("off");
		// What the visitor typed and wrote is all still there.
		expect(core.board().cards.map((card) => card.text)).toEqual(["Fans"]);
		expect(field("purpose").value).toBe(ANSWER);
		// The flag is gone from the saved boards, so turning suggestions back on is not undone by the next visit.
		expect(JSON.parse(store.get(BOARD_STORAGE_KEY) ?? "{}").plain).not.toBe(
			true,
		);
	}
});

it("opens the first written question, path kept, when an unlinked visit's saved screen is not in the plan", async () => {
	const base = {
		answers: {
			path: "website",
			purpose: ANSWER,
			timing: "flexible",
			updates: "self",
		},
		submissionId: "00000000-0000-4000-8000-000000000001",
	};

	for (const saved of [{ step: 40 }, { section: 40 }, { section: 9 }]) {
		store.set("software-brief-draft", JSON.stringify({ ...base, ...saved }));
		store.set(
			BOARD_STORAGE_KEY,
			JSON.stringify({ boards: {}, paused: false, plain: true }),
		);
		bodies = [];
		waiting = [];
		await setup(undefined, grantedPass, undefined, route);
		expect(current()).toBe(1);
		expect(
			controls.find((c) => c.name === "path" && c.value === "website")?.checked,
		).toBe(true);
	}
});

it("says the outline could not update while it backs off after a failed request, and reading while one is out", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await vi.advanceTimersByTimeAsync(30000);
	expect(bodies).toHaveLength(1);
	expect(core.statusLine("audience")).toBe("Reading your answers\u2026");
	waiting.shift()!({ status: 500, json: null });
	await vi.advanceTimersByTimeAsync(0);
	expect(core.statusLine("audience")).toBe(
		"The outline couldn\u2019t update just now. Trying again shortly.",
	);
	await vi.advanceTimersByTimeAsync(30000);
	expect(bodies).toHaveLength(2);
	expect(core.statusLine("audience")).toBe("Reading your answers\u2026");
});

it("resumes a draft saved by this page on the screen it was left on, lane screens included", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	click("[data-next]");
	click("[data-next]");
	expect(current()).toBe(10);
	await boardSetup(undefined);
	expect(current()).toBe(10);
	expect(core.board().cards.length).toBeGreaterThan(0);
});

it("says a full list is full after Add and after Bring back, until there is room", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	const parts = laneLabels.website.parts;

	// Three cards came from the answers; five notes fill the list.
	for (let n = 1; n <= 5; n++)
		expect(core.tryAddNote("parts", `Page ${n}`)).toBe(true);
	expect(core.fullNote("parts")).toBe("");
	expect(core.tryOpenAdd("parts")).toBe(false);
	expect(core.fullNote("parts")).toBe(laneFull(parts));

	// A set-aside card cannot come back to a full list, and the reason follows the control.
	const music = core.board().cards.find((card) => card.text === "Music")!;
	core.change(setAside(core.board(), music.id));
	expect(core.tryAddNote("parts", "Extra")).toBe(true);
	expect(core.tryBringBack(music.id)).toBe(false);

	const aside = () => core.board().cards.find((card) => card.id === music.id)!;
	expect(core.fullNoteFor(aside())).toBe(laneFull(parts));
	expect(core.tryAddNote("parts", "One more")).toBe(false);

	// Undo of the addition frees a place: the reasons go.
	core.undoLast();
	expect(core.fullNoteFor(aside())).toBe("");
	expect(core.fullNote("parts")).toBe("");
	expect(core.tryBringBack(music.id)).toBe(true);
});

// ---- By hand (docs/plans/2026-11-living-brief.md, "By hand") ---------------------------------------------------

const stopped =
	"The outline isn’t available right now. You can add your own notes.";

/** Three failed requests in a row stop the outline for the page. */
async function failThrice() {
	for (let i = 0; i < 3; i++) {
		fill("purpose", `${ANSWER} ${"more ".repeat(i + 1)}`);
		await vi.advanceTimersByTimeAsync(30000);
		waiting.shift()!({ status: 500, json: null });
		await vi.advanceTimersByTimeAsync(0);
	}
}

const toggleSuggestions = () =>
	fire(steps[1].nodes["[data-suggestions-toggle]"], "click");

it("is by hand while the AI is off or has stopped, and not while it is on or retrying", async () => {
	await boardSetup("website");
	expect(core.byHand()).toBe(false);
	toggleSuggestions();
	expect(core.byHand()).toBe(true);
	toggleSuggestions();
	expect(core.byHand()).toBe(false);
	fill("purpose", ANSWER);
	await vi.advanceTimersByTimeAsync(30000);
	waiting.shift()!({ status: 500, json: null });
	await vi.advanceTimersByTimeAsync(0);
	// One failure is only a retry coming.
	expect(core.byHand()).toBe(false);
	await vi.advanceTimersByTimeAsync(30000);
	waiting.shift()!({ status: 500, json: null });
	await vi.advanceTimersByTimeAsync(0);
	await vi.advanceTimersByTimeAsync(30000);
	waiting.shift()!({ status: 500, json: null });
	await vi.advanceTimersByTimeAsync(0);
	expect(core.byHand()).toBe(true);

	// "Write these myself" is the same switch as Turn off, so it is by hand too.
	await boardSetup("website");
	fill("purpose", ANSWER);
	click("[data-next]");
	expect(core.byHand()).toBe(false);
	fire(steps[9].nodes["[data-board-write]"], "click");
	expect(core.byHand()).toBe(true);
});

it("says a full list of only the visitor's own notes is full without Not this, with the AI on or off", async () => {
	await boardSetup("website");
	const audience = laneLabels.website.audience;
	expect(core.byHand()).toBe(false);

	// The visitor writes before any reply: the lane holds only their notes, so there is no card to set aside.
	for (let n = 1; n <= 3; n++)
		expect(core.tryAddNote("audience", `Person ${n}`)).toBe(true);
	expect(core.tryOpenAdd("audience")).toBe(false);
	expect(core.fullNote("audience")).toBe(
		`\u201c${audience}\u201d is full. Remove a note, then try again.`,
	);
	expect(core.fullNote("audience")).not.toContain("Not this");
});

it("names only controls by hand has when a list is full", async () => {
	await boardSetup("website");
	const audience = laneLabels.website.audience;
	expect(core.byHand()).toBe(false);
	expect(laneFull(audience)).toContain("Not this");

	toggleSuggestions();
	expect(core.byHand()).toBe(true);

	for (let n = 1; n <= 3; n++)
		expect(core.tryAddNote("audience", `Person ${n}`)).toBe(true);
	expect(core.tryOpenAdd("audience")).toBe(false);
	// By hand the rows have no Remove until "Edit these" is chosen, so the sentence names that.
	expect(core.fullNote("audience")).toBe(
		`\u201c${audience}\u201d is full. Choose \u201cEdit these\u201d and remove a note, then try again.`,
	);
	expect(core.fullNote("audience")).not.toContain("Not this");
});

it("keeps the sentence that names Not this by hand in a full lane that holds cards the AI made, for Add and Bring back", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers([
		said("audience", "Fans", "Fans should hear new music"),
		said("audience", "Bookers", "see upcoming shows near them"),
		said("audience", "Press", "join the mailing list"),
	]);
	const audience = laneLabels.website.audience;
	toggleSuggestions();
	expect(core.byHand()).toBe(true);
	expect(core.tryOpenAdd("audience")).toBe(false);
	expect(core.fullNote("audience")).toBe(laneFull(audience));
	expect(core.fullNote("audience")).toContain("Not this");

	// A set-aside card cannot come back to the full list; the reason follows the same rule.
	const fans = core.board().cards.find((card) => card.text === "Fans")!;
	core.change(setAside(core.board(), fans.id));
	expect(core.tryAddNote("audience", "Own note")).toBe(true);
	expect(core.tryBringBack(fans.id)).toBe(false);

	const aside = core.board().cards.find((card) => card.id === fans.id)!;
	expect(core.fullNoteFor(aside)).toBe(laneFull(audience));
});

const noteIds = (lane: string) =>
	core
		.board()
		.cards.filter((card) => card.lane === lane && card.status === "wrote")
		.map((card) => card.id);

const byHandWithNotes = async (...texts: string[]) => {
	await boardSetup("website");
	toggleSuggestions();

	for (const text of texts)
		expect(core.tryAddNote("audience", text)).toBe(true);
};

it("enters edit mode only in a by-hand lane that holds notes, and reports the first note to focus", async () => {
	await byHandWithNotes();
	expect(core.beginEditing("audience")).toBeNull();
	expect(core.editing("audience")).toBe(false);
	expect(core.tryAddNote("audience", "Fans")).toBe(true);
	expect(core.tryAddNote("audience", "Venues")).toBe(true);
	const [first] = noteIds("audience");
	expect(core.beginEditing("audience")).toBe(first);
	expect(core.editing("audience")).toBe(true);
	expect(core.editing("parts")).toBe(false);
	// Turning the AI on draws the notes as cards again: nothing is being edited.
	toggleSuggestions();
	expect(core.editing("audience")).toBe(false);
	expect(core.beginEditing("audience")).toBeNull();
});

it("applies every changed note on Done, removes an emptied one, and undoes each change", async () => {
	await byHandWithNotes("Fans", "Venues", "Press");
	const [a, b, c] = noteIds("audience");
	core.beginEditing("audience");
	core.commitEdits(
		"audience",
		{ [a]: "Fans of the band", [b]: "", [c]: "Press" },
		"done",
	);
	expect(core.editing("audience")).toBe(false);
	expect(listed("audience")).toEqual(["Fans of the band", "Press"]);
	// One Undo step for each applied change: the removal, then the edit.
	core.undoLast();
	expect(listed("audience")).toEqual(["Fans of the band", "Venues", "Press"]);
	core.undoLast();
	expect(listed("audience")).toEqual(["Fans", "Venues", "Press"]);
});

it("applies the changed notes on Enter and stays in edit mode, leaving an emptied one for Done", async () => {
	await byHandWithNotes("Fans", "Venues");
	const [a, b] = noteIds("audience");
	core.beginEditing("audience");
	core.commitEdits("audience", { [a]: "Fans of the band", [b]: "" }, "enter");
	expect(core.editing("audience")).toBe(true);
	expect(listed("audience")).toEqual(["Fans of the band", "Venues"]);
});

it("applies typed changes when the step is left, drops nothing, and removes nothing for an emptied field", async () => {
	await byHandWithNotes("Fans", "Venues");
	const [a, b] = noteIds("audience");
	core.beginEditing("audience");
	core.commitEdits("audience", { [a]: "Fans of the band", [b]: "  " }, "leave");
	expect(core.editing("audience")).toBe(false);
	expect(listed("audience")).toEqual(["Fans of the band", "Venues"]);
});

it("removes a note at once and says where focus goes: the next row, else the one before, else Add", async () => {
	await byHandWithNotes("Fans", "Venues", "Press");
	const [a, b, c] = noteIds("audience");
	core.beginEditing("audience");
	expect(core.removeRow("audience", b)).toBe(c);
	expect(listed("audience")).toEqual(["Fans", "Press"]);
	expect(core.removeRow("audience", c)).toBe(a);
	expect(core.editing("audience")).toBe(true);
	expect(core.removeRow("audience", a)).toBe("add");
	expect(core.editing("audience")).toBe(false);
	expect(listed("audience")).toEqual([]);
	core.undoLast();
	expect(listed("audience")).toEqual(["Fans"]);
});

it("names Edit these in the full sentence of a by-hand lane of notes, and keeps the other sentences for the other layouts", async () => {
	const audience = laneLabels.website.audience;
	await boardSetup("website");

	// Notes only, drawn as cards with the AI on: Remove is on each card.
	for (const n of [1, 2, 3]) core.tryAddNote("audience", `Person ${n}`);
	core.tryOpenAdd("audience");
	expect(core.fullNote("audience")).toBe(
		`\u201c${audience}\u201d is full. Remove a note, then try again.`,
	);

	// The same lane by hand is plain rows.
	toggleSuggestions();
	expect(core.fullNote("audience")).toBe(
		`\u201c${audience}\u201d is full. Choose \u201cEdit these\u201d and remove a note, then try again.`,
	);
});

// A by-hand lane that holds an AI card "Shows" and the notes "Music" and "Merch", the card then set aside: plain rows.
const rowsAfterSetAside = async (typed: string) => {
	await boardSetup("website", {
		...route,
		typedNotes: () => ({ [noteIds("audience")[0]]: typed }),
	});
	fill("purpose", ANSWER);
	await readAnswers([
		said("audience", "Shows", "see upcoming shows near them"),
	]);
	toggleSuggestions();
	expect(core.tryAddNote("audience", "Music")).toBe(true);
	expect(core.tryAddNote("audience", "Merch")).toBe(true);
	const shows = core.board().cards.find((card) => card.text === "Shows")!;
	core.change(setAside(core.board(), shows.id));
	expect(core.beginEditing("audience")).not.toBeNull();

	return shows.id;
};

it("applies the typed notes when Undo brings an AI card back and ends the rows, and does not reopen edit mode", async () => {
	await rowsAfterSetAside("Music player");
	core.undoLast();
	expect(core.editing("audience")).toBe(false);
	expect(listed("audience")).toEqual(["Shows", "Music player", "Merch"]);
	const shows = core.board().cards.find((card) => card.text === "Shows")!;
	core.change(setAside(core.board(), shows.id));
	expect(core.editing("audience")).toBe(false);
});

it("applies the typed notes when Bring back ends the rows", async () => {
	const showsId = await rowsAfterSetAside("Music player");
	expect(core.tryBringBack(showsId)).toBe(true);
	expect(core.editing("audience")).toBe(false);
	expect(listed("audience")).toEqual(["Shows", "Music player", "Merch"]);
});

it("asks whether a lane is edited without changing anything", async () => {
	await byHandWithNotes("Fans", "Venues");
	core.beginEditing("audience");

	const board = core.board();

	expect(core.editing("audience")).toBe(true);
	expect(core.editing("audience")).toBe(true);
	expect(core.editing("parts")).toBe(false);
	expect(core.board()).toBe(board);
	expect(core.editableAnswers("audience")).toEqual({});
});

it("names Remove in the full sentence while the notes are edited, and Edit these at rest", async () => {
	const audience = laneLabels.website.audience;
	await boardSetup("website");
	toggleSuggestions();

	for (const n of [1, 2, 3]) core.tryAddNote("audience", `Person ${n}`);
	core.tryOpenAdd("audience");
	expect(core.fullNote("audience")).toContain("Choose \u201cEdit these\u201d");
	core.beginEditing("audience");
	expect(core.fullNote("audience")).toBe(
		`\u201c${audience}\u201d is full. Remove a note, then try again.`,
	);
});

it("sends focus to Add when Done leaves no note, and to Edit these otherwise", async () => {
	await byHandWithNotes("Fans", "Venues");
	const [a, b] = noteIds("audience");
	core.beginEditing("audience");
	expect(core.commitEdits("audience", { [a]: "" }, "done")).toBe("edit");
	core.beginEditing("audience");
	expect(core.commitEdits("audience", { [b]: "" }, "done")).toBe("add");
});

it("keeps an existing answer to a by-hand question editable, with one Undo step for each change", async () => {
	await boardSetup("website");
	toggleSuggestions();
	expect(core.tryAddNote("questions", "Do we sell tickets online?")).toBe(true);
	expect(core.tryAddNote("questions", "Who will write the text?")).toBe(true);
	const [q1, q2] = noteIds("questions");
	core.change(answerCard(core.board(), q1, "Yes"));

	const answerOf = (id: string) =>
		core.board().cards.find((card) => card.id === id)!.answer;

	// Only the answered note has an answer field, and only while its lane is edited.
	expect(core.editableAnswers("questions")).toEqual({});
	core.beginEditing("questions");
	expect(core.editableAnswers("questions")).toEqual({ [q1]: "Yes" });
	expect(q2).toBeDefined();

	core.commitEdits("questions", {}, "enter", { [q1]: "Yes, online" });
	expect(answerOf(q1)).toBe("Yes, online");
	core.commitEdits("questions", {}, "enter", { [q1]: "" });
	expect(answerOf(q1)).toBe("");
	core.undoLast();
	expect(answerOf(q1)).toBe("Yes, online");
	core.undoLast();
	expect(answerOf(q1)).toBe("Yes");

	// Removing the note removes its answer with it.
	core.commitEdits("questions", { [q1]: "" }, "done", { [q1]: "Yes" });
	expect(listed("questions")).toEqual(["Who will write the text?"]);
});

it.each([
	["a limit", { status: 429, json: { reason: "limit" } }],
	["the server switch", { status: 403, json: { reason: "off" } }],
	["an unreadable brief", { status: 400, json: null }],
])("is by hand after %s", async (_label, answer) => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await vi.advanceTimersByTimeAsync(30000);
	// SAFETY: the route answers are plain JSON, which the board reads as unknown.
	waiting.shift()!(answer as never);
	await vi.advanceTimersByTimeAsync(0);
	expect(core.byHand()).toBe(true);
});

it("says nothing by hand in a lane the AI made no card in, and keeps the sentence that says it stopped in a lane it did", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers([said("parts", "Shows", "see upcoming shows near them")]);
	await failThrice();
	expect(core.byHand()).toBe(true);
	expect(core.statusLine("parts")).toBe(stopped);
	expect(core.statusLine("audience")).toBe("");
	expect(core.statusLine("questions")).toBe("");
	// The visitor's own note is not a card the AI made.
	expect(core.tryAddNote("audience", "Fans")).toBe(true);
	expect(core.statusLine("audience")).toBe("");
});

it("says nothing by hand with suggestions off in a lane with no AI card, and keeps the sentence in one that has one", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers([said("parts", "Shows", "see upcoming shows near them")]);
	toggleSuggestions();
	expect(core.statusLine("parts")).toBe(
		"Suggestions are off, so the outline is too. You can still add your own notes.",
	);
	expect(core.statusLine("audience")).toBe("");
});

it("keeps the AI-on status line as it was while the AI is on", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await vi.advanceTimersByTimeAsync(30000);
	expect(core.statusLine("audience")).toBe("Reading your answers…");
});

it("says the outline could not update only while a retry is coming", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await vi.advanceTimersByTimeAsync(30000);
	waiting.shift()!({ status: 500, json: null });
	await vi.advanceTimersByTimeAsync(0);
	expect(core.statusLine("audience")).toBe(
		"The outline couldn’t update just now. Trying again shortly.",
	);
	// The answers drop under the minimum: nothing will be asked, so nothing is retrying.
	fill("purpose", "A band site.");
	expect(core.statusLine("audience")).toBe("");
	// Enough words again: the retry is coming again.
	fill("purpose", ANSWER);
	expect(core.statusLine("audience")).toBe(
		"The outline couldn’t update just now. Trying again shortly.",
	);
});

it("keeps three lane screens with the AI on or off", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	toggleSuggestions();
	expect(visit().slice(0, 5)).toEqual([1, 9, 10, 11, 7]);
});

it("restores a draft left on the old purpose screen, with its purpose cards, without error and without sending them", async () => {
	const draft = JSON.stringify({
		answers: {
			path: "website",
			purpose: ANSWER,
			timing: "flexible",
			updates: "self",
		},
		step: 2,
		section: 9,
		submissionId: "00000000-0000-4000-8000-000000000001",
	});

	const card = (id: string, lane: string, text: string, status: string) => ({
		id,
		lane,
		text,
		status,
		basis: "said",
		quote: "A home for my band on the web",
		reason: "",
		answer: "",
	});

	store.set("software-brief-draft", draft);
	store.set(
		BOARD_STORAGE_KEY,
		JSON.stringify({
			boards: {
				website: {
					cards: [
						card("c1", "purpose", "A home for my band on the web", "kept"),
						card("c2", "audience", "Fans", "kept"),
						card("c3", "purpose", "Sell music", "wrote"),
					],
					seen: { purpose: ["c1"], audience: ["c2"] },
				},
			},
			paused: false,
			plain: false,
		}),
	);
	await boardSetup(undefined);
	// The old purpose screen is gone: the first written question opens.
	expect(current()).toBe(1);
	expect(core.board().cards.map((c) => c.id)).toEqual(["c2"]);
	expect(core.outline()?.map((item) => item.lane)).toEqual(["audience"]);
	expect(core.board().nextId).toBe(3);
	toReview();
	expect(JSON.stringify(savedBoard())).not.toContain('purpose"');
	await vi.advanceTimersByTimeAsync(30000);
	expect(JSON.stringify(bodies)).not.toContain("A home for my band");
	expect(JSON.stringify(bodies)).not.toContain("Sell music");
});

it("lists the outline as one line for each lane, in lane order, with no origin text", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers();
	toReview();

	const at = reviewRows().findIndex(
		(node) => node.textContent === "Brief outline",
	);

	const lines = reviewRows()[at + 1].children[0].children.map(textOf);

	expect(lines).toEqual([
		`${laneLabels.website.audience}: Fans`,
		`${laneLabels.website.parts}: Music, Shows, Mailing list`,
	]);
	expect(groupAfter("Brief outline")).not.toMatch(/From your answers|·/);
	expect(buttonsIn(reviewRows()[at + 1])).toHaveLength(1);
});

it("lists the questions lane one question to a line, an answer after its question, and the other lanes on one line", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);

	await readAnswers([
		FIRST_REPLY[0],
		said("parts", "Music", "hear new music"),
		said("parts", "Shows", "see upcoming shows near them"),
		{
			ref: "",
			lane: "questions",
			text: "Do we sell tickets online?",
			basis: "suggested",
			reason: "Shows sell tickets",
		},
		{
			ref: "",
			lane: "questions",
			text: "Who will write the text?",
			basis: "suggested",
			reason: "Someone has to",
		},
	]);

	const ask = (text: string) =>
		core.board().cards.find((card) => card.text === text)!.id;

	core.change(
		answerCard(
			core.board(),
			ask("Do we sell tickets online?"),
			"Yes, through Bandcamp",
		),
	);
	core.change(keepCard(core.board(), ask("Who will write the text?")));
	toReview();

	const at = reviewRows().findIndex(
		(node) => node.textContent === "Brief outline",
	);

	const lines = reviewRows()[at + 1].children[0].children;

	// Audience and pages stay one line each, joined by commas.
	expect(textOf(lines[0])).toBe(`${laneLabels.website.audience}: Fans`);
	expect(textOf(lines[1])).toBe(`${laneLabels.website.parts}: Music, Shows`);

	// Questions: the lane's name once, then a list item for each question, the answer after its question.
	const [label, list] = lines[2].children;

	expect(textOf(label)).toBe(`${laneLabels.website.questions}: `);
	expect(list.children.map(textOf)).toEqual([
		"Do we sell tickets online? Yes, through Bandcamp",
		"Who will write the text?",
	]);
	expect(groupAfter("Brief outline")).not.toContain("Your answer");
	expect(groupAfter("Brief outline")).not.toContain("?, ");
});

it("applies the notes typed in Edit these when the AI turning on ends the rows", async () => {
	await boardSetup("website", {
		...route,
		typedNotes: () =>
			Object.fromEntries(noteIds("audience").map((id) => [id, `Typed ${id}`])),
	});
	toggleSuggestions();
	expect(core.tryAddNote("audience", "Fans")).toBe(true);
	expect(core.tryAddNote("audience", "Venues")).toBe(true);
	core.beginEditing("audience");
	const ids = noteIds("audience");

	// Turning suggestions back on draws the notes as cards: what the fields held is kept, not dropped.
	toggleSuggestions();
	expect(core.byHand()).toBe(false);
	expect(core.editing("audience")).toBe(false);
	expect(listed("audience")).toEqual(ids.map((id) => `Typed ${id}`));
});

it("lists only the three lanes in the review", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	await readAnswers([
		said("audience", "Fans", "Fans should hear new music"),
		said(
			"purpose",
			"A home for my band on the web",
			"A home for my band on the web",
		),
	]);
	toReview();

	const outline = reviewRows().find(
		(node) => node.textContent === "Brief outline",
	);

	expect(outline).toBeDefined();
	expect(groupAfter("Brief outline")).toContain("Fans");
	expect(groupAfter("Brief outline")).not.toContain("A home for my band");

	expect(JSON.stringify(core.outline())).not.toContain("purpose");
});

it.each([
	["the old purpose screen", { section: 9 }, 1],
	["the old audience screen", { section: 10 }, 9],
	["the old pages screen", { section: 11 }, 10],
	["the old questions screen", { section: 12 }, 11],
	["a screen before the outline", { section: 7 }, 7],
	["a screen this page numbered", { section: 9, outlineScreens: 3 }, 9],
])(
	"opens a draft saved on %s on the screen this page has for it",
	async (_label, saved, expected) => {
		store.set(
			"software-brief-draft",
			JSON.stringify({
				answers: {
					path: "website",
					purpose: ANSWER,
					timing: "flexible",
					updates: "self",
				},
				submissionId: "00000000-0000-4000-8000-000000000001",
				...saved,
			}),
		);
		await boardSetup(undefined);
		expect(current()).toBe(expected);
	},
);

it("saves the screen with the number of outline screens, so the next page reads it as its own", async () => {
	await boardSetup("website");
	fill("purpose", ANSWER);
	click("[data-next]");
	expect(JSON.parse(store.get("software-brief-draft") ?? "null")).toMatchObject(
		{
			section: 9,
			outlineScreens: 3,
		},
	);
});
