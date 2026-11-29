import { describe, expect, it } from "vitest";
import { POST } from "~/pages/api/owner/requests/[id]/agreement";
import { isText } from "~/lib/type-guards";
import {
	clientSigned,
	countersignBody,
	own,
	resendOk,
	SOW_HASH,
	SOW_ID,
} from "../golden/areas/signing";
import { runCase, type CaseRecord } from "../golden/harness";

// The owner's countersignature (src/server/flows/agreement-countersign.ts) as stories, through the route on the golden
// harness (the real schema on SQLite, the clock and ids fixed): both documents executed, both packets prepared and both
// copies sent, with the route's one message; the copies are best effort, so a failed claim of the packet still answers
// the documents executed; the front checks in today's order (no sent offer, signing off) and a changed pending set. Every
// answer is held to the code it replaced by the owner-request-agreement-countersign golden corpus, and the decisions by
// tests/rules/agreement-countersign.test.ts.

const answerOf = (record: CaseRecord) => {
	const answer = record.steps[0].answer;

	return answer.outcome === "response"
		? { status: answer.status, body: isText(answer.body) ? answer.body : "" }
		: { status: "rejected", body: "" };
};

/** The subjects of the mails Resend was asked to send, in order. */
const subjects = (record: CaseRecord) =>
	record.effects.flatMap((effect) =>
		effect.kind === "fetch" && effect.host === "resend" && isText(effect.body)
			? [String(JSON.parse(effect.body).subject)]
			: [],
	);

const EXECUTED = JSON.stringify({
	ok: true,
	message: "Signed by both parties. Copy preparation needs attention.",
});

const CHANGED = JSON.stringify({
	ok: false,
	error:
		"The agreement changed or the operation failed. Reload before retrying.",
});

describe("the countersignature", () => {
	it("executes both documents, prepares both packets and sends both copies", async () => {
		const record = await runCase(POST, {
			...own("countersign", clientSigned(), countersignBody(), {
				omit: [],
				fetches: resendOk,
				final: { music: ["software_agreements"] },
			}),
		});

		expect(answerOf(record)).toEqual({ status: 200, body: EXECUTED });
		expect(subjects(record)).toEqual([
			"Your signed agreement",
			"Your signed agreement",
		]);
		expect(JSON.stringify(record.final)).not.toContain('"client_signed"');
	});

	it("answers the documents executed when the packet's claim fails", async () => {
		const record = await runCase(POST, {
			...own("claim fails", clientSigned(), countersignBody(), {
				failures: [
					{
						on: /UPDATE software_agreement_artifacts SET status='rendering'/,
						message: "d1 unavailable",
					},
				],
			}),
		});

		expect(answerOf(record)).toEqual({ status: 200, body: EXECUTED });
	});

	it("refuses with signing off, and a pending set that is not the one named", async () => {
		const off = await runCase(POST, {
			...own(
				"signing off",
				{ ...clientSigned(), signing: false },
				countersignBody(),
			),
		});

		expect(answerOf(off)).toEqual({
			status: 409,
			body: JSON.stringify({
				ok: false,
				error: "Signing is off or the offer changed.",
			}),
		});

		const sowOnly = await runCase(POST, {
			...own(
				"the SOW alone named",
				clientSigned(),
				countersignBody({ documents: [{ id: SOW_ID, hash: SOW_HASH }] }),
			),
		});

		expect(answerOf(sowOnly)).toEqual({ status: 409, body: CHANGED });
	});

	it("refuses a typed name the fonts cannot print with the one 409, and signs nothing", async () => {
		const record = await runCase(POST, {
			...own(
				"unprintable",
				clientSigned(),
				countersignBody({ typed_name: "威尔逊" }),
				{ final: { music: ["software_agreement_signatures"] } },
			),
		});

		expect(answerOf(record)).toEqual({ status: 409, body: CHANGED });
		expect(JSON.stringify(record.final)).not.toContain('"contractor"');
	});
});
