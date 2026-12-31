/**
 * The bytes a Range header names in a file of `size` bytes:
 * - `null` when there is no header OR the header is malformed / unknown unit / multi-range (RFC 9110 §14.2: ignore and serve 200).
 * - `"invalid"` when a syntactically valid single `bytes=` range cannot be satisfied for `size` (416).
 */
export function mediaRange(
	header: string | null,
	size: number,
): { offset: number; length: number } | null | "invalid" {
	if (!header) return null;
	const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());

	if (!m || (!m[1] && !m[2])) return null;

	if (size < 1) return "invalid";
	const suffix = !m[1];

	if (suffix) {
		const suffixLength = Number(m[2]);

		if (!Number.isSafeInteger(suffixLength) || suffixLength < 1)
			return "invalid";
		const start = Math.max(0, size - suffixLength);

		return { offset: start, length: size - start };
	}

	const start = Number(m[1]);
	const end = !m[2] ? size - 1 : Math.min(size - 1, Number(m[2]));

	if (
		!Number.isSafeInteger(start) ||
		!Number.isSafeInteger(end) ||
		start > end ||
		start >= size
	)
		return "invalid";

	return { offset: start, length: end - start + 1 };
}

const ETAG_RE = /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/;
const ETAG_MATCH_RE = /(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"/g;

const ETAG_LIST_RE =
	/^(?:,[ \t]*)*(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"[ \t]*(?:,[ \t]*(?:(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"[ \t]*)?)*$/;

const IMF_RE =
	/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

const OBS_RE =
	/^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4})$/;

const opaqueOf = (tag: string) => (tag.startsWith("W/") ? tag.slice(2) : tag);

export function mediaValidators(meta: {
	readonly etag?: string;
	readonly uploaded?: Date;
}) {
	const raw = meta.etag?.trim();
	const etag = raw ? (ETAG_RE.test(raw) ? raw : `"${raw}"`) : undefined;
	const ms = meta.uploaded instanceof Date ? meta.uploaded.getTime() : NaN;

	const lastModified = Number.isFinite(ms)
		? new Date(Math.floor(ms / 1e3) * 1e3).toUTCString()
		: undefined;

	return { etag, lastModified };
}

export type MediaValidators = ReturnType<typeof mediaValidators>;

function parseHttpDate(value: string): number | null {
	const s = value.trim();
	const imf = IMF_RE.test(s);

	if (!imf && !OBS_RE.test(s)) return null;
	const ms = Date.parse(imf || s.endsWith(" GMT") ? s : `${s} GMT`);

	if (Number.isNaN(ms)) return null;

	return !imf || new Date(ms).toUTCString().slice(5) === s.slice(5) ? ms : null;
}

/** RFC 9110 §13.1.2, §13.1.3, §13.2.2: If-None-Match takes precedence over If-Modified-Since. */
export function isNotModified(
	v: MediaValidators,
	ifNoneMatch: string | null,
	ifModifiedSince: string | null,
): boolean {
	if (ifNoneMatch !== null) {
		const s = ifNoneMatch.trim();

		if (s === "*") return true;

		if (!v.etag || !ETAG_RE.test(v.etag) || !ETAG_LIST_RE.test(s)) return false;
		const current = opaqueOf(v.etag);

		return (s.match(ETAG_MATCH_RE) ?? []).some((t) => opaqueOf(t) === current);
	}

	if (!ifModifiedSince || !v.lastModified) return false;
	const sinceMs = parseHttpDate(ifModifiedSince);

	return sinceMs !== null && Date.parse(v.lastModified) <= sinceMs;
}

/** RFC 9110 §13.1.5: true only on a strong ETag match or an exact HTTP-date match. */
export function ifRangeMatches(header: string | null, v: MediaValidators) {
	if (header === null) return true;
	const s = header.trim();

	if (!s) return false;

	if (ETAG_RE.test(s)) return !s.startsWith("W/") && v.etag === s;

	return (
		Boolean(v.lastModified) &&
		parseHttpDate(s) === Date.parse(v.lastModified ?? "")
	);
}
