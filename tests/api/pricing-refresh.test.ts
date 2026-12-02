// The market refresh's owner actions (src/pages/api/owner/pricing-refresh.ts, docs/plans/2026-11-market-refresh.md):
// asking for a search, using a proposal through the versioned save, and discarding one, over SQLite D1. Every figure
// is made up.
import { readFileSync } from "node:fs";
import type { APIContext } from "astro";
import { beforeEach, describe, expect, it } from "vitest";
import type { MarketReference } from "~/lib/pricing-reference";
import { POST } from "~/pages/api/owner/pricing-refresh";
import { proposeMarket } from "~/server/rules/market-refresh";
import { partial } from "../helpers/doubles";
import { type JsonObject, readJson } from "../helpers/json";
import type { TestRuntime } from "../helpers/runtime";
import {
	DatabaseSync,
	sqliteD1,
	type SqliteDatabase,
} from "../helpers/sqlite-d1";

const ID = "001763882580000";
const NEWER = "001763882590000";

const research: MarketReference = {
	researchedOn: "2026-08-01",
	ranges: [
		{
			kind: "website",
			size: "small",
			definition: "A made-up small site.",
			lowUsd: 1_000,
			highUsd: 2_000,
			sourceIds: [],
		},
	],
	dayRate: null,
	caveats: [],
	sources: [],
};

const proposal = proposeMarket(
	ID,
	"2026-11-23T07:23:00.000Z",
	research,
	new Map([
		[
			"website small",
			{
				lowUsd: 1_200,
				highUsd: 2_400,
				cited: [
					{
						title: "A made-up page",
						url: "https://example.com/a",
						content: "$1,200 to $2,400",
						published: "",
					},
				],
			},
		],
	]),
);

let sql: SqliteDatabase;
let failing: boolean;

const db = (): D1Database => {
	const real = sqliteD1(sql);

	if (!failing) return real;

	return partial<D1Database>({
		prepare: () => {
			throw new Error("D1 is down");
		},
	});
};

const getPricing = () => {
	const row = sql
		.prepare("SELECT record_json FROM owner_pricing WHERE id=1")
		.get();

	return row ? JSON.parse(String(row.record_json)) : {};
};

const hasProposal = (id: string) =>
	Boolean(
		sql.prepare("SELECT 1 FROM owner_market_proposals WHERE id=?").get(id),
	);

const getAsk = () => {
	const row = sql
		.prepare("SELECT asked_at FROM owner_market_refresh_state WHERE id=1")
		.get();

	return row?.asked_at ? String(row.asked_at) : "";
};

function post(
	body: JsonObject,
	{
		owner = true,
		bound = true,
		tavilyKey = "tvly-test",
	}: { owner?: boolean; bound?: boolean; tavilyKey?: string } = {},
) {
	const envFields: Partial<TestRuntime["env"]> = {};

	if (bound) envFields.MUSIC_DB = db();

	if (tavilyKey) envFields.TAVILY_API_KEY = tavilyKey;

	return POST(
		partial<APIContext>({
			request: new Request(
				"https://thesuperhuman.us/api/owner/pricing-refresh",
				{
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: "https://thesuperhuman.us",
					},
					body: JSON.stringify(body),
				},
			),
			locals: {
				owner: owner ? { email: "owner@example.com" } : undefined,
				runtime: partial<TestRuntime>({
					env: partial<TestRuntime["env"]>(envFields),
				}),
			},
		}),
	);
}

beforeEach(() => {
	failing = false;
	sql = new DatabaseSync(":memory:");
	sql.exec(readFileSync("db/music.sql", "utf8"));
	sql
		.prepare(
			"INSERT INTO owner_pricing(id,version,record_json,updated_at) VALUES (1,?,?,?)",
		)
		.run(
			4,
			JSON.stringify({
				version: 4,
				dayValueCents: 90_000,
				contingencyPercent: 20,
				market: research,
				updatedAt: "2026-08-01T00:00:00.000Z",
			}),
			"2026-08-01T00:00:00.000Z",
		);
	sql
		.prepare(
			"INSERT INTO owner_market_proposals(id,proposal_json,created_at) VALUES (?,?,?)",
		)
		.run(ID, JSON.stringify(proposal), "2026-11-23T07:23:00.000Z");
});

describe("the market refresh's owner actions", () => {
	it("refuses anyone but the owner, and a request the page never sends", async () => {
		expect((await post({ action: "ask" }, { owner: false })).status).toBe(403);
		expect((await post({ action: "nothing" })).status).toBe(400);
		expect((await post({ action: "discard", proposalId: "../x" })).status).toBe(
			400,
		);
	});

	it("stores the time of an ask, and refuses ask with 503 when TAVILY_API_KEY is unset", async () => {
		expect((await post({ action: "ask" }, { tavilyKey: "" })).status).toBe(503);
		expect(getAsk()).toBe("");

		const response = await post({ action: "ask" });

		expect(response.status).toBe(200);
		expect(Number.isNaN(Date.parse(getAsk()))).toBe(false);
	});

	it("discards only the proposal the page showed (newerKept)", async () => {
		sql
			.prepare(
				"INSERT INTO owner_market_proposals(id,proposal_json,created_at) VALUES (?,?,?)",
			)
			.run(NEWER, "{}", "2026-11-23T07:24:00.000Z");

		expect((await post({ action: "discard", proposalId: ID })).status).toBe(
			200,
		);
		expect(hasProposal(ID)).toBe(false);
		expect(hasProposal(NEWER)).toBe(true);
	});

	it("uses the proposal as the research through the versioned save, keeps the day value, and removes the proposal", async () => {
		const response = await post({
			action: "use",
			proposalId: ID,
			expectedVersion: 4,
		});

		expect(response.status).toBe(200);
		expect(await readJson(response)).toEqual({ ok: true, version: 5 });

		const saved = getPricing();

		expect(saved).toMatchObject({
			version: 5,
			dayValueCents: 90_000,
			contingencyPercent: 20,
		});
		expect(saved.market.ranges[0]).toMatchObject({
			lowUsd: 1_200,
			highUsd: 2_400,
		});
		expect(hasProposal(ID)).toBe(false);
	});

	it("keeps research the owner saved after the search, and changes only the figures the search found (the review of PR #378)", async () => {
		sql
			.prepare(
				"UPDATE owner_pricing SET version=5,record_json=?,updated_at=? WHERE id=1",
			)
			.run(
				JSON.stringify({
					version: 5,
					dayValueCents: 90_000,
					contingencyPercent: 20,
					market: {
						...research,
						researchedOn: "2026-11-20",
						ranges: [
							research.ranges[0],
							{
								kind: "workflow",
								size: "small",
								definition: "A made-up automation.",
								lowUsd: 700,
								highUsd: 1_100,
								sourceIds: [],
							},
						],
						dayRate: { lowUsd: 700, highUsd: 1_100 },
					},
					updatedAt: "2026-11-20T00:00:00.000Z",
				}),
				"2026-11-20T00:00:00.000Z",
			);

		const response = await post({
			action: "use",
			proposalId: ID,
			expectedVersion: 5,
		});

		expect(response.status).toBe(200);

		const saved = getPricing();

		expect(saved.market.ranges).toEqual([
			expect.objectContaining({
				kind: "website",
				size: "small",
				lowUsd: 1_200,
				highUsd: 2_400,
			}),
			expect.objectContaining({
				kind: "workflow",
				size: "small",
				lowUsd: 700,
				highUsd: 1_100,
			}),
		]);
		expect(saved.market.dayRate).toEqual({ lowUsd: 700, highUsd: 1_100 });
	});

	it("refuses a use from a page whose version is old, and changes nothing", async () => {
		const response = await post({
			action: "use",
			proposalId: ID,
			expectedVersion: 3,
		});

		expect(response.status).toBe(409);
		expect(getPricing().version).toBe(4);
		expect(hasProposal(ID)).toBe(true);
	});

	it("refuses to use a proposal a newer search replaced (acceptedWasShown)", async () => {
		sql
			.prepare(
				"INSERT INTO owner_market_proposals(id,proposal_json,created_at) VALUES (?,?,?)",
			)
			.run(
				NEWER,
				JSON.stringify({ ...proposal, id: NEWER }),
				"2026-11-23T07:24:00.000Z",
			);

		const response = await post({
			action: "use",
			proposalId: ID,
			expectedVersion: 4,
		});

		expect(response.status).toBe(409);
		expect(getPricing().version).toBe(4);
	});

	it("answers 500 with its fixed sentence when the store fails, and 503 when it is not bound", async () => {
		failing = true;

		const failed = await post({ action: "ask" });

		expect(failed.status).toBe(500);
		expect(await readJson(failed)).toEqual({
			ok: false,
			error: "That did not go through. Try again.",
		});
		expect((await post({ action: "ask" }, { bound: false })).status).toBe(503);
	});
});
