// The daily market refresh (docs/plans/2026-11-market-refresh.md, sections 2 and 3). It reads the facts first, asks the
// rule whether a search is due, and marks the start; then, cell by cell, searches, reads the results with the model and
// keeps only the figures the rule's check lets stand; then saves the proposal those make (replacing older ones), the
// last run, and atomically clears the owner's ask only if it was made before the run started (verification/market-refresh.qnt).
// Key/plan failures (401, 432, 433) end the run immediately; isolated transient search failures skip that cell unless
// every cell fails, and a cell the model could not read keeps its existing figures.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
	clearAskIfServed,
	deleteProposalsBefore,
	type MarketRefreshStoreFailed,
	proposalId,
	readAsk,
	readLast,
	readNewestProposal,
	writeLast,
	writeProposal,
} from "../market-refresh-store";
import { MarketReader, MarketSearch } from "../market-refresh-services";
import { type PricingStoreFailed, readPricing } from "../pricing-store";
import {
	type Checked,
	cellName,
	checkReading,
	proposeMarket,
	queryOf,
	REFRESH_CELLS,
	type RefreshStart,
	type SearchResult,
	startRefresh,
	workOf,
} from "../rules/market-refresh";
import type { MusicDb } from "../services";

/** How a run ended: nothing due, a proposal saved, no new figure found, or the search failed. */
export type RefreshOutcome = "idle" | "proposal" | "nothing-new" | "failed";

const FATAL_SEARCH_STATUSES = new Set([401, 432, 433]);

type CellSearchOutcome =
	| { readonly ok: true; readonly results: readonly SearchResult[] }
	| { readonly ok: false; readonly status: number };

/** A run's outcome, typed as one: a bare literal returned from the generator would widen to a string. */
const ended = (outcome: RefreshOutcome) => outcome;

export const refreshMarket = (
	start: RefreshStart,
): Effect.Effect<
	RefreshOutcome,
	MarketRefreshStoreFailed | PricingStoreFailed,
	MusicDb | MarketSearch | MarketReader
> =>
	Effect.gen(function* () {
		const askedAt = yield* readAsk;
		const last = yield* readLast;
		const waiting = yield* readNewestProposal;
		const pricing = yield* readPricing;

		const begin = yield* startRefresh.decide(start, {
			askedAt,
			last,
			proposalWaiting: waiting !== null,
			researchedOn: pricing.market?.researchedOn ?? null,
		});

		if (Option.isNone(begin)) return ended("idle");
		yield* writeLast(begin.value);

		const search = yield* MarketSearch;
		const reader = yield* MarketReader;
		const found = new Map<string, Checked | null>();
		let searched = 0;
		let unread = 0;
		let lastSearchStatus: number | undefined;

		for (const cell of REFRESH_CELLS) {
			const work = workOf(cell);

			const searchOutcome = yield* search.search(queryOf(cell, work)).pipe(
				Effect.map(
					(results): CellSearchOutcome => ({
						ok: true,
						results,
					}),
				),
				Effect.catchTag("MarketSearchFailed", (failure) =>
					FATAL_SEARCH_STATUSES.has(failure.status)
						? Effect.fail(failure)
						: Effect.succeed<CellSearchOutcome>({
								ok: false,
								status: failure.status,
							}),
				),
			);

			if (!searchOutcome.ok) {
				lastSearchStatus = searchOutcome.status;
				found.set(cellName(cell), null);
				continue;
			}

			searched += 1;
			const results = searchOutcome.results;

			const reading = yield* reader.read(cell, work, results).pipe(
				Effect.catchTag("MarketReaderFailed", () => {
					unread += 1;

					return Effect.succeed(null);
				}),
			);

			found.set(
				cellName(cell),
				reading ? checkReading(cell, reading, results) : null,
			);
		}

		// Every cell failed search: report the search failure so the owner sees Tavily's status.
		if (searched === 0) {
			yield* writeLast({
				at: start.now,
				result: "failed",
				reason: "search",
				status: lastSearchStatus ?? 0,
			});
			yield* clearAskIfServed(start.now);

			return ended("failed");
		}

		// The model read nothing at all across every searched cell: distinguish reader failure from Tavily status.
		if (unread === searched) {
			yield* writeLast({ at: start.now, result: "failed", reason: "reader" });
			yield* clearAskIfServed(start.now);

			return ended("failed");
		}

		const proposal = proposeMarket(
			proposalId(start.now),
			start.now,
			pricing.market,
			found,
		);

		if (proposal) {
			yield* writeProposal(proposal);
			yield* deleteProposalsBefore(proposal.id);
		}

		yield* writeLast({
			at: start.now,
			result: proposal ? "proposal" : "nothing-new",
		});

		yield* clearAskIfServed(start.now);

		return ended(proposal ? "proposal" : "nothing-new");
	}).pipe(
		Effect.catchTag("MarketSearchFailed", (failure) =>
			writeLast({
				at: start.now,
				result: "failed",
				reason: "search",
				status: failure.status,
			}).pipe(
				Effect.andThen(clearAskIfServed(start.now)),
				Effect.as(ended("failed")),
			),
		),
	);
