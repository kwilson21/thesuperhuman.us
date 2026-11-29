// The owner's actions on a request's agreements (POST /api/owner/requests/[id]/agreement;
// docs/plans/2026-11-signing-conversion.md, section 3), in the order the route has always kept: the time the actions
// record, read first; the request's offers, for every action (`readRequestOffers`, the offers store's plain read of every
// version; a missing or empty request id reads nothing, B3); then the action's flow. Only countersign and abandon use the
// offers (`sentOfferOf` picks the sent one); the others read them all the same, so a failed read is their 500 too, as it
// always was.
import * as Effect from "effect/Effect";
import type { OwnerAgreementAction } from "../../lib/agreement-owner-input";
import { readRequestOffers } from "../agreement-store";
import type { RequestOfferRow } from "../rules/agreement-countersign";
import { abandonAgreement } from "./agreement-abandon";
import { countersignAgreement } from "./agreement-countersign";
import {
	endAgreementOf,
	holdAgreementOf,
	recordCopyOf,
} from "./agreement-record";
import { retryArtifact, retryCopy } from "./agreement-retry";

export type OwnerAgreementAsked = {
	/** The route's request id; null when it has none (or an empty one), which matches no request. */
	readonly requestId: string | null;
	readonly action: OwnerAgreementAction;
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

/** The action on its flow. */
const actionOf = (
	asked: OwnerAgreementAsked,
	at: string,
	offers: readonly RequestOfferRow[],
) => {
	const action = asked.action;

	switch (action.action) {
		case "countersign":
			return countersignAgreement({
				...asked,
				offers,
				documents: action.documents,
				typedName: action.typed_name,
			});
		case "abandon":
			return abandonAgreement({
				...asked,
				offers,
				documents: action.documents,
				reason: action.reason,
				at,
			});
		case "end":
			return endAgreementOf({
				...asked,
				agreementId: action.agreement_id,
				endedOn: action.ended_on,
			});
		case "hold":
			return holdAgreementOf({
				...asked,
				agreementId: action.agreement_id,
				held: action.held,
				at,
			});
		case "record-alternate-copy":
			return recordCopyOf({
				...asked,
				agreementId: action.agreement_id,
				role: action.role,
				method: action.method,
				at,
			});
		case "retry-copy":
			return retryCopy({
				...asked,
				agreementId: action.agreement_id,
				confirmedNotSent: action.confirmedNotSent,
			});
		case "retry-artifact":
			return retryArtifact({
				...asked,
				agreementId: action.agreement_id,
				expectedAttempt: action.expectedAttempt,
				confirmedStale: action.confirmedStale,
			});
	}
};

/** The request's offers, then the action. */
export const ownerAgreementAction = (asked: OwnerAgreementAsked) =>
	Effect.gen(function* () {
		const at = asked.now().toISOString();

		const offers =
			asked.requestId === null
				? []
				: yield* readRequestOffers(asked.requestId);

		yield* actionOf(asked, at, offers);

		return (
			asked.action.action === "countersign" ? "countersigned" : "done"
		) satisfies OwnerAgreementDone;
	});
