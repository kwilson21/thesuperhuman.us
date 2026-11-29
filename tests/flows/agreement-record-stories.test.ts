import { describe, expect, it } from "vitest";
import { POST } from "~/pages/api/owner/requests/[id]/agreement";
import { isText } from "~/lib/type-guards";
import {
	abandonBody,
	clientSigned,
	deposit,
	executed,
	forAgreement,
	MSA_ID,
	own,
	ownerJson,
	SOW_ID,
} from "../golden/areas/signing";
import { runCase, type CaseRecord } from "../golden/harness";

// The owner's abandon, end, hold and copy record (src/server/flows/agreement-abandon.ts and agreement-record.ts) as
// stories, through the route on the golden harness (the real schema on SQLite, the clock and ids fixed): each action
// writes and answers 200; an abandon is refused while a first deposit counts, and a deposit that appears before the batch
// is explained after the guard refuses it; an end is refused outside the days it may take and while an open offer reuses
// the MSA; an unknown agreement is 404. Every answer is held to the code it replaced by the owner request golden corpora,
// and the decisions by the rule tests.

const answerOf = (record: CaseRecord, step = 0) => {
	const answer = record.steps[step].answer;

	return answer.outcome === "response"
		? { status: answer.status, body: isText(answer.body) ? answer.body : "" }
		: { status: "rejected", body: "" };
};

const OK = { status: 200, body: JSON.stringify({ ok: true }) };

const refused = (status: number, error?: string) => ({
	status,
	body: JSON.stringify(
		error === undefined ? { ok: false } : { ok: false, error },
	),
});

const DEPOSIT_BLOCK =
	"Void the deposit invoice first, or refund it in Stripe and record the refund with owner:stripe:reconcile --software-deposit-refunded.";

const endOn = (ended_on: string, id: string = SOW_ID) =>
	forAgreement("end", { ended_on, confirmed: true }, id);

describe("abandon", () => {
	it("abandons the documents the client signed, and refuses while a first deposit counts", async () => {
		expect(
			answerOf(
				await runCase(POST, own("abandon", clientSigned(), abandonBody())),
			),
		).toEqual(OK);

		const blocked = await runCase(
			POST,
			own(
				"a deposit",
				clientSigned({ extra: { software_invoices: [deposit("open")] } }),
				abandonBody(),
			),
		);

		expect(answerOf(blocked)).toEqual(refused(409, DEPOSIT_BLOCK));
	});

	it("explains a refused batch by the deposit that appeared before it", async () => {
		const record = await runCase(
			POST,
			own("a deposit appears", clientSigned(), abandonBody(), {
				interleave: [
					{
						on: /UPDATE software_agreements SET status='abandoned'/,
						label: "a deposit appears",
						run: (sqlite) =>
							sqlite.exec(
								"INSERT INTO software_invoices(id,request_id,offer_id,milestone_index,kind,amount_cents,days_until_due,status,created_by,created_at,updated_at) VALUES('si9','r1','o1',0,'deposit',50000,7,'open','o','t','t')",
							),
					},
				],
			}),
		);

		expect(answerOf(record)).toEqual(refused(409, DEPOSIT_BLOCK));
	});
});

describe("end, hold and a copy record", () => {
	it("ends an executed SOW, holds it and records a copy", async () => {
		const record = await runCase(POST, {
			...own("records", executed(), endOn("2026-11-13")),
			steps: [
				ownerJson(endOn("2026-11-13")),
				ownerJson(forAgreement("hold", { held: true })),
				ownerJson(
					forAgreement("record-alternate-copy", {
						role: "client",
						method: "Courier",
						confirmed: true,
					}),
				),
			],
		});

		expect([0, 1, 2].map((step) => answerOf(record, step))).toEqual([
			OK,
			OK,
			OK,
		]);
	});

	it("refuses an end date after today, and an agreement of no request", async () => {
		expect(
			answerOf(
				await runCase(POST, own("later", executed(), endOn("2099-01-01"))),
			),
		).toEqual(refused(409, "Use an end date from signing through today."));

		expect(
			answerOf(
				await runCase(
					POST,
					own(
						"unknown",
						executed(),
						forAgreement(
							"hold",
							{ held: true },
							"00000000-0000-4000-8000-0000000000ff",
						),
					),
				),
			),
		).toEqual(refused(404));
	});

	it("ends an MSA no open offer reuses", async () => {
		expect(
			answerOf(
				await runCase(
					POST,
					own("an MSA", executed(), endOn("2026-11-13", MSA_ID)),
				),
			),
		).toEqual(OK);
	});
});
