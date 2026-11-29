import { describe, expect, it } from "vitest";
import { POST } from "~/pages/api/owner/agreements";
import { isText } from "~/lib/type-guards";
import {
	act,
	CONFIG_VALUES,
	MSA,
	twoVersions,
} from "../golden/areas/agreement-admin";
import { runCase, type Case, type CaseRecord } from "../golden/harness";

// The owner's agreement settings (src/server/flows/agreement-templates.ts) as stories, through POST
// /api/owner/agreements on the golden harness (the real schema on SQLite, the clock and ids fixed): a template is
// published, then the same text is refused, then a label in use is refused; a stored version is read with its
// comparison; a preview fills the text; the contractor's details are saved and a stale version refused; signing is
// switched; the clean-up runs. Every answer is held to the code it replaced by the owner-agreements golden corpora, and
// the decisions by tests/rules/agreement-templates.test.ts.

const answersOf = (record: CaseRecord) =>
	record.steps.map((step) => {
		const answer = step.answer;

		return answer.outcome === "response"
			? {
					status: answer.status,
					body: isText(answer.body) ? JSON.parse(answer.body) : null,
				}
			: { status: "rejected", body: null };
	});

const run = (c: Omit<Case, "name">) =>
	runCase(POST, { name: "settings story", ...c });

const publish = (over: { [key: string]: string | number | boolean } = {}) =>
	act({
		action: "publish",
		kind: "msa",
		text: MSA,
		expectedCurrentVersion: 0,
		versionLabel: "m1",
		confirmed: true,
		...over,
	});

describe("templates", () => {
	it("publishes a version, then refuses the same text, then a label in use", async () => {
		const record = await run({
			steps: [
				publish(),
				publish({ expectedCurrentVersion: 1, versionLabel: "m2" }),
				publish({
					text: `${MSA}\nRevised.`,
					expectedCurrentVersion: 1,
					versionLabel: "m1",
				}),
			],
		});

		const [first, again, label] = answersOf(record);

		expect(first?.status).toBe(200);
		expect(first?.body).toMatchObject({
			ok: true,
			version: 1,
			versionLabel: "m1",
		});
		expect(again).toEqual({
			status: 409,
			body: { ok: false, error: "This text matches m1. Nothing to publish." },
		});
		expect(label).toEqual({
			status: 409,
			body: {
				ok: false,
				error: "m1 is already used for the MSA. Choose another label.",
			},
		});
	});

	it("refuses a publish that is not confirmed, and a stale expected version", async () => {
		const record = await run({
			steps: [
				publish({ confirmed: false }),
				publish({ expectedCurrentVersion: 3 }),
			],
		});

		expect(answersOf(record)).toEqual([
			{
				status: 400,
				body: {
					ok: false,
					error: "Confirm publication of a new immutable version.",
				},
			},
			{
				status: 409,
				body: { ok: false, error: "The agreement could not be saved." },
			},
		]);
	});

	it("reads a stored version with its comparison, and answers a missing one 404", async () => {
		const record = await run({
			music: {
				seed: { software_agreement_templates: await twoVersions("msa") },
			},
			steps: [
				act({ action: "template-version", kind: "msa", version: 2 }),
				act({ action: "template-version", kind: "msa", version: 9 }),
			],
		});

		const [found, missing] = answersOf(record);

		expect(found?.status).toBe(200);
		expect(found?.body).toMatchObject({ ok: true, version: 2 });
		expect(found?.body.compare).not.toBeNull();
		expect(missing).toEqual({
			status: 404,
			body: { ok: false, error: "That version was not found." },
		});
	});

	it("previews a text filled with sample values", async () => {
		const [preview] = answersOf(
			await run({
				steps: [
					act({
						action: "preview",
						kind: "msa",
						text: MSA,
						expectedCurrentVersion: 0,
					}),
				],
			}),
		);

		expect(preview?.status).toBe(200);
		expect(preview?.body.compare).toBeNull();
		expect(preview?.body.text).not.toContain("{{");
	});
});

describe("the contractor, the switch and the clean-up", () => {
	it("saves the contractor's details, then refuses the same expected version", async () => {
		const config = {
			action: "config",
			values: CONFIG_VALUES,
			expectedCurrentVersion: 0,
		};

		expect(answersOf(await run({ steps: [act(config), act(config)] }))).toEqual(
			[
				{ status: 200, body: { ok: true } },
				{
					status: 409,
					body: { ok: false, error: "The agreement could not be saved." },
				},
			],
		);
	});

	it("switches signing, and cleans up access", async () => {
		expect(
			answersOf(
				await run({
					steps: [
						act({ action: "setting", enabled: true, confirmed: true }),
						act({ action: "access-cleanup", confirmed: true }),
					],
				}),
			),
		).toEqual([
			{ status: 200, body: { ok: true } },
			{ status: 200, body: { ok: true } },
		]);
	});
});
