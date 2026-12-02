// Where the owner's pricing reference is kept (docs/plans/2026-11-offer-board.md, section 4): one JSON record in
// MUSIC_DB (`owner_pricing`, id=1) with atomic compare-and-set on `version` matching `verification/pricing-save.qnt`.
// An optional legacy KV fallback supports zero-downtime migration from RESUME_STORE on first read.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import {
	type PricingReference,
	readPricingReference,
} from "../lib/pricing-reference";
import { isUniqueViolation } from "./guarded-save";
import { PricingChanged } from "./rules/pricing";
import { MusicDb } from "./services";

/** Legacy KV key used before migration 0029 moved pricing to D1. */
export const PRICING_KEY = "owner:pricing";

/** D1 failed. The error carries no text. */
export class PricingStoreFailed extends Data.TaggedError(
	"PricingStoreFailed",
) {}

/** The stored reference, for an owner page that renders it (not an Effect program). Unreadable reads as never saved. */
export async function loadPricing(
	db: D1Database,
	legacyKv?: KVNamespace,
): Promise<PricingReference> {
	const row = await db
		.prepare("SELECT record_json FROM owner_pricing WHERE id=1")
		.first<{ record_json: string }>();

	const text =
		row?.record_json ?? (legacyKv ? await legacyKv.get(PRICING_KEY) : null);

	if (text === null) return readPricingReference(null);

	try {
		return readPricingReference(JSON.parse(text));
	} catch {
		return readPricingReference(null);
	}
}

/** The stored reference, read defensively: a missing or unreadable record reads as never saved. */
export const readPricing = Effect.gen(function* () {
	const db = yield* MusicDb;

	return yield* Effect.tryPromise({
		try: () => loadPricing(db),
		catch: () => new PricingStoreFailed(),
	});
});

/**
 * Stores the reference the rule answered with atomic compare-and-set on `expectedVersion`.
 * Matches the verified `pricing` model in `verification/pricing-save.qnt`.
 */
export const savePricingCas = (
	expectedVersion: number,
	reference: PricingReference,
): Effect.Effect<void, PricingChanged | PricingStoreFailed, MusicDb> =>
	Effect.gen(function* () {
		const db = yield* MusicDb;
		const payload = JSON.stringify(reference);
		const updatedAt = reference.updatedAt ?? new Date().toISOString();

		if (expectedVersion === 0) {
			yield* Effect.tryPromise({
				try: () =>
					db
						.prepare(
							"INSERT INTO owner_pricing(id,version,record_json,updated_at) VALUES (1,?,?,?)",
						)
						.bind(reference.version, payload, updatedAt)
						.run(),
				catch: (cause) =>
					isUniqueViolation(cause)
						? new PricingChanged()
						: new PricingStoreFailed(),
			});

			return;
		}

		const updated = yield* Effect.tryPromise({
			try: () =>
				db
					.prepare(
						"UPDATE owner_pricing SET version=?,record_json=?,updated_at=? WHERE id=1 AND version=? RETURNING version",
					)
					.bind(reference.version, payload, updatedAt, expectedVersion)
					.first<{ version: number }>(),
			catch: () => new PricingStoreFailed(),
		});

		if (!updated) return yield* Effect.fail(new PricingChanged());
	});
