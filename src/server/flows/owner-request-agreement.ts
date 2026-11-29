// The owner's actions on a request's agreements (POST /api/owner/requests/[id]/agreement;
// docs/plans/2026-11-signing-conversion.md, section 3), in the order the route has always kept: the request's offers
// first, for every action (`readRequestOffers`, the offers store's plain read of every version; a missing or empty request
// id reads nothing, B3), then the action's flow. Only countersign and abandon use the offers (`sentOfferOf` picks the sent
// one); the others read them all the same, so a failed read is their 500 too, as it always was.
import * as Effect from "effect/Effect";
import type { OwnerAgreementAction } from "../../lib/agreement-owner-input";
import { readRequestOffers } from "../agreement-store";
import { countersignAgreement } from "./agreement-countersign";
import { retryArtifact, retryCopy } from "./agreement-retry";

/** The actions on these flows. */
export type ConvertedAction = Extract<
	OwnerAgreementAction,
	{ action: "countersign" | "retry-copy" | "retry-artifact" }
>;

export type OwnerAgreementAsked = {
	/** The route's request id; null when it has none (or an empty one), which matches no request. */
	readonly requestId: string | null;
	readonly action: ConvertedAction;
	/** The owner's email, as signed in. */
	readonly actor: string;
	/** The owner's request: the browser evidence a countersignature records. */
	readonly request: Request;
	/** The sender of the emails (env.CONTACT_FROM_EMAIL; unused when the mail is not configured). */
	readonly from: string;
	/** The site origin the emails link to. */
	readonly origin: string;
	/** The time, read at each point the route reads it. */
	readonly now: () => Date;
	/** A new id, in the order the route draws them. */
	readonly newId: () => string;
};

/** What the action did: countersigned (the route answers with its message), or done. */
export type OwnerAgreementDone = "countersigned" | "done";

/** The request's offers, then the action. */
export const ownerAgreementAction = (asked: OwnerAgreementAsked) =>
	Effect.gen(function* () {
		const offers =
			asked.requestId === null ? [] : yield* readRequestOffers(asked.requestId);

		const action = asked.action;

		if (action.action === "countersign") {
			yield* countersignAgreement({
				...asked,
				offers,
				documents: action.documents,
				typedName: action.typed_name,
			});

			return "countersigned" satisfies OwnerAgreementDone;
		}

		const retried = {
			...asked,
			agreementId: action.agreement_id,
		};

		if (action.action === "retry-copy")
			yield* retryCopy({
				...retried,
				confirmedNotSent: action.confirmedNotSent,
			});
		else
			yield* retryArtifact({
				...retried,
				expectedAttempt: action.expectedAttempt,
				confirmedStale: action.confirmedStale,
			});

		return "done" satisfies OwnerAgreementDone;
	});
