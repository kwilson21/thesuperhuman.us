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
