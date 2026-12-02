import type { APIRoute } from "astro";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { mcpObjectSentences, mcpSized } from "~/lib/mcp-readers";
import { defineTool, serveTools } from "~/lib/mcp-tools";
import { record } from "~/lib/readers";
import { readBounded } from "~/server/bounded-body";
import { runRoute } from "~/server/run";

export const prerender = false;

const LARGEST_PROBE_BODY = 32768;

/** The MCP transport failed while it read or answered the request. */
class ProbeFailed extends Data.TaggedError("ProbeFailed") {}

/** What the challenge reader and the published schema both say. */
const challengeLength = { least: 1, most: 80 };

/** Public connectivity probe only. No credentials, database access, or publication. */
const probe = (request: Request) =>
	serveTools(
		request,
		{ name: "superhuman-connectivity-probe", version: "1.0.0" },
		[
			defineTool({
				name: "publication_connection_probe",
				description:
					"Test this chat connection by echoing a short nonsecret challenge. Does not publish or read project data.",
				inputSchema: {
					$schema: "http://json-schema.org/draft-07/schema#",
					type: "object",
					properties: {
						challenge: {
							type: "string",
							minLength: challengeLength.least,
							maxLength: challengeLength.most,
						},
					},
					required: ["challenge"],
					additionalProperties: false,
				},
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
				read: record(
					{ challenge: mcpSized(challengeLength) },
					{ strict: true, says: mcpObjectSentences },
				),
				call: async ({ challenge }) => ({
					content: [
						{
							type: "text",
							text: JSON.stringify({
								service: "thesuperhuman.us",
								challenge,
								publishingEnabled: false,
							}),
						},
					],
				}),
			}),
		],
	);

const boundProbeRequest = (request: Request) =>
	Effect.gen(function* () {
		if (!request.body) return request;
		const bytes = yield* readBounded(request.body, LARGEST_PROBE_BODY);

		return new Request(request.url, {
			method: request.method,
			headers: request.headers,
			body: bytes,
		});
	});

export const ALL: APIRoute = ({ request }) =>
	runRoute(
		Context.empty(),
		boundProbeRequest(request).pipe(
			Effect.flatMap((bounded) =>
				Effect.tryPromise({
					try: () => probe(bounded),
					catch: () => new ProbeFailed(),
				}),
			),
			// The probe has no fixed sentence: a transport failure answers a bare 500, as it did when it threw.
			Effect.catchTags({
				BodyTooLarge: () =>
					Effect.succeed(
						new Response("Request too large", {
							status: 413,
							headers: { "cache-control": "no-store" },
						}),
					),
				BodyUnreadable: () =>
					Effect.succeed(new Response(null, { status: 400 })),
				ProbeFailed: () => Effect.succeed(new Response(null, { status: 500 })),
			}),
		),
	);
