// A visitor's signing or archive session: the cookie's token, hashed, finds the stored row; the rules in
// src/server/rules/agreement-session.ts say whether it still counts. The two reads (the session, and for a signing session
// the offer it names) are plain; no statement decides. Shared by the download and attachment routes, the signing link and
// the signing form's routes (`offerSession`, src/server/flows/signing-front.ts). The shared function in
// src/lib/agreement-access.ts (`agreementSession`) stays in place for the pages that still read it.
import * as Effect from "effect/Effect";
import { studioSessionFromRequest } from "../../lib/audio-client-access";
import { hashValue } from "../../lib/client-portal";
import { hashOfferToken } from "../../lib/software-offers";
import { sessionTokenOf } from "../agreement-input";
import { hashing } from "../agreement-services";
import {
	readSession,
	readSigningOffer,
	readStudioSession,
} from "../agreement-store";
import {
	openSession,
	openStudioSession,
	sessionOfOffer,
	signingIsLive,
	type StoredAgreementSession,
} from "../rules/agreement-session";

/**
 * The visitor's open session of this purpose, or null when they have none (no cookie, not found, expired, or not live).
 * The instant the session must be open at is read once the token is hashed and before the session is read, as today's
 * `agreementSession` (src/lib/agreement-access.ts) bound it into its query: a session that expires while it is being read
 * still counts here, and a later guard decides it. With `offerId` (the signing link and the signing form's routes), a
 * session of another offer is none, decided before the offer it names is read, as today; without it (the downloads and
 * the attachments), every session of the purpose is read through.
 */
export const visitorSession = (
	request: Request,
	purpose: "agreement" | "archive",
	now: () => Date,
	offerId?: string,
) =>
	Effect.gen(function* () {
		const token = sessionTokenOf(request, purpose);

		if (token === null) return null;

		const hash = yield* hashing(() => hashOfferToken(token));
		const at = now();
		const row = yield* readSession(hash, purpose);

		if (row === null) return null;

		const open = yield* openSession.decide({ now: at }, row);

		const mine =
			offerId === undefined
				? open
				: yield* sessionOfOffer.decide({ offerId }, open);

		const offer = purpose === "agreement" ? yield* readSigningOffer(mine) : [];

		return yield* signingIsLive.decide({ session: mine }, offer);
	}).pipe(
		Effect.catchTag("SessionNotOpen", () =>
			Effect.succeed<StoredAgreementSession | null>(null),
		),
	);

/** The visitor's open studio session (its email, even when empty), or null when they have none. */
export const studioIdentity = (request: Request, now: () => Date) =>
	Effect.gen(function* () {
		const token = studioSessionFromRequest(request);

		if (!token) return null;

		const hash = yield* hashing(() => hashValue(token));
		const row = yield* readStudioSession(hash);

		if (row === null) return null;

		return yield* openStudioSession.decide({ now: now() }, row);
	}).pipe(
		Effect.catchTag("StudioSessionNotOpen", () =>
			Effect.succeed<{ readonly email: string } | null>(null),
		),
	);
