import { isText } from "./type-guards";

// SAFETY: digest accepts any ArrayBuffer or view at runtime; the cast only removes SharedArrayBuffer from TypeScript's ArrayBufferLike, and the callers pass R2 arrayBuffer() results, Uint8Array copies of them, pdf-lib save() output from render, or readBodyWithin output of an upload request (src/pages/api/owner/requests/[id]/agreement-attachments.ts), none of which is shared memory.
export const hashBytes = async (bytes: ArrayBuffer | Uint8Array) =>
	[
		...new Uint8Array(
			await crypto.subtle.digest("SHA-256", bytes as BufferSource),
		),
	]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

/** JSON-shaped values that canonicalJson serializes: stored rows, manifests and certificates. */
export type CanonicalJson =
	| string
	| number
	| boolean
	| null
	| undefined
	| CanonicalJson[]
	| { [key: string]: CanonicalJson };

function isCanonicalObject(
	value: CanonicalJson,
): value is { [key: string]: CanonicalJson } {
	return value !== null && typeof value === "object";
}

export function canonicalJson(value: CanonicalJson): string {
	if (Array.isArray(value))
		return "[" + value.map(canonicalJson).join(",") + "]";

	if (isCanonicalObject(value))
		return (
			"{" +
			Object.keys(value)
				.sort()
				.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k]))
				.join(",") +
			"}"
		);

	return JSON.stringify(value);
}

/** A software_agreement_signatures row as the PDF reads it (its SQL column list in prepareAgreementArtifact). The owner preflight builds rows without consent_text and intent_text. */
export type SignatureRecord = {
	party?: string;
	typed_name?: string | null;
	title?: string | null;
	consent_version?: string | null;
	consent_text?: string | null;
	consent_at?: string | null;
	signed_at?: string | null;
	intent_text?: string | null;
	verification_method?: string | null;
	verified_email?: string | null;
	verified_at?: string | null;
	ip_address?: string | null;
	user_agent?: string | null;
	receipt_id?: string | null;
};

/** The signing certificate prepareAgreementArtifact writes per document (its canonical JSON is the record hashed into the packet). */
export type SigningCertificate = {
	document_id?: string;
	document_sha256?: string | null;
	effective_on?: string | null;
	executed_at?: string | null;
	versions?: { version_label?: string; offer?: string | number };
	signatures?: SignatureRecord[];
	attachments?: {
		filename?: string | null;
		version?: string | null;
		sha256?: string | null;
	}[];
};

export type AgreementArtifact = {
	status: string;
	attempt_id: string | null;
	pdf_key: string | null;
	pdf_sha256: string | null;
	bytes: number | null;
	certificate_key: string | null;
};

export const newYorkTime = (value: string | null | undefined) =>
	isText(value)
		? new Date(value).toLocaleString("en-US", {
				month: "short",
				day: "numeric",
				year: "numeric",
				hour: "numeric",
				minute: "2-digit",
				timeZone: "America/New_York",
				timeZoneName: "short",
			})
		: null;

export const currentSigningNotification =
	"EXISTS(SELECT 1 FROM software_agreements a WHERE a.id=software_agreement_notifications.agreement_id AND a.archive_closed_at IS NULL AND a.status='client_signed' AND NOT EXISTS(SELECT 1 FROM software_projects p WHERE p.request_id=a.request_id))";
