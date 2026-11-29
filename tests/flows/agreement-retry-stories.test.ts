import { describe, expect, it } from "vitest";
import { POST } from "~/pages/api/owner/requests/[id]/agreement";
import { isText } from "~/lib/type-guards";
import {
	delivered,
	executed,
	forAgreement,
	own,
	resendOk,
	smallPackets,
	storedPackets,
} from "../golden/areas/signing";
import { runCase, type Case, type CaseRecord } from "../golden/harness";

// The owner's two retries (src/server/flows/agreement-retry.ts, on the packet and email flows in agreement-packet.ts and
// agreement-messages.ts) as stories, through the route on the golden harness (the real schema on SQLite, the clock and
// ids fixed): retry-artifact prepares both packets and sends the copies, recovers a stale attempt only once the owner
// confirms it, keeps a failed step inside the packet (logged and marked failed, the answer still 200) and answers no
// bucket 503; retry-copy resets the failed copies and sends them. Every answer is held to the code it replaced by the
// owner-request-agreement-retry-artifact and -retry-copy golden corpora, and the decisions by the rule tests.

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

/** Every console line the case wrote, each joined into one line. */
const logsOf = (record: CaseRecord) =>
	record.effects.flatMap((effect) =>
		effect.kind === "console" ? [effect.args.map(String).join(" ")] : [],
	);

/** The packet rows at the end, by agreement: status and the step a failure reached. */
const packets = async (c: Case) => {
	const record = await runCase(POST, {
		...c,
		final: { music: ["software_agreement_artifacts"] },
	});

	return record;
};

const OK = JSON.stringify({ ok: true });

const withMail = { omit: [], fetches: resendOk };

describe("retry-artifact", () => {
	it("prepares both packets from the stored ones, then sends both copies", async () => {
		const record = await runCase(
			POST,
			own("prepare and send", executed(), forAgreement("retry-artifact"), {
				r2: { seed: storedPackets },
				...withMail,
			}),
		);

		expect(answerOf(record)).toEqual({ status: 200, body: OK });
		expect(subjects(record)).toEqual([
			"Your signed agreement",
			"Your signed agreement",
		]);
		expect(logsOf(record)).toEqual([]);
	});

	it("keeps a failed put inside the packet: logged on its own line, marked failed at storage, and the answer 200", async () => {
		const record = await packets(
			own("a put fails", executed(), forAgreement("retry-artifact"), {
				r2: { fails: ["put"] },
			}),
		);

		expect(answerOf(record)).toEqual({ status: 200, body: OK });
		expect(logsOf(record)).toEqual([
			"Agreement artifact preparation failed: Error r2 put failed",
			"Agreement artifact preparation failed: Error r2 put failed",
		]);
		expect(JSON.stringify(record.final)).toContain('"error_code":"storage"');
	});

	it("answers no bucket 503 before any packet is claimed", async () => {
		const record = await runCase(
			POST,
			own("no bucket", executed(), forAgreement("retry-artifact"), {
				r2: { missing: true },
			}),
		);

		expect(answerOf(record)).toEqual({
			status: 503,
			body: JSON.stringify({ ok: false }),
		});
	});

	it("refuses to recover an attempt the owner did not confirm, and recovers it once confirmed", async () => {
		const attempt = "11111111-2222-4333-8444-555555555555";

		const stale = executed({
			sow: {
				status: "executed",
				artifact: {
					status: "rendering",
					attempt_id: attempt,
					attempted_at: "2026-11-13T11:00:00.000Z",
				},
			},
		});

		const refused = await runCase(
			POST,
			own(
				"unconfirmed",
				stale,
				forAgreement("retry-artifact", { expectedAttempt: attempt }),
			),
		);

		expect(answerOf(refused)).toEqual({
			status: 409,
			body: JSON.stringify({
				ok: false,
				error: "Check the stale preparation attempt before recovery.",
			}),
		});

		const recovered = await runCase(
			POST,
			own(
				"confirmed",
				stale,
				forAgreement("retry-artifact", {
					expectedAttempt: attempt,
					confirmedStale: true,
				}),
				{ r2: { seed: storedPackets } },
			),
		);

		expect(answerOf(recovered)).toEqual({ status: 200, body: OK });
	});

	it("answers an agreement of no request 404", async () => {
		const record = await runCase(
			POST,
			own(
				"unknown",
				executed(),
				forAgreement(
					"retry-artifact",
					{},
					"00000000-0000-4000-8000-0000000000ff",
				),
			),
		);

		expect(answerOf(record)).toEqual({
			status: 404,
			body: JSON.stringify({ ok: false }),
		});
	});
});

describe("retry-copy", () => {
	it("resets the failed copies and sends them", async () => {
		const record = await runCase(
			POST,
			own("failed copies", delivered("failed"), forAgreement("retry-copy"), {
				...smallPackets,
				...withMail,
			}),
		);

		expect(answerOf(record)).toEqual({ status: 200, body: OK });
		expect(subjects(record)).toEqual([
			"Your signed agreement",
			"Your signed agreement",
		]);
	});

	it("leaves copies stuck sending alone until the owner confirms they did not go out", async () => {
		const stuck = delivered("sending", {
			attempted_at: "2026-11-13T11:00:00.000Z",
		});

		const unconfirmed = await runCase(
			POST,
			own("unconfirmed", stuck, forAgreement("retry-copy"), {
				...smallPackets,
				...withMail,
			}),
		);

		expect(subjects(unconfirmed)).toEqual([]);

		const confirmed = await runCase(
			POST,
			own(
				"confirmed",
				stuck,
				forAgreement("retry-copy", { confirmedNotSent: true }),
				{ ...smallPackets, ...withMail },
			),
		);

		expect(subjects(confirmed)).toEqual([
			"Your signed agreement",
			"Your signed agreement",
		]);
	});
});
