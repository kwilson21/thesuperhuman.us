import type { APIRoute } from "astro";
import * as Effect from "effect/Effect";
import { mediaFailed, mediaUnavailable } from "~/lib/media-answers";
import { loggedAnswer } from "~/server/answers";
import { readMusicFile } from "~/server/flows/music-file";
import { readVersion } from "~/server/media-input";
import { runRoute } from "~/server/run";
import { liveMediaObjects } from "~/server/services";

export const prerender = false;

const ROUTE = "/music/file/[id]/[version]";
const CACHE_CONTROL = "public, max-age=3600, s-maxage=3600";

/** A failure the route logs once, without what it carries beyond the cause, and answers with its fixed 500. */
const failed = loggedAnswer(ROUTE, mediaFailed);

const text = (say: string, status: number) => new Response(say, { status });

const serve: APIRoute = ({ params, request, locals }) =>
	runRoute(
		// The bucket is read when the first read starts, after the file is found, as the route always has.
		liveMediaObjects(() => locals.runtime.env.AUDIO),
		readMusicFile({
			id: params.id,
			version: readVersion(params.version),
			method: request.method,
			range: request.headers.get("range"),
			ifNoneMatch: request.headers.get("if-none-match"),
			ifModifiedSince: request.headers.get("if-modified-since"),
			ifRange: request.headers.get("if-range"),
		}).pipe(
			Effect.map((read) => {
				const { type, size, slice, body, etag, lastModified } = read;

				if ("notModified" in read && read.notModified) {
					const headers = new Headers({ "cache-control": CACHE_CONTROL });

					if (etag) headers.set("etag", etag);

					if (lastModified) headers.set("last-modified", lastModified);

					return new Response(null, { status: 304, headers });
				}

				const headers = new Headers({
					"content-type": type,
					"accept-ranges": "bytes",
					"content-length": String(slice?.length ?? size),
					"cache-control": CACHE_CONTROL,
					"x-content-type-options": "nosniff",
					"content-disposition": "inline",
				});

				if (etag) headers.set("etag", etag);

				if (lastModified) headers.set("last-modified", lastModified);

				if (slice)
					headers.set(
						"content-range",
						`bytes ${slice.offset}-${slice.offset + slice.length - 1}/${size}`,
					);

				return body === null
					? new Response(null, { headers })
					: new Response(body, { status: slice ? 206 : 200, headers });
			}),
			Effect.catchTags({
				MusicFileNotFound: (refusal) => Effect.succeed(text(refusal.say, 404)),
				MusicFileWithheld: (refusal) => Effect.succeed(text(refusal.say, 404)),
				MusicObjectMissing: (refusal) => Effect.succeed(text(refusal.say, 404)),
				RangeOutsideFile: (refusal) =>
					Effect.succeed(
						new Response(null, {
							status: 416,
							headers: { "content-range": `bytes */${refusal.size}` },
						}),
					),
				MediaBucketNotBound: () => Effect.succeed(mediaUnavailable()),
				MediaObjectFailed: (failure) => failed(failure.failure),
				MediaCatalogFailed: (failure) => failed(failure.failure),
			}),
		),
		{ route: ROUTE, answer: mediaFailed },
	);

export const GET = serve;
export const HEAD = serve;
