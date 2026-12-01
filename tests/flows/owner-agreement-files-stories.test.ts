import { describe, expect, it } from "vitest";
import { isObject, isText } from "~/lib/type-guards";
import {
	GET,
	PUT,
} from "~/pages/api/owner/requests/[id]/agreement-attachments";
import { merge, ORIGIN, PDF, sql } from "../golden/areas/agreement-admin";
import {
	asOwner,
	rows,
	runCase,
	type Case,
	type CaseRecord,
	type Prior,
	type Step,
} from "../golden/harness";

// The owner's upload of an agreement attachment and its download (src/server/flows/agreement-upload.ts and
// owner-agreement-files.ts) as stories, through the routes on the golden harness (the real schema on SQLite and a fake
// bucket, the clock and ids fixed): a PDF is attached to an open software request and read back; a closed request is
// refused with the object it put deleted; bytes that are not a PDF are refused before anything is stored. Every answer is
// held to the code it replaced by the owner-agreement-attachments and owner-agreement-file golden corpora, and the
// decisions by tests/rules/agreement-upload.test.ts and agreement-download.test.ts.

const BASE = "/api/owner/requests/r1/agreement-attachments";
const QUERY = { filename: "msa-draft.pdf", version: "2", date: "2026-10-01" };

const put = (extra: Partial<Step> = {}): Step => ({
	as: asOwner(),
	method: "PUT",
	path: `${BASE}?${new URLSearchParams(QUERY).toString()}`,
	params: { id: "r1" },
	headers: { origin: ORIGIN, "content-type": "application/pdf" },
	body: PDF,
	...extra,
});

/** The attachment id a step's answer reports, from its key. */
const idOf = (prior: Prior) => {
	const attachment = prior.answerJson(0).attachment;

	return (
		isObject(attachment) && "key" in attachment ? String(attachment.key) : ""
	)
		.replace(/^agreements\/attachments\//, "")
		.replace(/\.pdf$/, "");
};

const scene = (status: string, steps: Step[]): Omit<Case, "name"> => ({
	music: {
		seed: merge({ owner_requests: [rows.softwareRequest("r1", { status })] }),
	},
	setup: sql("UPDATE software_signing_settings SET software_signing_enabled=1"),
	steps,
});

const statusesOf = (record: CaseRecord) =>
	record.steps.map((step) =>
		step.answer.outcome === "response" ? step.answer.status : "rejected",
	);

const bodyOf = (record: CaseRecord, step = 0) => {
	const answer = record.steps[step]?.answer;

	return answer?.outcome === "response" && isText(answer.body)
		? answer.body
		: "";
};

describe("the owner's attachments", () => {
	it("attaches a PDF to an open software request, and reads it back", async () => {
		const record = await runCase(PUT, {
			name: "attach and read",
			...scene("reviewed", [
				put(),
				{
					as: asOwner(),
					method: "GET",
					handler: GET,
					path: (prior) => `${BASE}?attachment=${idOf(prior)}`,
					params: { id: "r1" },
				},
			]),
		});

		expect(statusesOf(record)).toEqual([200, 200]);
		expect(JSON.parse(bodyOf(record)).attachment).toMatchObject(QUERY);
	});

	it("refuses a closed request, and deletes the object it put", async () => {
		const record = await runCase(PUT, {
			name: "closed",
			...scene("withdrawn", [put({ dump: { r2: true } })]),
		});

		expect(statusesOf(record)).toEqual([409]);
		expect(JSON.stringify(record.steps[0]?.state)).not.toContain(
			"agreements/attachments/",
		);
	});

	it("refuses bytes that are not a PDF before anything is stored", async () => {
		const record = await runCase(PUT, {
			name: "not a PDF",
			...scene("reviewed", [put({ body: "hello" })]),
		});

		expect(statusesOf(record)).toEqual([400]);
		expect(bodyOf(record)).toBe(
			JSON.stringify({ ok: false, error: "The file must be a PDF." }),
		);
	});
});
