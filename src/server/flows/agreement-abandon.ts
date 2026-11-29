// The owner's abandon of a signing the client signed (POST /api/owner/requests/[id]/agreement, action abandon;
// docs/plans/2026-11-signing-conversion.md, section 3), in the order the route has always kept, from the request's offers
// the route read first: the sent offer (`abandonFront`: NoSentOffer); the offer's agreements (`abandonPending`: the
// client-signed documents are the ones named); the offer's invoices (`abandonSigning`: no first deposit counts); each
// document's event and obsolete-notice ids, drawn in the order the batch's statements bind them; and the batch (A12, A11,
// the retirement). A refused batch (GuardRefused: a guard raised, or a row it refers to was deleted since the read) is not
// retried: the invoices are read again, and a deposit that counts now answers DepositCounts, as today's catch does
// (`afterRefusedAbandon`); otherwise the refusal stands. The rules are in src/server/rules/agreement-abandon.ts.
import * as Effect from "effect/Effect";
import {
	abandonBatch,
	readOfferAgreements,
	readOfferDeposits,
} from "../agreement-store";
import {
	type AbandonRequest,
	abandonFront,
	abandonPending,
	abandonSigning,
	afterRefusedAbandon,
} from "../rules/agreement-abandon";
import {
	type RequestOfferRow,
	type SentOfferRow,
	sentOfferOf,
} from "../rules/agreement-countersign";

export type AbandonAsked = Omit<AbandonRequest, "requestId"> & {
	/** The route's request id, whose offers were read (null reads none, and no version is sent). */
	readonly requestId: string | null;
	/** The request's offers, as the route read them first. */
	readonly offers: readonly RequestOfferRow[];
	/** A new id, in the order the route draws them. */
	readonly newId: () => string;
};

/** The abandon, in one batch, or the refusal today's route answers. */
export const abandonAgreement = (asked: AbandonAsked) =>
	Effect.gen(function* () {
		const offers = asked.offers;

		yield* abandonFront.decide(null, { offers });

		// SAFETY: `abandonFront` refused unless a version is sent.
		const offer = sentOfferOf(offers) as SentOfferRow;

		// SAFETY: a version is read only for a request id, so with one sent the request id is there.
		const request = { ...asked, requestId: asked.requestId as string };

		const agreements = yield* readOfferAgreements(offer.id);

		yield* abandonPending.decide(request, { offers, agreements });

		const invoices = yield* readOfferDeposits(offer.id);

		const write = yield* abandonSigning.decide(request, {
			offers,
			agreements,
			invoices,
		});

		// Each document's event and obsolete-notice ids, in the order the batch's statements bind them.
		const ids = write.documents.map(() => ({
			eventId: asked.newId(),
			obsoleteEventId: asked.newId(),
		}));

		yield* abandonBatch(write, ids).pipe(
			Effect.catchTags({
				GuardRefused: (refused) =>
					readOfferDeposits(offer.id).pipe(
						Effect.flatMap((again) =>
							afterRefusedAbandon.decide(null, { invoices: again }),
						),
						Effect.andThen(Effect.fail(refused)),
					),
			}),
		);
	});
