// The owner's two retries on one agreement (POST /api/owner/requests/[id]/agreement, actions retry-copy and
// retry-artifact; docs/plans/2026-11-signing-conversion.md, section 3), in the order the route has always kept. Both
// first read the request's offers (`readRequestOffers`), as the route reads them for every action, though neither uses
// them (their failure is still the route's 500), then the agreement of the request (`agreementOfRequest`: 404 without
// one); a missing or empty request id reads nothing and is answered as an unknown agreement (B3).
//
// - retry-copy: the failed (and confirmed stale) copies and current notices reset (`resetMessages`), then the signing
//   notices (`deliverNotices`), then the copies (`deliverCopies`). Every failure reaches the route.
// - retry-artifact: the owner's recovery of a stale attempt (`recoverStaleAttempt`: refused, 409, unless confirmed and
//   still rendering under that attempt a minute on), the renderer loaded, the MSA the agreement names read, then the
//   MSA's packet, the agreement's packet (`preparePacket`, whose own failures are logged and recorded as failed inside
//   it; with no bucket it fails `StorageUnavailable`, B3's 503, before its claim) and the copies.
import * as Effect from "effect/Effect";
import { AgreementPacket } from "../agreement-services";
import {
	readAgreement,
	readPacketMsaId,
	readRequestOffers,
} from "../agreement-store";
import { agreementOfRequest } from "../rules/agreement-record";
import {
	deliverCopies,
	deliverNotices,
	resetMessages,
} from "./agreement-messages";
import { preparePacket, recoverStaleAttempt } from "./agreement-packet";

/** What both retries are asked with. */
export type RetryRequest = {
	/** The route's request id; null when it has none (or an empty one), which matches no request. */
	readonly requestId: string | null;
	readonly agreementId: string;
	/** The sender of the emails (env.CONTACT_FROM_EMAIL; unused when the mail is not configured). */
	readonly from: string;
	/** The site origin the emails link to. */
	readonly origin: string;
	/** The time, read at each point the route reads it. */
	readonly now: () => Date;
	/** A new id, in the order the route draws them. */
	readonly newId: () => string;
};

/** The request's offers, read for every action, then the agreement of the request. */
export const requestAgreement = (request: {
	readonly requestId: string | null;
	readonly agreementId: string;
}) =>
	Effect.gen(function* () {
		if (request.requestId === null)
			return yield* agreementOfRequest.decide(null, { agreement: null });

		yield* readRequestOffers(request.requestId);

		const agreement = yield* readAgreement(
			request.agreementId,
			request.requestId,
		);

		return yield* agreementOfRequest.decide(null, { agreement });
	});

/** retry-copy: reset, then the notices, then the copies. */
export const retryCopy = (
	request: RetryRequest & { readonly confirmedNotSent: boolean },
) =>
	Effect.gen(function* () {
		yield* requestAgreement(request);

		yield* resetMessages({
			agreementId: request.agreementId,
			confirmedNotSent: request.confirmedNotSent,
			now: request.now,
		});

		yield* deliverNotices({ ...request });
		yield* deliverCopies({ ...request });
	});

/** retry-artifact: the recovery, the renderer, the MSA's id, both packets, then the copies. */
export const retryArtifact = (
	request: RetryRequest & {
		readonly expectedAttempt: string | undefined;
		readonly confirmedStale: boolean;
	},
) =>
	Effect.gen(function* () {
		yield* requestAgreement(request);

		yield* recoverStaleAttempt(request);

		yield* (yield* AgreementPacket).load;

		const msaId = yield* readPacketMsaId(request.agreementId);

		if (msaId) yield* preparePacket({ ...request, agreementId: msaId });

		yield* preparePacket(request);
		yield* deliverCopies(request);
	});
