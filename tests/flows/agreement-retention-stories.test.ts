import { describe, expect, it } from "vitest";
import { POST } from "~/pages/api/owner/agreements";
import { isText } from "~/lib/type-guards";
import {
	act,
	applying,
	manifestOf,
	one,
	world,
} from "../golden/areas/agreement-admin";
import { runCase, type Case, type CaseRecord } from "../golden/harness";

// The owner's retention preview and apply (src/server/flows/agreement-retention.ts) as stories, through POST
// /api/owner/agreements on the golden harness (the real schema on SQLite and a fake bucket, the clock fixed): a preview
// lists an ended SOW past its retention with its objects; the same manifest sent back retires it, and then a preview
// finds nothing; a manifest for another storage is refused; no bucket is 503. Every answer is held to the code it replaced
// by the owner-agreements-retention golden corpora, and the decisions by tests/rules/agreement-retention.test.ts.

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
	runCase(POST, { name: "retention story", ...c });

const preview = () => act({ action: "retention-preview" });

/** The manifest the first step answered, sent back with the owner's confirmation. */
const applyPrevious = () => act((prior) => applying(manifestOf(prior)));

describe("retention", () => {
	it("lists an ended SOW past its retention, retires it, then finds nothing", async () => {
		const [listed, applied, after] = answersOf(
			await run({
				...world(one()),
				steps: [preview(), applyPrevious(), preview()],
			}),
		);

		expect(listed?.status).toBe(200);
		expect(listed?.body.manifest.agreements).toHaveLength(1);
		expect(applied).toEqual({ status: 200, body: { ok: true } });
		expect(after?.body.manifest.agreements).toEqual([]);
	});

	it("refuses a manifest for another storage, and answers no bucket 503", async () => {
		const [refused] = answersOf(
			await run({
				...world(one()),
				steps: [
					act({
						action: "retention-apply",
						confirmed: true,
						manifest: { version: 1, binding: "elsewhere", agreements: [] },
					}),
				],
			}),
		);

		expect(refused).toEqual({
			status: 409,
			body: {
				ok: false,
				error: "Review is stale or belongs to different storage.",
			},
		});

		const [missing] = answersOf(
			await run({ ...world(), r2: { missing: true }, steps: [preview()] }),
		);

		expect(missing).toEqual({
			status: 503,
			body: {
				ok: false,
				error: "Retention storage identity is not configured.",
			},
		});
	});
});
