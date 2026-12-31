// The step the music file flow and the link preview video flow share: the bytes a Range header asks for, from the size the
// file turned out to have. The rule refuses a header the file cannot serve; the refusal carries no facts, so the size the
// route's 416 must name is added here.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { type MediaValidators, mediaValidators } from "../../lib/music-media";
import { decideMediaRange } from "../rules/media-range";
import { type MediaRange, MediaObjects } from "../services";

/** The Range header asks for bytes the file of `size` bytes does not have. The route answers 416 and names the size. */
export class RangeOutsideFile extends Data.TaggedError("RangeOutsideFile")<{
	readonly size: number;
}> {}

/** The bytes to read for the request, or `null` for the whole file (and always for HEAD). */
export const sliceOf = (
	request: { readonly method: string; readonly range: string | null },
	size: number,
) =>
	decideMediaRange
		.decide(request, { size })
		.pipe(
			Effect.catchTag("RangeUnsatisfiable", () =>
				Effect.fail(new RangeOutsideFile({ size })),
			),
		);

export type MediaBodyRead = MediaValidators & {
	readonly size: number;
	readonly slice: MediaRange | null;
	readonly body: ReadableStream;
};

/**
 * Reads an object body after `head`. Ranged reads guard with `head.etag` and fall back to a fresh whole-file `200` if
 * the object changes concurrently between `head` and `get`, so callers never serve mixed-version `206` bytes.
 */
export const readMediaBody = (
	key: string,
	head: R2Object,
	slice: MediaRange | null,
) =>
	Effect.gen(function* () {
		const objects = yield* MediaObjects;

		const wholeRead = () =>
			objects.get(key).pipe(
				Effect.map((object): MediaBodyRead | null =>
					object === null
						? null
						: {
								size: object.size,
								slice: null,
								body: object.body,
								...mediaValidators(object),
							},
				),
			);

		if (slice === null) return yield* wholeRead();

		if (!head.etag) {
			const object = yield* objects.get(key, slice);

			return object === null
				? null
				: ({
						size: head.size,
						slice,
						body: object.body,
						...mediaValidators(head),
					} satisfies MediaBodyRead);
		}

		return yield* objects.getIfMatch(key, slice, head.etag).pipe(
			Effect.map((object): MediaBodyRead | null =>
				object === null
					? null
					: {
							size: head.size,
							slice,
							body: object.body,
							...mediaValidators(head),
						},
			),
			Effect.catchTag("MediaPreconditionFailed", wholeRead),
		);
	});
