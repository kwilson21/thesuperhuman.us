// The owner's records on one agreement (POST /api/owner/requests/[id]/agreement, actions end, hold and
// record-alternate-copy; docs/plans/2026-11-signing-conversion.md, section 3), in the order the route has always kept,
// after the request's offers the route reads for every action: the agreement of the request (none read for a route with
// no request id), then the action's rule and its batch.
// - end: `endFront` (the agreement, its status, the days it may end, with today in New York from the clock), then the
//   offers that reuse it as their MSA when it says so, `endAgreement` (MsaInUse, DateDoesNotExist, ArchiveClosed in
//   today's order), and the batch (A13 for an MSA, A14). A refused batch is not retried: the reusing offers are read again,
//   and one open now answers MsaInUse (`afterRefusedEnd`); otherwise the refusal stands.
// - hold and record-alternate-copy: the rule, the event's id, and the batch, whose refusal (the cleanup lock, or the
//   agreement deleted since the read) stands.
// The rules are in src/server/rules/agreement-record.ts.
import * as Effect from "effect/Effect";
import {
	endBatch,
	holdBatch,
	readAgreement,
	readMsaUse,
	recordCopyBatch,
} from "../agreement-store";
import {
	afterRefusedEnd,
	type CopyRecordRequest,
	endAgreement,
	endFront,
	type HoldRequest,
	holdAgreement,
	newYorkDay,
	recordCopy,
} from "../rules/agreement-record";

type OnAgreement = {
	/** The route's request id; null when it has none (or an empty one), which matches no request. */
	readonly requestId: string | null;
	readonly agreementId: string;
};

/** The agreement of the request, or none for a route with no request id. */
const agreementOf = (asked: OnAgreement) =>
	asked.requestId === null
		? Effect.succeed(null)
		: readAgreement(asked.agreementId, asked.requestId);

/** The end of an executed or abandoned agreement. */
export const endAgreementOf = (
	asked: OnAgreement & {
		readonly endedOn: string;
		/** The clock, read for today in New York where the route reads it. */
		readonly now: () => Date;
	},
) =>
	Effect.gen(function* () {
		const agreement = yield* agreementOf(asked);

		const request = {
			agreementId: asked.agreementId,
			endedOn: asked.endedOn,
			today: newYorkDay(asked.now()),
		};

		const front = yield* endFront.decide(request, { agreement });

		const reusingOffers = front.readsMsaUse
			? yield* readMsaUse(asked.agreementId)
			: [];

		const write = yield* endAgreement.decide(request, {
			agreement,
			reusingOffers,
		});

		yield* endBatch(write).pipe(
			Effect.catchTags({
				GuardRefused: (refused) =>
					readMsaUse(asked.agreementId).pipe(
						Effect.flatMap((again) =>
							afterRefusedEnd.decide(null, { reusingOffers: again }),
						),
						Effect.andThen(Effect.fail(refused)),
					),
			}),
		);
	});

/** A legal hold put on the agreement, or taken off. */
export const holdAgreementOf = (
	asked: OnAgreement &
		Omit<HoldRequest, "agreementId"> & { readonly newId: () => string },
) =>
	Effect.gen(function* () {
		const agreement = yield* agreementOf(asked);
		const write = yield* holdAgreement.decide(asked, { agreement });

		yield* holdBatch(write, asked.newId());
	});

/** A copy of the agreement delivered outside the website. */
export const recordCopyOf = (
	asked: OnAgreement &
		Omit<CopyRecordRequest, "agreementId"> & { readonly newId: () => string },
) =>
	Effect.gen(function* () {
		const agreement = yield* agreementOf(asked);
		const write = yield* recordCopy.decide(asked, { agreement });

		yield* recordCopyBatch(write, asked.newId());
	});
