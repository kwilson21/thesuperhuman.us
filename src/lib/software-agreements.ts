import casefold from "./agreement-casefold.json";

export const legalNameKey = (value: string) =>
	[...value.trim().normalize("NFC")]
		.map(
			// SAFETY: agreement-casefold.json maps single characters to folded strings; a character it does not list reads undefined, which the ?? falls back from.
			(c) => (casefold.mapping as Record<string, string>)[c] ?? c.toLowerCase(),
		)
		.join("");

export function abandonUnsignedAgreementReviews(
	db: D1Database,
	requestId: string,
	at: string,
) {
	return db
		.prepare(
			"UPDATE software_agreements SET status='abandoned',abandoned_at=?,abandoned_reason='Offer link changed',ended_at=?,retain_until=? WHERE request_id=? AND status='review'",
		)
		.bind(
			at,
			at,
			new Date(Date.parse(at) + 90 * 86400000).toISOString(),
			requestId,
		);
}

export function retireRequestSigning(
	db: D1Database,
	requestId: string,
	at: string,
) {
	return [
		abandonUnsignedAgreementReviews(db, requestId, at),
		db
			.prepare(
				"DELETE FROM software_agreement_drafts WHERE offer_id IN (SELECT id FROM software_offers WHERE request_id=?)",
			)
			.bind(requestId),
		db
			.prepare(
				"UPDATE software_agreement_sessions SET revoked_at=? WHERE offer_id IN (SELECT id FROM software_offers WHERE request_id=?) AND revoked_at IS NULL",
			)
			.bind(at, requestId),
		db
			.prepare(
				"UPDATE software_agreement_links SET used_at=? WHERE offer_id IN (SELECT id FROM software_offers WHERE request_id=?) AND used_at IS NULL",
			)
			.bind(at, requestId),
	];
}

export type Agreement = {
	id: string;
	kind: "msa" | "sow";
	offer_id: string;
	request_id: string;
	client_id: string;
	template_id: string;
	msa_id: string | null;
	status: "review" | "client_signed" | "executed" | "abandoned";
	canonical_text: string;
	text_sha256: string;
	values_json: string;
	effective_on: string;
	executed_at: string | null;
	review_session_hash: string;
	attachment_manifest_json: string;
	terminated_at: string | null;
};

/**
 * An agreement as its signed packet reads it: every column of `Agreement`, but an offer id that may be null (an MSA
 * reused by later offers keeps its own), as the store reads the packet's documents.
 */
export type PacketAgreement = Omit<Agreement, "offer_id"> & {
	offer_id: string | null;
};

export async function offerAgreements(db: D1Database, id: string) {
	return (
		await db
			.prepare(
				"SELECT * FROM software_agreements WHERE offer_id=? AND status<>'abandoned' ORDER BY kind",
			)
			.bind(id)
			.all<Agreement>()
	).results;
}

export const signatureIds = (documents: { id: string; hash: string }[]) =>
	JSON.stringify(
		documents
			.map((d) => ({ id: d.id, hash: d.hash }))
			.sort((a, b) => a.id.localeCompare(b.id)),
	);

// Failed means this uncertain notice is obsolete, not confirmed undelivered.
export function closeObsoleteAgreementNotifications(
	db: D1Database,
	agreementId: string,
	state: "executed" | "abandoned",
	actor: string,
	at: string,
) {
	return [
		db
			.prepare(
				"INSERT INTO software_agreement_events(id,agreement_id,action,actor,occurred_at,reason) SELECT ?,?,'delivery-failed',?,?,? WHERE EXISTS(SELECT 1 FROM software_agreement_notifications WHERE agreement_id=? AND status='sending')",
			)
			.bind(
				crypto.randomUUID(),
				agreementId,
				actor,
				at,
				`obsolete-signing-notice:${state}`,
				agreementId,
			),
		db
			.prepare(
				"UPDATE software_agreement_notifications SET status='failed' WHERE agreement_id=? AND status='sending'",
			)
			.bind(agreementId),
	];
}

export async function executedOfferAgreement(db: D1Database, offerId: string) {
	return db
		.prepare(
			`SELECT a.* FROM software_agreements a JOIN software_agreement_artifacts f ON f.agreement_id=a.id WHERE a.offer_id=? AND a.kind='sow' AND a.status='executed' AND a.ended_at IS NULL AND a.archive_closed_at IS NULL AND f.status='ready' AND (SELECT count(*) FROM software_agreement_deliveries d WHERE d.agreement_id=a.id AND (d.status='sent' OR d.alternate_delivered_at IS NOT NULL))=2`,
		)
		.bind(offerId)
		.first<Agreement>();
}
