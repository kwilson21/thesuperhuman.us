import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalJson } from "~/lib/agreement-artifacts";
import { decideDownload } from "~/server/rules/agreement-download";
import {
	liveOwnerNotice,
	liveSoftwareNotice,
	OwnerNotice,
	SoftwareNotice,
} from "~/server/services";
import { partial } from "../helpers/doubles";
import type { TestRuntime } from "../helpers/runtime";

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
});
