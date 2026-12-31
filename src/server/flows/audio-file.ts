// A visitor's read of a portfolio track's file. A request with no usable range reads the whole object in one call, whose own
// size is the content length; a range asks the bucket for the size first, judges the range against it, and then reads those
// bytes. Only reads, so there is nothing to guard: an object that goes missing between the size and the bytes is the same
// 404 as one that was never there. It builds no response text; each refusal carries the sentence the route answers.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import {
	ifRangeMatches,
	isNotModified,
	mediaRange,
	mediaValidators,
} from "../../lib/music-media";
import { readAudioTracks } from "../media-store";
import { decideAudioFile } from "../rules/audio-file";
import { type MediaRange, MediaObjects } from "../services";

/** The bucket has no object for a file the collection names. */
export class AudioObjectMissing extends Data.TaggedError("AudioObjectMissing") {
	readonly say = "not found";
}

/** The range starts past the end of a file of `size` bytes. The route answers 416 and names the size. */
export class AudioRangeOutsideFile extends Data.TaggedError(
	"AudioRangeOutsideFile",
)<{ readonly size: number }> {}

export type AudioFileRead = {
	/** The whole file's size. */
	readonly size: number;
	/** The bytes read, or the whole file when `null`. */
	readonly slice: MediaRange | null;
	readonly body: ReadableStream | null;
	readonly etag?: string;
	readonly lastModified?: string;
	readonly notModified?: true;
};

export const readAudioFile = (input: {
	/** The slug as `readSlug` read it: `null` when it is not well formed. */
	readonly slug: string | null;
	readonly range: string | null;
	readonly method?: string;
	readonly ifNoneMatch?: string | null;
	readonly ifModifiedSince?: string | null;
	readonly ifRange?: string | null;
}) =>
	Effect.gen(function* () {
		// A slug that is not well formed names no track, so the collection is not read for it.
		const tracks = input.slug === null ? [] : yield* readAudioTracks();
		const key = yield* decideAudioFile.decide({ slug: input.slug }, tracks);
		const objects = yield* MediaObjects;
		const isHead = input.method === "HEAD";
		const { ifNoneMatch: inm = null, ifModifiedSince: ims = null } = input;

		if (!isHead && !input.range && inm === null && ims === null) {
			const full = yield* objects.get(key);

			if (full === null) return yield* Effect.fail(new AudioObjectMissing());

			return {
				size: full.size,
				slice: null,
				body: full.body,
				...mediaValidators(full),
			} satisfies AudioFileRead;
		}

		const head = yield* objects.head(key);

		if (head === null) return yield* Effect.fail(new AudioObjectMissing());

		const v = mediaValidators(head);
		const empty = { size: head.size, slice: null, body: null, ...v };

		if (isNotModified(v, inm, ims)) return { ...empty, notModified: true };

		const slice =
			isHead || !input.range || !ifRangeMatches(input.ifRange ?? null, v)
				? null
				: mediaRange(input.range, head.size);

		if (slice === "invalid") {
			return yield* Effect.fail(new AudioRangeOutsideFile({ size: head.size }));
		}

		if (isHead) {
			return {
				size: head.size,
				slice: null,
				body: null,
				...v,
			} satisfies AudioFileRead;
		}

		const object = yield* objects.get(
			key,
			slice ?? undefined,
			slice ? head.etag || undefined : undefined,
		);

		if (object === null) return yield* Effect.fail(new AudioObjectMissing());

		return {
			size: slice ? head.size : object.size,
			slice,
			body: object.body,
			...(slice ? v : mediaValidators(object)),
		} satisfies AudioFileRead;
	});
