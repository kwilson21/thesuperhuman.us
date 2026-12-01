// The owner's countersignature (POST /api/owner/requests/[id]/agreement, action countersign;
// docs/plans/2026-11-signing-conversion.md, section 3), in the order the route has always kept, from the request's
// offers the route read first: the signing setting, read only when a version is sent (`countersignFront`: OfferChanged);
// the offer's agreements (`countersignPending`: the client-signed documents are the ones named); the time and the
// receipt id; the whole countersignature (`countersign`: the contractor snapshot, the names the fonts print, the browser
// evidence, the SOW, the client's address); each pending document's signature, event and obsolete-notice ids, drawn in
// the order the batch's statements bind them; and the batch (A10, A8, A11), whose raised guard or row written first is
// GuardRefused, not retried.
//
// Once the documents are executed, the signed copies are best effort, as today's single `try` made them: the renderer
// loaded, the MSA the SOW names read, the MSA's packet, the SOW's packet (`preparePacket`, whose own failures are logged
// and recorded inside it) and the copies (`deliverCopies`), stopping at the first failure that escapes them and ignoring
// it by name, so the owner is answered as the documents are: executed. The owner's retry-artifact prepares what did not.
import * as Effect from "effect/Effect";
import { AgreementPacket } from "../agreement-services";
import {
	countersignBatch,
	readOfferAgreements,
	readPacketMsaId,
	readSigningEnabled,
} from "../agreement-store";
import {
	type CountersignOfferFacts,
	type CountersignRequest,
	countersign,
	countersignFront,
	countersignPending,
	type RequestOfferRow,
	sentOfferOf,
	type SentOfferRow,
} from "../rules/agreement-countersign";
import { deliverCopies } from "./agreement-messages";
import { preparePacket } from "./agreement-packet";

export type CountersignAsked = Omit<CountersignRequest, "ip" | "userAgent"> & {
	/** The request's offers, as the route read them first (none for a route with no request id). */
	readonly offers: readonly RequestOfferRow[];
	/** The owner's request: the browser evidence. */
	readonly request: Request;
	/** The sender of the copies (env.CONTACT_FROM_EMAIL; unused when the mail is not configured). */
	readonly from: string;
	/** The site origin the copies link to. */
	readonly origin: string;
	/** The time, read at each point the route reads it. */
	readonly now: () => Date;
	/** A new id, in the order the route draws them. */
	readonly newId: () => string;
};

/** The signed copies of the countersigned SOW and of the MSA it names, best effort (see above). */
const signedCopies = (asked: CountersignAsked, sowId: string) =>
	Effect.gen(function* () {
		yield* (yield* AgreementPacket).load;

		const msaId = yield* readPacketMsaId(sowId);

		if (msaId) yield* preparePacket({ ...asked, agreementId: msaId });

		yield* preparePacket({ ...asked, agreementId: sowId });
		yield* deliverCopies({ ...asked, agreementId: sowId });
	});

/** What the countersignature proper reads and draws besides the store: the owner's request, the clock, ids. */
export type CountersignDraws = Omit<
	CountersignAsked,
	"offers" | "from" | "origin"
>;

/**
 * The countersignature proper, once the front check passed (a sent offer, signing on): the pending documents, then the
 * batch. Answers the SOW's id; nothing is prepared or sent here.
 */
export const countersignAndStore = (
	asked: CountersignDraws,
	offerFacts: CountersignOfferFacts,
	offer: SentOfferRow,
) =>
	Effect.gen(function* () {
		const agreements = yield* readOfferAgreements(offer.id);
		const facts = { ...offerFacts, agreements };

		yield* countersignPending.decide({ documents: asked.documents }, facts);

		const at = asked.now().toISOString();
		const receiptId = asked.newId();
		const headers = asked.request.headers;

		const write = yield* countersign.decide(
			{
				documents: asked.documents,
				typedName: asked.typedName,
				actor: asked.actor,
				ip: headers.get("cf-connecting-ip"),
				userAgent: headers.get("user-agent"),
				at,
				receiptId,
			},
			facts,
		);

		// Each document's signature, event and obsolete-notice ids, in the order the batch's statements bind them.
		const ids = write.documents.map(() => ({
			signatureId: asked.newId(),
			eventId: asked.newId(),
			obsoleteEventId: asked.newId(),
		}));

		yield* countersignBatch(write, ids);

		return write.sowId;
	});

/** The countersignature; answers once the documents are executed, whatever the copies did. */
export const countersignAgreement = (asked: CountersignAsked) =>
	Effect.gen(function* () {
		const sent = sentOfferOf(asked.offers);

		const signingEnabled =
			sent === null
				? null
				: ((yield* readSigningEnabled())?.software_signing_enabled ?? null);

		const offerFacts = { offers: asked.offers, signingEnabled };

		yield* countersignFront.decide(null, offerFacts);

		// SAFETY: `countersignFront` refused unless a version is sent.
		const sowId = yield* countersignAndStore(
			asked,
			offerFacts,
			sent as SentOfferRow,
		);

		// Executed: the copies are best effort, each failure that escapes them ignored by name.
		yield* signedCopies(asked, sowId).pipe(
			Effect.catchTags({
				RendererNotLoaded: () => Effect.void,
				StorageUnavailable: () => Effect.void,
				AgreementStoreFailed: () => Effect.void,
				CopyPacketReadFailed: () => Effect.void,
				HashFailed: () => Effect.void,
				AgreementMailFailed: () => Effect.void,
			}),
		);
	});
