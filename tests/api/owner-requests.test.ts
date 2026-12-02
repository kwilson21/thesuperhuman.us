import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type { APIContext } from "astro";
import { beforeEach, expect, it } from "vitest";
import { partial } from "../helpers/doubles";
import type { TestRuntime } from "../helpers/runtime";
import { sqliteD1 } from "../helpers/sqlite-d1";
import type { JsonObject } from "../helpers/json";
import { POST } from "~/pages/api/owner/requests/[id]";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

let sql: InstanceType<typeof DatabaseSync>, db: D1Database;

beforeEach(() => {
	sql = new DatabaseSync(":memory:");
	sql.exec(
		readFileSync(new URL("../../db/music.sql", import.meta.url), "utf8"),
	);
	sql.exec(
		`INSERT INTO owner_requests(id,kind,email,summary,status,created_at,updated_at) VALUES ('request-1','purchase','fan@example.com','Wants Old News','new','2026-09-19T12:00:00Z','2026-09-19T12:00:00Z')`,
	);

	db = sqliteD1(sql);
});

function context(owner: boolean, body: JsonObject): APIContext {
	return partial<APIContext>({
		params: { id: "request-1" },
		request: new Request(
			"https://thesuperhuman.us/api/owner/requests/request-1",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			},
		),
		locals: {
			owner: owner ? { email: "owner@example.com" } : undefined,
			runtime: partial<TestRuntime>({
				env: partial<TestRuntime["env"]>({ MUSIC_DB: db }),
			}),
		},
	});
}

it("updates a request only for an authenticated owner and records the actor", async () => {
	expect((await POST(context(false, { action: "review" }))).status).toBe(403);
	expect((await POST(context(true, { action: "review" }))).status).toBe(200);
	expect(
		sql
			.prepare(
				"SELECT action,actor FROM owner_request_audit ORDER BY id DESC LIMIT 1",
			)
			.get(),
	).toEqual({ action: "reviewed", actor: "owner@example.com" });
});

it("validates actions and bounded private notes", async () => {
	expect((await POST(context(true, { action: "delete" }))).status).toBe(400);
	expect(
		(
			await POST(
				context(true, {
					action: "note",
					note: "Listen again before replying.",
				}),
			)
		).status,
	).toBe(200);
	expect(sql.prepare("SELECT private_note FROM owner_requests").get()).toEqual({
		private_note: "Listen again before replying.",
	});
});

it("refuses reopening a started software request and resolving an active software request atomically", async () => {
	sql.exec(
		"UPDATE owner_requests SET kind='software',status='reviewed'; INSERT INTO software_offers(id,request_id,version,status,terms_json,created_at,updated_at) VALUES ('offer','request-1',1,'sent','{}','now','now'); INSERT INTO software_projects(request_id,offer_id,terms_json,payment_mode,signatures_recorded_at,first_payment_recorded_at,started_at,started_by,created_at,updated_at) VALUES ('request-1','offer','{}','invoice','now','now','now','owner','now','now')",
	);
	const response = await POST(context(true, { action: "reopen" }));
	expect(response.status).toBe(409);
	expect(await response.json()).toEqual({
		ok: false,
		message: "This project has started. Use the project controls.",
	});
	expect(sql.prepare("SELECT status FROM owner_requests").get()).toEqual({
		status: "reviewed",
	});
	expect(
		sql.prepare("SELECT COUNT(*) AS n FROM owner_request_audit").get(),
	).toEqual({ n: 0 });
	const resolveResponse = await POST(context(true, { action: "resolve" }));
	expect(resolveResponse.status).toBe(409);
	expect(await resolveResponse.json()).toEqual({
		ok: false,
		message: "Mark the project complete first.",
	});
	expect(
		sql.prepare("SELECT COUNT(*) AS n FROM owner_request_audit").get(),
	).toEqual({ n: 0 });
});

it("still reopens software requests before a project starts", async () => {
	sql.exec("UPDATE owner_requests SET kind='software',status='resolved'");
	expect((await POST(context(true, { action: "reopen" }))).status).toBe(200);
	expect(sql.prepare("SELECT status FROM owner_requests").get()).toEqual({
		status: "new",
	});
});

it("blocks resolving a software request with an open deposit invoice and withdraws unbound sent offers on resolve (H2)", async () => {
	sql.exec(`
		UPDATE owner_requests SET kind='software',status='reviewed' WHERE id='request-1';
		INSERT INTO software_offers(id,request_id,version,status,terms_json,created_at,updated_at)
			VALUES ('offer-1','request-1',1,'sent','{}','2026-09-19T12:00:00Z','2026-09-19T12:00:00Z');
		INSERT INTO software_invoices(id,request_id,offer_id,milestone_index,kind,amount_cents,days_until_due,stripe_invoice_id,status,created_by,created_at,updated_at)
			VALUES ('inv-1','request-1','offer-1',0,'deposit',50000,7,'in_open','open','owner','2026-09-19T12:00:00Z','2026-09-19T12:00:00Z');
	`);

	const blocked = await POST(context(true, { action: "resolve" }));
	expect(blocked.status).toBe(409);
	expect(
		sql.prepare("SELECT status FROM software_offers WHERE id='offer-1'").get(),
	).toEqual({ status: "sent" });

	sql.exec("UPDATE software_invoices SET status='void' WHERE id='inv-1'");

	const resolved = await POST(context(true, { action: "resolve" }));
	expect(resolved.status).toBe(200);
	expect(
		sql.prepare("SELECT status FROM software_offers WHERE id='offer-1'").get(),
	).toEqual({ status: "withdrawn" });
});

it("revokes audio project, studio sessions, and pending sign-in codes when withdrawing a service request (M3)", async () => {
	sql.exec(`
		INSERT INTO owner_requests(id,kind,email,summary,status,created_at,updated_at)
			VALUES ('svc-1','service','artist@example.com','Mix track','reviewed','2026-09-19T12:00:00Z','2026-09-19T12:00:00Z');
		INSERT INTO audio_client_sessions(token_hash,email,expires_at,created_at,last_seen_at)
			VALUES ('tokhash','artist@example.com','2026-10-19T12:00:00Z','2026-09-19T12:00:00Z','2026-09-19T12:00:00Z');
		INSERT INTO audio_client_signin_codes(nonce_hash,email,code_hash,expires_at,created_at)
			VALUES ('nh','artist@example.com','ch','2026-09-19T12:10:00Z','2026-09-19T12:00:00Z');
	`);

	const response = await POST(
		partial<APIContext>({
			params: { id: "svc-1" },
			request: new Request(
				"https://thesuperhuman.us/api/owner/requests/svc-1",
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ action: "withdraw" }),
				},
			),
			locals: {
				owner: { email: "owner@example.com" },
				runtime: partial<TestRuntime>({
					env: partial<TestRuntime["env"]>({ MUSIC_DB: db }),
				}),
			},
		}),
	);

	expect(response.status).toBe(200);

	const project = sql
		.prepare("SELECT revoked_at FROM audio_projects WHERE request_id='svc-1'")
		.get();

	expect(project?.revoked_at).toBeTruthy();

	const session = sql
		.prepare(
			"SELECT revoked_at FROM audio_client_sessions WHERE token_hash='tokhash'",
		)
		.get();

	expect(session?.revoked_at).toBeTruthy();

	expect(
		sql
			.prepare(
				"SELECT COUNT(*) AS n FROM audio_client_signin_codes WHERE email='artist@example.com'",
			)
			.get(),
	).toEqual({ n: 0 });
});
