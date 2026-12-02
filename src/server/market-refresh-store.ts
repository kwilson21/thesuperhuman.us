// Where the market refresh keeps its state (docs/plans/2026-11-market-refresh.md): the owner's ask, the last run and
// the proposals, in MUSIC_DB (`owner_market_refresh_state`, `owner_market_proposals`) alongside `owner_pricing`.
// Compare-and-delete on the ask and atomic batch acceptance of a proposal match `verification/market-refresh.qnt`.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
	type PricingReference,
	readMarketReference,
} from "../lib/pricing-reference";
import { isUniqueViolation, raisedByJsonGuard } from "./guarded-save";
import {
	type LastRun,
	type MarketProposal,
	ProposalGone,
} from "./rules/market-refresh";
import { PricingChanged } from "./rules/pricing";
import { MusicDb } from "./services";

/** Legacy KV key names preserved as constants for reference. */
export const ASK_KEY = "pricing:refresh-asked";
export const LAST_KEY = "pricing:refresh-last";
export const PROPOSAL_PREFIX = "pricing:proposal:";

/** A proposal's id: the time it was made, in milliseconds, padded so ids sort in time order. */
export const proposalId = (now: string) =>
	String(Date.parse(now)).padStart(15, "0");

/** D1 failed. The error carries no text. */
export class MarketRefreshStoreFailed extends Data.TaggedError(
	"MarketRefreshStoreFailed",
) {}

const LastRunSchema = Schema.Struct({
	at: Schema.String,
	result: Schema.Literals(["started", "proposal", "nothing-new", "failed"]),
	status: Schema.optional(Schema.Number),
	reason: Schema.optional(Schema.Literals(["search", "reader"])),
});

const FiguresSchema = Schema.NullOr(
	Schema.Struct({ lowUsd: Schema.Number, highUsd: Schema.Number }),
);

const ProposalSchema = Schema.Struct({
	id: Schema.String,
	createdAt: Schema.String,
	basedOn: Schema.NullOr(Schema.String),
	market: Schema.Unknown,
	changes: Schema.Array(
		Schema.Struct({
			cell: Schema.String,
			before: FiguresSchema,
			after: FiguresSchema,
			sourceIds: Schema.Array(Schema.Number),
		}),
	),
});

const decodeLast = Schema.decodeUnknownOption(
	Schema.fromJsonString(LastRunSchema),
);

const decodeProposal = Schema.decodeUnknownOption(
	Schema.fromJsonString(ProposalSchema),
);

/** A stored proposal, read defensively: anything unreadable reads as none. */
export function readProposalText(text: string | null): MarketProposal | null {
	const decoded = decodeProposal(text);

	if (Option.isNone(decoded)) return null;

	const market = readMarketReference(decoded.value.market);

	return market.ok ? { ...decoded.value, market: market.value } : null;
}

/** The last run, read defensively. */
export function readLastText(text: string | null): LastRun | null {
	return Option.getOrNull(decodeLast(text));
}

/** The ask, read defensively: a date, or none. */
export const readAskText = (text: string | null) =>
	text !== null && Predicate.isString(text) && !Number.isNaN(Date.parse(text))
		? text
		: null;

/** What the owner's page shows (not an Effect program): the waiting proposal, the last run and the ask. */
export async function loadRefreshView(db: D1Database) {
	const [state, newest] = await Promise.all([
		db
			.prepare(
				"SELECT asked_at,last_run_json FROM owner_market_refresh_state WHERE id=1",
			)
			.first<{ asked_at: string | null; last_run_json: string | null }>(),
		db
			.prepare(
				"SELECT proposal_json FROM owner_market_proposals ORDER BY id DESC LIMIT 1",
			)
			.first<{ proposal_json: string }>(),
	]);

	return {
		proposal: newest ? readProposalText(newest.proposal_json) : null,
		last: readLastText(state?.last_run_json ?? null),
		askedAt: readAskText(state?.asked_at ?? null),
	};
}

const tried = <A>(work: (db: D1Database) => Promise<A>) =>
	Effect.gen(function* () {
		const db = yield* MusicDb;

		return yield* Effect.tryPromise({
			try: () => work(db),
			catch: () => new MarketRefreshStoreFailed(),
		});
	});

/** The ask, or null. */
export const readAsk = tried(async (db) => {
	const row = await db
		.prepare("SELECT asked_at FROM owner_market_refresh_state WHERE id=1")
		.first<{ asked_at: string | null }>();

	return readAskText(row?.asked_at ?? null);
});

/** Stores the time of the owner's ask. */
export const writeAsk = (at: string) =>
	tried(async (db) => {
		await db
			.prepare(
				"INSERT INTO owner_market_refresh_state(id,asked_at) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET asked_at=excluded.asked_at",
			)
			.bind(at)
			.run();
	});

/** Removes the ask unconditionally. */
export const clearAsk = tried(async (db) => {
	await db
		.prepare("UPDATE owner_market_refresh_state SET asked_at=NULL WHERE id=1")
		.run();
});

/**
 * Atomically clears the owner's ask only if it was made at or before `startedAt`
 * (compare-and-delete matching `verification/market-refresh.qnt`, `askNeverLost`).
 */
export const clearAskIfServed = (startedAt: string) =>
	tried(async (db) => {
		await db
			.prepare(
				"UPDATE owner_market_refresh_state SET asked_at=NULL WHERE id=1 AND asked_at IS NOT NULL AND asked_at<=?",
			)
			.bind(startedAt)
			.run();
	});

/** The last run, or null. */
export const readLast = tried(async (db) => {
	const row = await db
		.prepare("SELECT last_run_json FROM owner_market_refresh_state WHERE id=1")
		.first<{ last_run_json: string | null }>();

	return readLastText(row?.last_run_json ?? null);
});

/** Stores the last run. */
export const writeLast = (last: LastRun) =>
	tried(async (db) => {
		await db
			.prepare(
				"INSERT INTO owner_market_refresh_state(id,last_run_json) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET last_run_json=excluded.last_run_json",
			)
			.bind(JSON.stringify(last))
			.run();
	});

/** The newest stored proposal, or null. */
export const readNewestProposal = tried(async (db) => {
	const row = await db
		.prepare(
			"SELECT proposal_json FROM owner_market_proposals ORDER BY id DESC LIMIT 1",
		)
		.first<{ proposal_json: string }>();

	return row ? readProposalText(row.proposal_json) : null;
});

/** The proposal with this id, or null. */
export const readProposal = (id: string) =>
	tried(async (db) => {
		const row = await db
			.prepare("SELECT proposal_json FROM owner_market_proposals WHERE id=?")
			.bind(id)
			.first<{ proposal_json: string }>();

		return row ? readProposalText(row.proposal_json) : null;
	});

/** Stores a new proposal under its own id. */
export const writeProposal = (proposal: MarketProposal) =>
	tried(async (db) => {
		await db
			.prepare(
				"INSERT OR REPLACE INTO owner_market_proposals(id,proposal_json,created_at) VALUES (?,?,?)",
			)
			.bind(proposal.id, JSON.stringify(proposal), proposal.createdAt)
			.run();
	});

/** Removes the proposal with this id, and only it. */
export const deleteProposal = (id: string) =>
	tried(async (db) => {
		await db
			.prepare("DELETE FROM owner_market_proposals WHERE id=?")
			.bind(id)
			.run();
	});

/** Removes every proposal older than this id (a new proposal replaces them). */
export const deleteProposalsBefore = (id: string) =>
	tried(async (db) => {
		await db
			.prepare("DELETE FROM owner_market_proposals WHERE id<?")
			.bind(id)
			.run();
	});

/**
 * Atomically verifies that `id` is still the newest stored proposal and that `owner_pricing` is still at
 * `expectedVersion`, writes the updated pricing record, and removes that proposal in one D1 batch.
 */
export const applyProposalCas = (args: {
	readonly proposalId: string;
	readonly expectedVersion: number;
	readonly next: PricingReference;
}): Effect.Effect<
	void,
	ProposalGone | PricingChanged | MarketRefreshStoreFailed,
	MusicDb
> =>
	Effect.gen(function* () {
		const db = yield* MusicDb;
		const payload = JSON.stringify(args.next);
		const updatedAt = args.next.updatedAt ?? new Date().toISOString();

		const proposalGuard = db
			.prepare(
				"SELECT CASE WHEN EXISTS(SELECT 1 FROM owner_market_proposals WHERE id=? AND NOT EXISTS(SELECT 1 FROM owner_market_proposals newer WHERE newer.id>?)) THEN 1 ELSE json_extract('Proposal changed','$') END",
			)
			.bind(args.proposalId, args.proposalId);

		const pricingGuard =
			args.expectedVersion === 0
				? db.prepare(
						"SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM owner_pricing WHERE id=1) THEN 1 ELSE json_extract('Pricing changed','$') END",
					)
				: db
						.prepare(
							"SELECT CASE WHEN EXISTS(SELECT 1 FROM owner_pricing WHERE id=1 AND version=?) THEN 1 ELSE json_extract('Pricing changed','$') END",
						)
						.bind(args.expectedVersion);

		const writeStatement =
			args.expectedVersion === 0
				? db
						.prepare(
							"INSERT INTO owner_pricing(id,version,record_json,updated_at) VALUES (1,?,?,?)",
						)
						.bind(args.next.version, payload, updatedAt)
				: db
						.prepare(
							"UPDATE owner_pricing SET version=?,record_json=?,updated_at=? WHERE id=1 AND version=?",
						)
						.bind(args.next.version, payload, updatedAt, args.expectedVersion);

		const removeStatement = db
			.prepare("DELETE FROM owner_market_proposals WHERE id=?")
			.bind(args.proposalId);

		yield* Effect.tryPromise({
			try: () =>
				db.batch([
					proposalGuard,
					pricingGuard,
					writeStatement,
					removeStatement,
				]),
			catch: (cause) => cause,
		}).pipe(
			Effect.catch((cause) => {
				if (
					!(
						cause instanceof Error &&
						(raisedByJsonGuard(cause) || isUniqueViolation(cause))
					)
				) {
					return Effect.fail(new MarketRefreshStoreFailed());
				}

				return Effect.tryPromise({
					try: async () => {
						const stillNewest = await db
							.prepare(
								"SELECT 1 FROM owner_market_proposals WHERE id=? AND NOT EXISTS(SELECT 1 FROM owner_market_proposals newer WHERE newer.id>?)",
							)
							.bind(args.proposalId, args.proposalId)
							.first();

						return stillNewest ? "pricing" : "proposal";
					},
					catch: () => new MarketRefreshStoreFailed(),
				}).pipe(
					Effect.flatMap((which) =>
						Effect.fail(
							which === "proposal" ? new ProposalGone() : new PricingChanged(),
						),
					),
				);
			}),
		);
	});
