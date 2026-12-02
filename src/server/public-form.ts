// What the contact form and the resume request form routes read from a request before any rule runs: where it came
// from, and its JSON body. Both answer as the routes always did (a 403 `Forbidden`, a 400 `Invalid JSON`, 413 when over limit).
import { readJsonWithin } from "./bounded-body";

const ALLOWED_ORIGINS = [
	"https://thesuperhuman.us",
	"https://www.thesuperhuman.us",
];

const LARGEST_PUBLIC_FORM_BODY = 16384;

/** The site itself and its www host. */
export function isAllowedOrigin(origin: string | null): boolean {
	if (!origin) return false;

	return ALLOWED_ORIGINS.includes(origin);
}

/** The request's body parsed as JSON up to 16 KiB, or the refusal status (400 or 413). */
export async function readJsonBody(
	request: Request,
): Promise<
	| { readonly ok: true; readonly body: unknown }
	| { readonly ok: false; readonly status: 400 | 413 }
> {
	const read = await readJsonWithin(request, LARGEST_PUBLIC_FORM_BODY);

	return read.ok
		? { ok: true, body: read.value }
		: { ok: false, status: read.status };
}

export const forbidden = () =>
	Response.json({ ok: false, error: "Forbidden" }, { status: 403 });

export const invalidJson = (status: 400 | 413 = 400) =>
	Response.json(
		{
			ok: false,
			error: status === 413 ? "Request too large" : "Invalid JSON",
		},
		{ status },
	);
