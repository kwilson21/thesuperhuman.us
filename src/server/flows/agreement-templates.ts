// The owner's agreement settings (POST /api/owner/agreements: preview, publish, template-version, config, setting and
// access-cleanup; docs/plans/2026-11-signing-conversion.md, section 3), each in the order the route has always kept. The
// rules are in src/server/rules/agreement-templates.ts (and `accessCleanup` in agreement-retention.ts).
// - preview: the text checked before any read (`checkTemplate`), the kind's newest version, then `previewTemplate`.
// - publish: the text and the confirmation before any read (`publishFront`), the new version's id, the canonical text's
//   hash and the time, drawn where today's `publishTemplate` drew them; then, read and decided again on the label's
//   unique index (three tries, `alwaysDecideAndSave`), the kind's newest version, `publishNewText`, the label's use,
//   `publishTemplate`, and the batch (A22, the insert, the event).
// - template-version: the version asked for (`findTemplateVersion`), the one before it, then `compareTemplateVersion`.
// - config: the newest contractor config, `saveContractor`, and the batch (A23, the insert).
// - setting: the one update. access-cleanup: every session and link, `accessCleanup`, and its batch.
import * as Effect from "effect/Effect";
import type { Contractor } from "../../lib/agreement-fields";
import { hashOfferToken } from "../../lib/software-offers";
import { hashing } from "../agreement-services";
import {
	cleanupBatch,
	publishBatch,
	readAccessRows,
	readCurrentTemplate,
	readLabelUse,
	readNewestContractorConfig,
	readTemplateVersion,
	saveContractorBatch,
	saveSetting,
} from "../agreement-store";
import { alwaysDecideAndSave } from "../guarded-save";
import { accessCleanup } from "../rules/agreement-retention";
import {
	checkTemplate,
	compareTemplateVersion,
	findTemplateVersion,
	type PreviewRequest,
	type PublishRequest,
	previewTemplate,
	publishFront,
	publishNewText,
	publishTemplate,
	saveContractor,
	type TemplateRow,
	type TemplateVersionRequest,
} from "../rules/agreement-templates";

/** The clock and the ids the owner's settings draw, where the route draws them. */
type Draws = {
	readonly now: () => Date;
	readonly newId: () => string;
};

/** A template's text filled with sample values, and its comparison with the kind's newest version. */
export const previewTemplateText = (request: PreviewRequest) =>
	Effect.gen(function* () {
		yield* checkTemplate.decide(request, null);

		const current = yield* readCurrentTemplate(request.kind);

		// The newest version as stored, which the comparison reads as today's `currentTemplate` gave it.
		return yield* previewTemplate.decide(request, current);
	});

/** A new immutable template version, published; answers the route's fields after `ok: true`. */
export const publishTemplateVersion = (
	request: PublishRequest & { readonly actor: string } & Draws,
) =>
	Effect.gen(function* () {
		const canonical = yield* publishFront.decide(request, null);
		const id = request.newId();
		const sha256 = yield* hashing(() => hashOfferToken(canonical));
		const at = request.now().toISOString();
		const inputs = { ...request, id, sha256, at };

		const { decided } = yield* alwaysDecideAndSave({
			facts: Effect.gen(function* () {
				const current: TemplateRow | null = yield* readCurrentTemplate(
					request.kind,
				);

				yield* publishNewText.decide(inputs, current);

				const labelUsed = yield* readLabelUse(
					request.kind,
					request.versionLabel,
				);

				return { current, labelUsed };
			}),
			decide: (facts) => publishTemplate.decide(inputs, facts),
			save: publishBatch,
		});

		return decided.answer;
	});

/** A stored template version, with its label and its comparison with the version before it. */
export const readTemplateVersionOf = (request: TemplateVersionRequest) =>
	Effect.gen(function* () {
		const found = yield* readTemplateVersion(
			request.kind,
			request.version,
		).pipe(Effect.flatMap((row) => findTemplateVersion.decide(request, row)));

		const previous = yield* readTemplateVersion(
			found.previous.kind,
			found.previous.version,
		);

		return yield* compareTemplateVersion.decide(found.row, previous);
	});

/** The contractor's details, saved as a new config version. */
export const saveContractorConfig = (request: {
	readonly values: Contractor;
	readonly expectedVersion: number;
	readonly at: string;
	readonly actor: string;
}) =>
	Effect.gen(function* () {
		const save = yield* readNewestContractorConfig().pipe(
			Effect.flatMap((newest) => saveContractor.decide(request, newest)),
		);

		yield* saveContractorBatch(save);
	});

/** Website signing switched on or off. */
export const saveSigningSetting = saveSetting;

/** The signing sessions and links 30 days past their end, deleted. */
export const cleanupAccess = (request: { readonly now: () => Date }) =>
	Effect.gen(function* () {
		const cleanup = yield* readAccessRows().pipe(
			Effect.flatMap((rows) =>
				accessCleanup.decide({ now: request.now() }, rows),
			),
		);

		yield* cleanupBatch(cleanup);
	});
