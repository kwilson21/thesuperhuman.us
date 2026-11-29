import { describe, expect, it } from "vitest";
import { POST as DRAFT } from "~/pages/api/offer/[token]/draft";
import { POST as LINK } from "~/pages/api/offer/[token]/link";
import {
	GET as REVIEW_GET,
	POST as REVIEW,
} from "~/pages/api/offer/[token]/review";
import { POST as SIGN } from "~/pages/api/offer/[token]/sign";
import { isText } from "~/lib/type-guards";
import {
	asVisitor,
	type Case,
	type CaseRecord,
	type Handler,
	rows,
	runCase,
	type Step,
	type World,
} from "../golden/harness";
import * as access from "../golden/areas/agreement-access";
import * as signing from "../golden/areas/signing";

// How the signing form's four routes (the draft, the review's GET and POST, the sign) and the signing link read the
// visitor's signing session, as today's `agreementSession` (src/lib/agreement-access.ts) reads it, on the golden harness
// (the real schema on SQLite):
//   1. A session of another offer is no session, decided before the offer it names is read: a read of that offer that
//      would fail is never made, so the route answers its "no session" answer (the link: its receipt, with the address
//      masked), not a 500. The control beside it fails the same read for the offer's own session, which answers the
//      route's 500, so the hook is shown to reach the read.
//   2. The instant the session must be open at is read before the session is: a session that expires while it is being
//      read still counts at read time, and what comes after decides (the batch's A2 for the draft, the review's POST and
//      the sign: their 409; the review's GET, which has no batch, sends the document).

/** The offer a signing session names, read to see that it is still open for signing: today's live check, and the converted `readSigningOffer`. */
const OFFER_OF_SESSION =
	/^SELECT 1 FROM software_offers o JOIN software_offer_links l|^SELECT o\.status AS offer_status,l\.revoked_at AS link_revoked_at/;

/** The session read by its token's hash and purpose: `agreementSession`'s, and the converted routes' `readSession`. */
const SESSION_LOOKUP =
	/FROM software_agreement_sessions WHERE token_hash=\? AND purpose=\?/;

const DOWN = "D1_ERROR: the offer of the session could not be read";

/** The failing read of the session's offer, which must not be made for a session of another offer. */
const offerReadFails = {
	failures: [{ on: OFFER_OF_SESSION, message: DOWN }],
};

const offerNeverRead = {
	...offerReadFails,
	mustNotFire: [
		{
			trigger: `d1 failure on ${OFFER_OF_SESSION}`,
			reason:
				"a session of another offer is none before the offer it names is read",
		},
	],
};

/** The session's expiry: half an hour after the frozen clock's start (12:00). */
const EXPIRES = "2026-11-13T12:30:00.000Z";

/** Moves the clock an hour, past the session's expiry, just before the session is read. */
function expiresWhileRead(
	base: Pick<Case, "music" | "setup">,
): Pick<Case, "music" | "setup" | "interleave"> {
	let world: World | undefined;

	return {
		...base,
		setup: async (w: World) => {
			world = w;
			await base.setup?.(w);
		},
		interleave: [
			{
				on: SESSION_LOOKUP,
				label: "the session expires while it is read",
				run: () => world?.advance(60 * 60 * 1000),
			},
		],
	};
}

const run = async (handler: Handler, c: Omit<Case, "name">) =>
	runCase(handler, { name: "signing session read", ...c });

/** What a step answered. */
function answered(record: CaseRecord) {
	const answer = record.steps[0].answer;

	return {
		status: answer.outcome === "response" ? answer.status : "rejected",
		body:
			answer.outcome === "response" && isText(answer.body) ? answer.body : "",
	};
}

/** A JSON refusal, as the routes write it. */
type Refused = { readonly ok: false; readonly error?: string };

const json = (body: Refused) => JSON.stringify(body);

const NO_SESSION =
	"Open a fresh email link to keep going. Your saved details will be here.";

// ---- the draft, and the review's POST and GET, on the agreement-access world ----

const draftStep = (): Step => ({
	as: asVisitor({ ip: access.IP }),
	path: `/api/offer/${access.TOKEN}/draft`,
	params: { token: access.TOKEN },
	json: { csrf_nonce: access.CSRF, values: access.values() },
	headers: { ...access.SAME_ORIGIN, ...access.cookie() },
	dump: { music: access.DRAFT_TABLES },
});

const reviewStep = (): Step => ({
	as: asVisitor({ ip: access.IP }),
	path: `/api/offer/${access.TOKEN}/review`,
	params: { token: access.TOKEN },
	json: { csrf_nonce: access.CSRF, values: access.values() },
	headers: { ...access.SAME_ORIGIN, ...access.cookie() },
	dump: { music: access.REVIEW_TABLES },
});

const reviewGetStep = (): Step => ({
	method: "GET",
	as: asVisitor({ ip: access.IP }),
	path: `/api/offer/${access.TOKEN}/review?document=ag-sow`,
	params: { token: access.TOKEN },
	headers: access.cookie(),
});

/** The seeded session, of the other offer `o-r2` of the same address. */
const anotherOffers: access.Opts = {
	session: { offer_id: "o-r2" },
	extra: access.secondOffer(),
};

type AccessRoute = {
	readonly name: string;
	readonly handler: Handler;
	readonly step: () => Step;
	readonly opts?: access.Opts;
	/** What the route answers a session it holds as none. */
	readonly none: string;
	/** What the route answers a failed read. */
	readonly failed: string;
	/** What the route answers once the session expired after it was read. */
	readonly expired: { readonly status: number; readonly body: string };
};

const accessRoutes: readonly AccessRoute[] = [
	{
		name: "POST /api/offer/[token]/draft",
		handler: DRAFT,
		step: draftStep,
		none: json({ ok: false, error: NO_SESSION }),
		failed: json({
			ok: false,
			error: "Your details could not be saved. Try again in a moment.",
		}),
		expired: {
			status: 409,
			body: json({
				ok: false,
				error:
					"Your details could not be saved. Check the fields and try again.",
			}),
		},
	},
	{
		name: "POST /api/offer/[token]/review",
		handler: REVIEW,
		step: reviewStep,
		none: json({ ok: false, error: NO_SESSION }),
		failed: json({ ok: false, error: "The agreement could not be reviewed." }),
		expired: {
			status: 409,
			body: json({ ok: false, error: "The agreement could not be reviewed." }),
		},
	},
	{
		name: "GET /api/offer/[token]/review",
		handler: REVIEW_GET,
		step: reviewGetStep,
		opts: { agreements: "review" },
		none: json({ ok: false }),
		failed: json({ ok: false, error: "The agreement could not be reviewed." }),
		expired: { status: 200, body: "SOW text of record\n" },
	},
];

describe.each(accessRoutes)("$name", (route) => {
	it("answers a session of another offer as none, without reading that offer", async () => {
		const record = await run(route.handler, {
			...access.agreementWorld({ ...route.opts, ...anotherOffers }),
			...offerNeverRead,
			steps: [route.step()],
		});

		expect(answered(record)).toEqual({ status: 401, body: route.none });
	});

	it("answers 500 when the read of its own offer fails (the control: the hook reaches the read)", async () => {
		const record = await run(route.handler, {
			...access.agreementWorld(route.opts),
			...offerReadFails,
			steps: [route.step()],
		});

		expect(answered(record)).toEqual({ status: 500, body: route.failed });
	});

	it("accepts a session that expires while it is read, and answers what follows", async () => {
		const record = await run(route.handler, {
			...expiresWhileRead(
				access.agreementWorld({
					...route.opts,
					session: { expires_at: EXPIRES },
				}),
			),
			steps: [route.step()],
		});

		expect(answered(record)).toEqual(route.expired);
	});
});

// ---- the signing link, on the agreement-access world ----

const linkStep = (): Step => ({
	as: asVisitor({ ip: access.IP }),
	path: `/api/offer/${access.TOKEN}/link`,
	params: { token: access.TOKEN },
	json: { turnstileToken: "tok" },
	headers: { ...access.SAME_ORIGIN, ...access.cookie() },
	dump: { music: access.LINK_TABLES },
});

describe("POST /api/offer/[token]/link", () => {
	it("answers a session of another offer with the masked receipt, without reading that offer", async () => {
		const record = await run(LINK, {
			...access.agreementWorld(anotherOffers),
			fetches: access.mail,
			...offerNeverRead,
			steps: [linkStep()],
		});

		expect(answered(record)).toEqual({
			status: 200,
			body: JSON.stringify({
				ok: true,
				message:
					"I sent a link to g•••@example.test. Tap it on any device to open your agreement.",
			}),
		});
	});

	it("answers 500 when the read of its own offer fails (the control: the hook reaches the read)", async () => {
		const record = await run(LINK, {
			...access.agreementWorld(),
			fetches: access.mail,
			...offerReadFails,
			steps: [linkStep()],
		});

		expect(answered(record)).toEqual({
			status: 500,
			body: json({
				ok: false,
				error: "Agreement sign-in is temporarily unavailable.",
			}),
		});
	});
});

// ---- the sign, on the signing world ----

const signCase = (
	over: Omit<Case, "name" | "steps" | "music" | "setup">,
	sc: signing.Scene,
	mapWorld: (
		base: Pick<Case, "music" | "setup">,
	) => Pick<Case, "music" | "setup"> = (base) => base,
): Omit<Case, "name"> => ({
	...mapWorld(signing.scene(sc)),
	fetches: signing.resendOk,
	steps: [signing.signJson(signing.signBody())],
	...over,
});

describe("POST /api/offer/[token]/sign", () => {
	it("answers a session of another offer as none, without reading that offer", async () => {
		const record = await run(
			SIGN,
			signCase(offerNeverRead, {
				session: { offer_id: "o9" },
				extra: {
					owner_requests: [
						rows.softwareRequest("r9", { email: signing.CLIENT_EMAIL }),
					],
					software_offers: [
						rows.softwareOffer("o9", "r9", {
							recipient_email_snapshot: signing.CLIENT_EMAIL,
						}),
					],
				},
			}),
		);

		expect(answered(record)).toEqual({
			status: 401,
			body: json({ ok: false, error: NO_SESSION }),
		});
	});

	it("answers 500 when the read of its own offer fails (the control: the hook reaches the read)", async () => {
		const record = await run(SIGN, signCase(offerReadFails, {}));

		expect(answered(record)).toEqual({
			status: 500,
			body: json({
				ok: false,
				error: "Your signature could not be saved. Try again in a moment.",
			}),
		});
	});

	it("accepts a session that expires while it is read, and answers the batch's 409", async () => {
		const record = await run(
			SIGN,
			signCase({}, { session: { expires_at: EXPIRES } }, expiresWhileRead),
		);

		expect(answered(record)).toEqual({
			status: 409,
			body: json({
				ok: false,
				error: "The reviewed agreement changed. Reload and review it again.",
			}),
		});
	});
});
