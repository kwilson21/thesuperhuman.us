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

const MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";

const DATE_RES = [
	/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?<d>\d{2}) (?<m>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?<y>\d{4}) (?<t>\d{2}:\d{2}:\d{2}) GMT$/,
	/^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, (?<d>\d{2})-(?<m>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(?<y>\d{2}) (?<t>\d{2}:\d{2}:\d{2}) GMT$/,
	/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?<m>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?<d> \d|\d{2}) (?<t>\d{2}:\d{2}:\d{2}) (?<y>\d{4})$/,
];

const opaqueOf = (tag: string) => (tag.startsWith("W/") ? tag.slice(2) : tag);

export function mediaValidators(meta: {
	readonly etag?: string;
	readonly uploaded?: Date;
}) {
	const raw = meta.etag?.trim();
	const quoted = raw && ETAG_RE.test(`"${raw}"`) ? `"${raw}"` : undefined;
	const etag = raw && ETAG_RE.test(raw) ? raw : quoted;
	const ms = meta.uploaded instanceof Date ? meta.uploaded.getTime() : NaN;

	const lastModified = Number.isFinite(ms)
		? new Date(Math.floor(ms / 1e3) * 1e3).toUTCString()
		: undefined;

	return { etag, lastModified };
}

export type MediaValidators = ReturnType<typeof mediaValidators>;

function parseHttpDate(value: string | null | undefined) {
	const s = value?.trim() ?? "";
	const g = DATE_RES.map((r) => r.exec(s)).find(Boolean)?.groups;

	if (!g) return null;
	const [hh, mm, ss] = g.t.split(":").map(Number);

	if (hh > 23 || mm > 59 || ss > 59) return null;
	const now = new Date().getUTCFullYear();
	let y = +g.y + (g.y.length === 2 ? Math.floor(now / 100) * 100 : 0);

	if (g.y.length === 2) y += y - now > 50 ? -100 : now - y > 50 ? 100 : 0;
	const [mon, day] = [MONTHS.indexOf(g.m) / 3, +g.d];
	const d = new Date(Date.UTC(y, mon, day, hh, mm, ss));
	const ok = d.getUTCFullYear() === y && d.getUTCMonth() === mon;

	return ok && d.getUTCDate() === day ? d.getTime() : null;
}

/** RFC 9110 §13.1.2, §13.1.3, §13.2.2: If-None-Match takes precedence over If-Modified-Since. */
export function isNotModified(
	v: MediaValidators,
	inm: string | null,
	ims: string | null,
) {
	if (inm !== null) {
		const s = inm.trim();

		if (s === "*") return true;

		if (!v.etag || !ETAG_RE.test(v.etag) || !ETAG_LIST_RE.test(s)) return false;
		const current = opaqueOf(v.etag);

		return (s.match(ETAG_MATCH_RE) ?? []).some((t) => opaqueOf(t) === current);
	}

	const [since, last] = [parseHttpDate(ims), parseHttpDate(v.lastModified)];

	return since !== null && last !== null && last <= since;
}

/** RFC 9110 §13.1.5: true only on a strong ETag match or an exact HTTP-date match. */
export function ifRangeMatches(header: string | null, v: MediaValidators) {
	if (header === null) return true;
	const s = header.trim();

	if (ETAG_RE.test(s)) return !s.startsWith("W/") && v.etag === s;
	const lastMs = parseHttpDate(v.lastModified);

	return lastMs !== null && parseHttpDate(s) === lastMs;
}
