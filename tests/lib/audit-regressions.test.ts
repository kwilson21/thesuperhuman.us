import { readFileSync } from "node:fs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalJson } from "~/lib/agreement-artifacts";
import { changeOwnerRequest } from "~/lib/owner-requests";
import {
	PRICING_KEY,
	readPricing,
	savePricingCas,
} from "~/server/pricing-store";
import { decideDownload } from "~/server/rules/agreement-download";
import {
	liveOwnerNotice,
	liveSoftwareNotice,
	MusicDb,
	OwnerNotice,
	ResumeStore,
	SoftwareNotice,
} from "~/server/services";
import { fakeKv, partial } from "../helpers/doubles";
import type { TestRuntime } from "../helpers/runtime";
import { DatabaseSync, sqliteD1 } from "../helpers/sqlite-d1";

afterEach(() => vi.unstubAllGlobals());

describe("audit regression checks", () => {
	it("fails Effect when Resend rejects owner or software lead notices (H3)", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("Resend error", { status: 500 })),
		);

		const env = partial<TestRuntime["env"]>({
			RESEND_API_KEY: "re_test",
			CONTACT_FROM_EMAIL: "noreply@notifs.thesuperhuman.us",
			CONTACT_TO_EMAIL: "owner@example.com",
		});

		const ownerResult = await Effect.runPromise(
			Effect.gen(function* () {
				const notice = yield* OwnerNotice;

				return yield* notice.send({
					requestId: "req-1",
					input: {
						service: "vocal-mix",
						title: "Single",
						direction: "judgment",
						preferences: {},
						preserve: "",
						referenceUrl: "",
						referenceNote: "",
						name: "Artist",
						email: "artist@example.com",
						permission: true,
						turnstileToken: "tok",
						fileLink: "https://example.com/audio",
					},
				});
			}).pipe(Effect.provideContext(liveOwnerNotice(env)), Effect.flip),
		);

		expect(ownerResult._tag).toBe("OwnerNoticeFailed");

		const softwareResult = await Effect.runPromise(
			Effect.gen(function* () {
				const notice = yield* SoftwareNotice;

				return yield* notice.send({
					requestId: "req-2",
					path: "workflow",
					name: "Client",
					email: "client@example.com",
					brief: { problem: "New tool" },
				});
			}).pipe(Effect.provideContext(liveSoftwareNotice(env)), Effect.flip),
		);

		expect(softwareResult._tag).toBe("SoftwareNoticeFailed");
	});

	it("allows Studio session to download a reused MSA linked to an active second project (M4)", () => {
		const id = Effect.runSync(
			decideDownload.decide(
				{ id: "msa-1" },
				{
					agreement: {
						id: "msa-1",
						offer_id: "offer-1",
						request_id: "req-1",
						status: "executed",
						archive_closed_at: null,
						recipient_email: "client@example.com",
					},
					archive: null,
					signing: null,
					signingReusedMsaId: null,
					studio: { email: "client@example.com" },
					studioProjects: [
						{
							request_id: "req-1",
							agreement_id: "sow-1",
							linked_msa_id: "msa-1",
							revoked_at: "2026-08-01",
							content_deleted_at: "2026-09-01",
							request_status: "resolved",
							request_email: "client@example.com",
						},
						{
							request_id: "req-2",
							agreement_id: "sow-2",
							linked_msa_id: "msa-1",
							revoked_at: null,
							content_deleted_at: null,
							request_status: "reviewed",
							request_email: "client@example.com",
						},
					],
				},
			),
		);

		expect(id).toEqual({ id: "msa-1" });
	});

	it("canonicalJson omits undefined object properties and maps undefined array items to null (L3)", () => {
		const encoded = canonicalJson({
			b: 2,
			skip: undefined,
			a: [1, undefined, { keep: "ok", drop: undefined }],
		});

		expect(encoded).toBe('{"a":[1,null,{"keep":"ok"}],"b":2}');
		expect(JSON.parse(encoded)).toEqual({
			a: [1, null, { keep: "ok" }],
			b: 2,
		});
	});

	it("backfills legacy KV pricing into D1 on readPricing so CAS saves do not 409-lockout", async () => {
		const sql = new DatabaseSync(":memory:");
		sql.exec(
			readFileSync(new URL("../../db/music.sql", import.meta.url), "utf8"),
		);

		const db = sqliteD1(sql);

		const legacyRecord = {
			version: 3,
			dayValueCents: 95000,
			contingencyPercent: 20,
			market: null,
			updatedAt: "2026-11-10T12:00:00.000Z",
		};

		const kv = fakeKv({
			get: async (key) =>
				key === PRICING_KEY ? JSON.stringify(legacyRecord) : null,
		});

		const services = Context.merge(
			Context.make(MusicDb, db),
			Context.make(ResumeStore, kv),
		);

		const loaded = await Effect.runPromise(
			readPricing.pipe(Effect.provideContext(services)),
		);

		expect(loaded.version).toBe(3);
		expect(loaded.dayValueCents).toBe(95000);

		const next = {
			...loaded,
			version: 4,
			dayValueCents: 100000,
			updatedAt: "2026-12-01T12:00:00.000Z",
		};

		await Effect.runPromise(
			savePricingCas(3, next).pipe(Effect.provideContext(services)),
		);

		const persisted = sql
			.prepare("SELECT version, record_json FROM owner_pricing WHERE id=1")
			.get();

		expect(persisted).toEqual({
			version: 4,
			record_json: JSON.stringify(next),
		});
	});

	it("does not revoke audio_projects on stale CAS when withdrawing a service request", async () => {
		const sql = new DatabaseSync(":memory:");
		sql.exec(
			readFileSync(new URL("../../db/music.sql", import.meta.url), "utf8"),
		);
		sql.exec(`INSERT INTO owner_requests(id,kind,service_id,name,email,summary,status,created_at,updated_at)
      VALUES ('audio-req-1','service','vocal-mix','Artist','artist@example.com','Single','reviewed','2026-11-01T12:00:00.000Z','2026-11-02T12:00:00.000Z');
      INSERT OR IGNORE INTO audio_projects(request_id,stage,created_at,updated_at)
      VALUES ('audio-req-1','in_progress','2026-11-01T12:00:00.000Z','2026-11-02T12:00:00.000Z');`);

		const db = sqliteD1(sql);

		await expect(
			changeOwnerRequest(db, {
				id: "audio-req-1",
				action: "withdraw",
				actor: "owner@example.com",
				expectedUpdatedAt: "2026-11-01T12:00:00.000Z",
			}),
		).rejects.toThrow();

		expect(
			sql
				.prepare(
					"SELECT revoked_at FROM audio_projects WHERE request_id='audio-req-1'",
				)
				.get(),
		).toEqual({ revoked_at: null });
		expect(
			sql
				.prepare(
					"SELECT COUNT(*) AS total FROM audio_project_audit WHERE request_id='audio-req-1' AND action='revoked'",
				)
				.get(),
		).toEqual({ total: 0 });
	});
});
