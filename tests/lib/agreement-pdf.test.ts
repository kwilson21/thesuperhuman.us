import { existsSync, readFileSync } from "node:fs";
import interBase64 from "~/assets/agreement-fonts/Inter-400.base64?raw";
import libronBase64 from "~/assets/agreement-fonts/Libron-400.base64?raw";
import {
	parseAgreementDetails,
	parseContractor,
	agreementValues,
} from "~/lib/agreement-fields";
import {
	templateFields,
	renderAgreement,
	type AgreementTemplate,
} from "~/lib/agreement-templates";
import type { OfferTerms } from "~/lib/software-offers";
import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFArray, PDFDict, PDFName } from "pdf-lib";
import {
	PreflightReadFailed,
	renderAgreementPacket,
} from "~/lib/agreement-pdf";
import { canonicalJson, hashBytes } from "~/lib/agreement-artifacts";
import type { Agreement } from "~/lib/software-agreements";
import { preflightOf } from "../helpers/agreement-flows";
import { double, partial } from "../helpers/doubles";
import { fakeD1First, fakeFirst } from "../helpers/d1";
import { fakeR2Bytes } from "../helpers/r2";
import { rawStreamOf } from "../helpers/pdf";

const assets = double<Fetcher>({
	fetch: async () => {
		throw new Error("PDF rendering must not fetch font assets.");
	},
});

function document(
	kind: "msa" | "sow",
	text: string,
	offer = "current",
): Agreement {
	return partial<Agreement>({
		id: kind,
		kind,
		offer_id: offer,
		canonical_text: text,
		attachment_manifest_json: "[]",
	});
}

function extract(pdf: PDFDocument) {
	return pdf
		.getPages()
		.map((page) => {
			const resources = page.node.Resources()!;

			if (!resources.has(PDFName.of("Font"))) return "";
			const dictionary = resources.lookup(PDFName.of("Font"), PDFDict);
			const contents = page.node.Contents();

			const streams =
				contents instanceof PDFArray ? contents.asArray() : [contents!];

			return streams
				.map((ref) => {
					const stream = rawStreamOf(pdf.context.lookup(ref));
					const content = inflateSync(stream.contents).toString();
					let cmap = new Map<string, string>();
					const lines: string[] = [];

					for (const match of content.matchAll(
						/\/(\S+) [\d.]+ Tf|<([A-Fa-f0-9]+)> Tj/g,
					)) {
						if (match[1]) {
							const resource = dictionary.lookup(PDFName.of(match[1]), PDFDict);

							const unicode = rawStreamOf(
								resource.lookup(PDFName.of("ToUnicode")),
							);

							cmap = new Map(
								[
									...inflateSync(unicode.contents)
										.toString()
										.matchAll(/<([A-Fa-f0-9]{4})> <([A-Fa-f0-9]+)>/g),
								].map((m) => [
									m[1].toUpperCase(),
									String.fromCharCode(
										...(m[2].match(/.{4}/g) ?? []).map((hex) =>
											parseInt(hex, 16),
										),
									),
								]),
							);
						} else {
							lines.push(
								(match[2].match(/.{4}/g) ?? [])
									.map((hex) => cmap.get(hex.toUpperCase()) ?? "")
									.join(""),
							);
						}
					}

					return lines.join("\n");
				})
				.join("\n");
		})
		.join("\n");
}

it("renders selectable full legal text, Unicode, wrapped long words, certificates and attachments", async () => {
	const attachment = await PDFDocument.create();
	attachment.addPage([300, 400]);
	const bytes = await attachment.save();

	const text =
		"José Ångström\n" +
		"Longword".repeat(200) +
		"\n" +
		Array.from(
			{ length: 100 },
			(_, i) => `Clause ${i}: preserve the exact words.`,
		).join("\n");

	const sow = document("sow", "Synthetic SOW\nNo missing terms.");
	sow.attachment_manifest_json = JSON.stringify([
		{ key: "attachment", sha256: await hashBytes(bytes) },
	]);

	const env = partial<Env>({
		ASSETS: assets,
		AUDIO: fakeR2Bytes(bytes),
	});

	const result = await renderAgreementPacket(
		env,
		[document("msa", text), sow],
		[
			{ versions: { version_label: "v2026-09-30" } },
			{
				versions: { version_label: "v2026-09-30" },
				signatures: [
					{
						verified_email: "client@example.test",
						ip_address: "192.0.2.1",
						user_agent: "Synthetic browser",
						receipt_id: "receipt-2",
					},
				],
			},
		],
	);

	const pdf = await PDFDocument.load(result);
	const extracted = extract(pdf);
	expect(
		extracted
			.replace(
				/(?:Master Services Agreement|Statement of Work) · v2026-09-30/g,
				"",
			)
			.replace(/Page \d+ of \d+ \| website-pdf-v2/g, "")
			.replace(/\s/g, ""),
	).toContain(text.replace(/\s/g, ""));
	expect(extracted).toContain("client@example.test");
	expect(extracted).toContain("192.0.2.1");
	expect(extracted).toContain("Synthetic browser");
	expect(extracted).toContain("receipt-2");
	expect(pdf.getPages().at(-1)!.getSize()).toEqual({ width: 300, height: 400 });
	expect(pdf.getPageCount()).toBeGreaterThan(6);
});

it("imports the original executed MSA pages unchanged before the later SOW", async () => {
	const env = partial<Env>({ ASSETS: assets });

	const original = await renderAgreementPacket(
		env,
		[document("msa", "Original MSA")],
		[{ signatures: [{ receipt_id: "original-receipt" }] }],
	);

	env.MUSIC_DB = fakeD1First({
		pdf_key: "original",
		pdf_sha256: await hashBytes(original),
	});
	env.AUDIO = fakeR2Bytes(original);

	const result = await renderAgreementPacket(
		env,
		[
			document("msa", "Must not regenerate", "previous"),
			document("sow", "Later SOW"),
		],
		[{}, { signatures: [{ receipt_id: "later-receipt" }] }],
	);

	const pdf = await PDFDocument.load(result);
	const extracted = extract(pdf);
	expect(extracted).toContain("Original MSA");
	expect(extracted).toContain("original-receipt");
	expect(extracted).toContain("Later SOW");
	expect(extracted).not.toContain("Must not regenerate");
	expect(extracted.indexOf("original-receipt")).toBeLessThan(
		extracted.indexOf("Later SOW"),
	);
});

/** What the send's preflight is given: terms, details, contractor details and both templates. */
function preflightInputs() {
	const terms: OfferTerms = {
		outcome: "Synthetic",
		summary: "Test",
		milestones: [
			{
				name: "One",
				deliverables: ["View"],
				acceptance: ["Open"],
				feeCents: 101,
			},
		],
		paymentMode: "standard",
		clientInputs: "",
		exclusions: "",
		timing: "",
	};

	const details = parseAgreementDetails({
		planned_start: "2026-10-01",
		planned_end: "2026-10-20",
		environment: "Browser",
		operating_responsibilities: "Client",
		update_rhythm: "Weekly",
		milestones: [
			{ start: "2026-10-01", target: "2026-10-20", handoff: "Source" },
		],
	});

	const contractor = parseContractor({
		legal_name: "Example LLC",
		entity_jurisdiction: "Wyoming LLC",
		signer_name: "Owner",
		signer_title: "Representative",
		notice_email: "owner@example.test",
		business_address: "Example business street",
		registered_agent_confirmed: true,
	});

	const templates = (["msa", "sow"] as const).map((kind) =>
		partial<AgreementTemplate>({
			kind,
			version: 1,
			published_at: "2026-10-01T12:00:00.000Z",
			version_label: "v2026-10-01",
			source_revision: null,
			text:
				templateFields[kind]
					.filter((field) => !field.startsWith("milestone."))
					.map((field) => `${field}: {{${field}}}`)
					.join("\n") +
				(kind === "sow"
					? "\n{{#milestones}}\n" +
						templateFields.sow
							.filter((field) => field.startsWith("milestone."))
							.map((field) => `${field}: {{${field}}}`)
							.join("\n") +
						"\n{{/milestones}}"
					: ""),
		}),
	);

	return { terms, details, contractor, templates };
}

it("preflights exact attachment merge inputs and rejects a missing original MSA before send", async () => {
	const { terms, details, contractor, templates } = preflightInputs();

	const env = partial<Env>({
		ASSETS: assets,
		MUSIC_DB: fakeD1First(null),
	});

	await expect(
		preflightOf(env, { terms, details, contractor, templates }, null),
	).resolves.toBeUndefined();
	await expect(
		preflightOf(env, { terms, details, contractor, templates }, "missing"),
	).rejects.toThrow("Original MSA unavailable");
	details.attachments = [
		{
			filename: "Example.pdf",
			version: "1",
			date: "2026-10-01",
			key: "agreements/attachments/00000000-0000-4000-8000-000000000001.pdf",
			sha256: "a".repeat(64),
			bytes: 10,
		},
	];
	env.AUDIO = fakeR2Bytes(new TextEncoder().encode("%PDF-broken"));
	await expect(
		preflightOf(env, { terms, details, contractor, templates }, null),
	).rejects.toThrow("Attachment hash mismatch");
}, 30000);

describe("a D1 or R2 read that rejects while the packet is rendered", () => {
	const failure = new Error("D1_ERROR: the store is down");

	const rejected = async () => {
		throw failure;
	};

	const attachmentKey =
		"agreements/attachments/00000000-0000-4000-8000-000000000001.pdf";

	/** Where the packet's sources are, and which of its reads rejects. */
	type Sources = {
		readonly artifact?: () => Promise<{
			pdf_key: string;
			pdf_sha256: string;
		} | null>;
		readonly get?: () => Promise<R2ObjectBody | null>;
		readonly attachments?: boolean;
	};

	const object = (bytes: Uint8Array) =>
		double<R2ObjectBody>({ arrayBuffer: async () => bytes.slice().buffer });

	/** The env both callers render with: the executed MSA from an earlier offer, its artifact record and its signed copy. */
	async function world(sources: Sources) {
		const signed = await renderAgreementPacket(
			partial<Env>({ ASSETS: assets }),
			[document("msa", "Original MSA")],
			[{}],
		);

		const msa = document("msa", "Original MSA", "previous");

		// The original MSA as the preflight's read of it gives it: every column of its row.
		const stored = {
			id: "msa",
			kind: "msa",
			offer_id: "previous",
			request_id: "r0",
			client_id: "c0",
			template_id: "template-msa",
			msa_id: null,
			sow_number: null,
			status: "executed",
			canonical_text: "Original MSA",
			text_sha256: "0".repeat(64),
			render_version: 1,
			values_json: "{}",
			attachment_manifest_json: "[]",
			created_at: "2026-01-01T00:00:00.000Z",
			client_signed_at: null,
			executed_at: null,
			effective_on: "2026-01-01",
			ended_at: null,
			retain_until: null,
			legal_hold: 0,
			terminated_at: null,
			abandoned_at: null,
			abandoned_reason: null,
			review_session_hash: "0".repeat(64),
			archive_closed_at: null,
		};

		const env = partial<Env>({
			ASSETS: assets,
			MUSIC_DB: double<D1Database>({
				prepare: (query: string) =>
					double<D1PreparedStatement>({
						bind: () =>
							double<D1PreparedStatement>({
								// SAFETY: all() is generic; the one statement that calls it is the preflight's read of the original MSA.
								all: (async () => ({
									results: [stored],
									success: true,
									meta: {},
								})) as D1PreparedStatement["all"],
								first: fakeFirst(async () =>
									query.startsWith("SELECT pdf_key")
										? (
												sources.artifact ??
												(async () => ({
													pdf_key: "original",
													pdf_sha256: await hashBytes(signed),
												}))
											)()
										: msa,
								),
							}),
					}),
			}),
			AUDIO: double<R2Bucket>({
				// SAFETY: get() is overloaded, so one function cannot be typed as the member; the packet calls get(key) and
				// reads only arrayBuffer() of the object, which the double supplies.
				get: (async () =>
					(sources.get ?? (async () => object(signed)))()) as R2Bucket["get"],
			}),
		});

		const sow = document("sow", "Later SOW");

		if (sources.attachments)
			sow.attachment_manifest_json = JSON.stringify([
				{ key: attachmentKey, sha256: "a".repeat(64) },
			]);

		return { env, documents: sources.attachments ? [sow] : [msa, sow] };
	}

	it.each<[string, Sources]>([
		["the signed MSA's artifact read", { artifact: rejected }],
		["the signed MSA's R2 read", { get: rejected }],
		[
			"the signed MSA's body",
			{
				get: async () => double<R2ObjectBody>({ arrayBuffer: rejected }),
			},
		],
		["an attachment's R2 read", { get: rejected, attachments: true }],
	])(
		"%s: countersigning gets the rejection as it came, the preflight names it",
		async (_name, sources) => {
			const { env, documents } = await world(sources);

			// prepareAgreementArtifact (countersigning, src/lib/agreement-artifacts.ts) renders with its own env, as here.
			await expect(
				renderAgreementPacket(
					env,
					documents,
					documents.map(() => ({})),
				),
			).rejects.toBe(failure);

			const { terms, details, contractor, templates } = preflightInputs();

			if (sources.attachments)
				details.attachments = [
					{
						filename: "Example.pdf",
						version: "1",
						date: "2026-10-01",
						key: attachmentKey,
						sha256: "a".repeat(64),
						bytes: 10,
					},
				];

			const preflight = preflightOf(
				env,
				{ terms, details, contractor, templates },
				sources.attachments ? null : "msa",
			);

			await expect(preflight).rejects.toBeInstanceOf(PreflightReadFailed);
			await expect(preflight).rejects.toHaveProperty("failure", failure);
		},
		30000,
	);

	it("a missing artifact record or signed copy is still a plain error in both", async () => {
		for (const [sources, sentence] of [
			[{ artifact: async () => null }, "Original signed MSA copy unavailable."],
			[{ get: async () => null }, "Original signed MSA unavailable."],
		] as const) {
			const { env, documents } = await world(sources);

			const rendered = renderAgreementPacket(
				env,
				documents,
				documents.map(() => ({})),
			);

			await expect(rendered).rejects.toThrow(sentence);
			await expect(rendered).rejects.not.toBeInstanceOf(PreflightReadFailed);

			const { terms, details, contractor, templates } = preflightInputs();

			const preflight = preflightOf(
				env,
				{ terms, details, contractor, templates },
				"msa",
			);

			await expect(preflight).rejects.toThrow(sentence);
			await expect(preflight).rejects.not.toBeInstanceOf(PreflightReadFailed);
		}
	}, 30000);
});

it("bundles exactly the licensed source font bytes", () => {
	for (const [name, encoded] of [
		["Inter-400", interBase64],
		["Libron-400", libronBase64],
	]) {
		expect(Buffer.from(encoded, "base64")).toEqual(
			readFileSync(
				new URL(
					`../../src/assets/agreement-fonts/${name}.ttf`,
					import.meta.url,
				),
			),
		);
		expect(
			existsSync(
				new URL(
					`../../src/assets/agreement-fonts/${name.split("-")[0]}-OFL.txt`,
					import.meta.url,
				),
			),
		).toBe(true);
	}

	// The heading font is the pinned Libron v0.25 Regular, unchanged apart from leaving WOFF2.
	expect(
		readFileSync(
			new URL(
				"../../src/assets/agreement-fonts/Libron-OFL.txt",
				import.meta.url,
			),
		),
	).toEqual(
		readFileSync(new URL("../../public/fonts/OFL-Libron.txt", import.meta.url)),
	);
});

it("sets headings in Libron and agreement text in Inter", async () => {
	const pdf = await PDFDocument.load(
		await renderAgreementPacket(
			partial<Env>({ ASSETS: assets }),
			[
				document(
					"sow",
					"Statement of Work\n1 Engagement details\nMilestone 1\nThe client’s plain clause text.",
				),
			],
			[{}],
		),
	);

	const page = pdf.getPage(0);
	const fonts = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);

	const contents = page.node.Contents();

	if (!(contents instanceof PDFArray))
		throw new Error("Expected the page contents as an array of streams.");

	const content = inflateSync(
		rawStreamOf(pdf.context.lookup(contents.get(0))).contents,
	).toString();

	const faces = [...content.matchAll(/\/(\S+) ([\d.]+) Tf/g)].map((match) => [
		String(
			fonts
				.lookup(PDFName.of(match[1]), PDFDict)
				.lookup(PDFName.of("BaseFont")),
		),
		match[2],
	]);

	// Three 18pt headings in Libron; the clause (11pt), page header (9pt) and page number (8pt) in Inter.
	expect(faces.slice(0, 3)).toEqual(
		Array(3).fill([expect.stringMatching(/^\/Libron-Regular-/), "18"]),
	);
	expect(faces.slice(3)).toEqual([
		[expect.stringMatching(/^\/Inter/), "11"],
		[expect.stringMatching(/^\/Inter/), "9"],
		[expect.stringMatching(/^\/Inter/), "8"],
	]);
	expect(extract(pdf)).toContain("The client’s plain clause text.");
});

it("formats PDF certificate dates in New York without changing source evidence", async () => {
	const certificate = {
		executed_at: "2026-09-30T13:15:43.382Z",
		effective_on: "2026-09-30",
		signatures: [{ signed_at: "2026-01-01T02:15:00Z" }],
	};

	const original = JSON.stringify(certificate);

	const pdf = await PDFDocument.load(
		await renderAgreementPacket(
			partial<Env>({ ASSETS: assets }),
			[document("sow", "Exact retained agreement")],
			[certificate],
		),
	);

	const text = extract(pdf).replace(/\s+/g, " ");
	expect(text).toContain("Sep 30, 2026, 9:15 AM EDT");
	expect(text).toContain("Dec 31, 2025, 9:15 PM EST");
	expect(text).not.toContain("2026-09-30T");
	expect(text).not.toContain("2026-09-30T13:15:43.382Z");
	expect(JSON.stringify(certificate)).toBe(original);
});

it("draws only the document title in the page header when a certificate has no version label", async () => {
	const pdf = await PDFDocument.load(
		await renderAgreementPacket(
			partial<Env>({ ASSETS: assets }),
			[document("sow", "Exact header text")],
			[{ executed_at: "2026-09-30T13:15:43.382Z", effective_on: "2026-09-30" }],
		),
	);

	const text = extract(pdf).replace(/\s+/g, " ");
	expect(text).toContain("Exact header text");
	expect(text).not.toContain("Statement of Work ·");
	expect(text).not.toContain("undefined");
});

const sampleTemplateFile = new URL(
	"../../scripts/screenshots/fixtures/sample-agreement-templates.json",
	import.meta.url,
);

async function checkTemplatePacket(
	templateFile: string | URL,
	headings: string[],
) {
	const templates = JSON.parse(readFileSync(templateFile, "utf8"));

	const terms: OfferTerms = {
		outcome: "Client tracker",
		summary: "One shared view",
		milestones: [
			{
				name: "Tracker",
				deliverables: ["A shared view"],
				acceptance: ["Add a client"],
				feeCents: 240000,
			},
		],
		paymentMode: "standard",
		clientInputs: "Synthetic sample",
		exclusions: "Production rollout",
		timing: "Agreed dates",
	};

	const details = parseAgreementDetails({
		planned_start: "2026-10-01",
		planned_end: "2026-10-20",
		environment: "Browser prototype",
		operating_responsibilities: "Client",
		update_rhythm: "Weekly",
		milestones: [
			{
				start: "2026-10-01",
				target: "2026-10-20",
				handoff: "Source and notices",
			},
		],
	});

	const contractor = parseContractor({
		legal_name: "Example Contractor LLC",
		entity_jurisdiction: "Wyoming LLC",
		signer_name: "Example Owner",
		signer_title: "Representative",
		notice_email: "owner@example.com",
		business_address: "200 Example Business Street",
		registered_agent_confirmed: true,
	});

	const client = {
		legal_name: "Example Client LLC",
		entity_type: "LLC",
		jurisdiction: "Wyoming",
		business_address: "100 Example Business Street",
		notice_email: "notices@example.com",
		signer_name: "Example Signer",
		signer_title: "Representative",
		reviewer_name: "Reviewer",
		reviewer_email: "reviewer@example.com",
		approver_name: "Approver",
		approver_email: "approver@example.com",
		portfolio: "deny" as const,
		naming: false,
	};

	const values = agreementValues(terms, details, client, contractor, {
		effective_on: "2026-09-30",
		msa_version: "2026-09-30 / template 1",
		sow_number: "SOW-1",
		offer_version: 1,
		template_version: 1,
		msa_version_label: "v2026-09-30",
		msa_source_revision: "private-source-revision",
		sow_version_label: "v2026-09-30",
		sow_source_revision: "",
	});

	const docs = (["msa", "sow"] as const).map((kind) =>
		document(kind, renderAgreement(kind, templates[kind], values)),
	);

	for (const doc of docs)
		doc.text_sha256 = await hashBytes(
			new TextEncoder().encode(doc.canonical_text),
		);

	const certificates = docs.map((doc) => ({
		document_id: doc.id,
		document_sha256: doc.text_sha256,
		effective_on: "2026-09-30",
		executed_at: "2026-09-30T13:25:00Z",
		versions: {
			template: 1,
			offer: 1,
			version_label: "v2026-09-30",
			source_revision: "private-source-revision",
		},
		signatures: ["client", "contractor"].map((party) => ({
			party,
			typed_name: party === "client" ? "Example Signer" : "Example Owner",
			title: "Representative",
			verified_email:
				party === "client" ? "signer@example.com" : "owner@example.com",
			verified_at: "2026-09-30T13:23:00Z",
			consent_at: "2026-09-30T13:25:00Z",
			signed_at: "2026-09-30T13:25:00Z",
			ip_address: "192.0.2.1",
			user_agent: "Synthetic browser 🧪",
			consent_version: "website-signing-v2-" + party,
			consent_text: "Electronic records consent",
			intent_text: "Signature intent for " + party,
		})),
	}));

	const pdf = await PDFDocument.load(
		await renderAgreementPacket(partial<Env>({}), docs, certificates),
	);

	const text = extract(pdf).replace(/\s+/g, " ");

	for (const expected of [
		...headings,
		"Example Client LLC",
		"Client tracker",
		"Signed electronically by Example Signer, Representative, on Sep 30, 2026, 9:25 AM EDT",
	])
		expect(text).toContain(expected);
	expect(text).not.toContain("client.legal_name:");
	expect(text).not.toContain("{{");
	const certificateText = text.slice(text.indexOf("Signing certificate"));

	for (const label of [
		"Party",
		"Typed name",
		"Title",
		"Verified email",
		"Verified at (New York)",
		"Consent at (New York)",
		"Signed at (New York)",
		"IP address",
		"Browser",
		"Documents",
		"Agreement version",
		"Consent version",
		"SHA-256",
	])
		expect(certificateText).toContain(label);
	expect(text).toContain("v2026-09-30");
	expect(text).not.toContain("Template v1");
	expect(text).not.toContain("Template version");
	expect(text).not.toContain("Source revision");
	expect(text).not.toContain("private-source-revision");

	for (const party of ["client", "contractor"])
		expect(certificateText).toContain("website-signing-v2-" + party);
	expect(certificateText).toContain("Agreement version v2026-09-30");
	expect(certificateText).not.toMatch(/[{}]/);

	const names = pdf.catalog
		.lookup(PDFName.of("Names"), PDFDict)
		.lookup(PDFName.of("EmbeddedFiles"), PDFDict)
		.lookup(PDFName.of("Names"), PDFArray);

	const file = rawStreamOf(
		names
			.lookup(1, PDFDict)
			.lookup(PDFName.of("EF"), PDFDict)
			.lookup(PDFName.of("F")),
	);

	expect(inflateSync(file.contents).toString()).toBe(
		canonicalJson(certificates),
	);
	expect(certificates[0].signatures[0].user_agent).toBe("Synthetic browser 🧪");
}

it("renders supplied or fictional agreements and embeds exact signing evidence", async () => {
	await checkTemplatePacket(
		process.env.AGREEMENT_TEMPLATE_FILE ?? sampleTemplateFile,
		process.env.AGREEMENT_TEMPLATE_FILE
			? []
			: [
					"Sample Master Services Agreement",
					"Sample Statement of Work",
					"2 Sample review list",
					"4 Sample signature records",
				],
	);
}, 30000);

it("prints each document's own version label in its page headers and in the certificate", async () => {
	const docs = [
		document("msa", "Synthetic MSA\nNo missing terms."),
		document("sow", "Synthetic SOW\nNo missing terms."),
	];

	const certificates = [
		{ versions: { version_label: "v2026-09-30" } },
		{ versions: { version_label: "v2026-11-01" } },
	];

	const pdf = await PDFDocument.load(
		await renderAgreementPacket(partial<Env>({}), docs, certificates),
	);

	const text = extract(pdf).replace(/\s+/g, " ");
	expect(text).toContain("Master Services Agreement · v2026-09-30");
	expect(text).toContain("Statement of Work · v2026-11-01");
	expect(text).not.toContain("Master Services Agreement · v2026-11-01");
	expect(text).not.toContain("Statement of Work · v2026-09-30");
	const certificateText = text.slice(text.indexOf("Signing certificate"));
	expect(certificateText).toContain("Agreement version v2026-09-30");
	expect(certificateText).toContain("Agreement version v2026-11-01");
});

// Real clauses stay private; this additional local coverage is optional.
const privateTemplateFile = ".private/signing/templates.json";

it.runIf(existsSync(privateTemplateFile))(
	"renders the real v1 agreements and embeds exact signing evidence",
	async () => {
		await checkTemplatePacket(privateTemplateFile, [
			"1 Parties and scope",
			"14 Signatures",
			"1 Engagement details",
			"9 Exceptions attachments and signatures",
		]);
	},
	30000,
);

it("preserves heading characters absent from Libron using Inter", async () => {
	const { default: fontkit } = await import("@pdf-lib/fontkit");
	const heading = fontkit.create(Buffer.from(libronBase64, "base64"));
	const inter = fontkit.create(Buffer.from(interBase64, "base64"));

	const character = String.fromCodePoint(
		inter.characterSet.find(
			(point: number) => point > 1024 && !heading.characterSet.includes(point),
		)!,
	);

	const text = "1 Client " + character;

	const pdf = await PDFDocument.load(
		await renderAgreementPacket(
			partial<Env>({}),
			[document("sow", text)],
			[{}],
		),
	);

	expect(extract(pdf)).toContain("Client " + character);
});

it.each([false, true])(
	"prints stored statement versions unchanged in the PDF (SOW only: %s)",
	async (sowOnly) => {
		const { intentText, consentText } = await import(
			"~/lib/agreement-client-fields"
		);

		const signatures = ["client", "contractor"].map((party) => ({
			party,
			typed_name: "Example Signer",
			consent_version: "website-signing-v3",
			consent_text: consentText("Example LLC", party === "contractor"),
			intent_text: intentText(party === "contractor", sowOnly),
		}));

		signatures.push({
			party: "client",
			typed_name: "Earlier Signer",
			consent_version: "website-signing-v2",
			consent_text:
				"Earlier stored consent: I'm authorized to sign for Example LLC.",
			intent_text: "Earlier stored intent",
		});
		const certificate = { signatures };
		const original = JSON.stringify(certificate);

		const pdf = await PDFDocument.load(
			await renderAgreementPacket(
				partial<Env>({ ASSETS: assets }),
				[document("sow", "Exact retained agreement")],
				[certificate],
			),
		);

		const text = extract(pdf).replace(/\s+/g, " ");

		for (const signature of signatures)
			for (const key of [
				"consent_version",
				"consent_text",
				"intent_text",
			] as const)
				expect(text).toContain(signature[key]);
		expect(JSON.stringify(certificate)).toBe(original);
	},
);
