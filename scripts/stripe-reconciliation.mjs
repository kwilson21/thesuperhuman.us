#!/usr/bin/env node
import { openMusicDatabase } from "./music-analytics.mjs";
import { pathToFileURL } from "node:url";

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

const validId = (value) =>
	typeof value === "string" && /^[A-Za-z0-9_:-]{1,200}$/.test(value);

export function reconciliationStatements(args, now = new Date()) {
	const [action, first, second, ...rest] = args;
	const note = rest.join(" ").trim();
	const at = now.toISOString();

	if (action === "--resolve-event" && validId(first) && second?.trim()) {
		return [
			`UPDATE stripe_unmatched_events SET resolved_at=${quote(at)},resolution=${quote([second, ...rest].join(" ").trim())}
      WHERE event_id=${quote(first)} AND resolved_at IS NULL`,
		];
	}

	if (
		action === "--clear-reservation" &&
		validId(first) &&
		["booking", "balance"].includes(second) &&
		note
	) {
		return [
			`INSERT INTO owner_request_audit(request_id,action,actor,note,occurred_at)
        SELECT ${quote(first)},${quote(`${second}-payment-updated`)},'stripe-reconciliation',${quote(note)},${quote(at)}
        WHERE EXISTS (SELECT 1 FROM audio_payments WHERE request_id=${quote(first)} AND ${second}_invoice_id IS NULL AND ${second}_creation_started_at IS NOT NULL)`,
			`UPDATE audio_payments SET ${second}_creation_started_at=NULL,updated_at=${quote(at)}
        WHERE request_id=${quote(first)} AND ${second}_invoice_id IS NULL AND ${second}_creation_started_at IS NOT NULL`,
		];
	}

	if (
		action === "--resolve-software-event" &&
		validId(first) &&
		second?.trim()
	) {
		return [
			`UPDATE software_stripe_unmatched_events SET resolved_at=${quote(at)} WHERE event_id=${quote(first)} AND resolved_at IS NULL`,
		];
	}

	if (
		["--software-deposit-refunded", "--software-no-invoice"].includes(action) &&
		validId(first) &&
		second?.trim()
	) {
		const refunded = action === "--software-deposit-refunded";

		const eligible = refunded
			? "kind='deposit' AND status='paid' AND refunded_at IS NULL AND ((milestone_index=0 AND NOT EXISTS(SELECT 1 FROM software_projects p WHERE p.request_id=software_invoices.request_id)) OR (milestone_index>0 AND EXISTS(SELECT 1 FROM software_projects p WHERE p.request_id=software_invoices.request_id AND p.offer_id=software_invoices.offer_id AND p.milestone_index<software_invoices.milestone_index)))"
			: `status='creating' AND stripe_invoice_id IS NULL AND created_at<=${quote(new Date(now.getTime() - 23 * 3600_000).toISOString())}
        AND (creation_started_at IS NULL OR creation_started_at<=${quote(new Date(now.getTime() - 60_000).toISOString())})`;

		const description = refunded
			? "Owner confirmed full deposit refund in Stripe"
			: "Owner confirmed no Stripe invoice exists for this attempt";

		return [
			`INSERT INTO software_project_audit(request_id,action,actor,note,occurred_at)
        SELECT request_id,'invoice-status-updated','stripe-reconciliation',${quote(description)},${quote(at)} FROM software_invoices WHERE id=${quote(first)} AND ${eligible}`,
			`UPDATE software_invoices SET ${refunded ? `refunded_at=${quote(at)}` : `status='void',creation_started_at=NULL`},updated_at=${quote(at)} WHERE id=${quote(first)} AND ${eligible}`,
		];
	}

	throw new Error(
		"Use --resolve-event EVENT_ID NOTE, --clear-reservation REQUEST_ID booking|balance NOTE, --resolve-software-event EVENT_ID NOTE, --software-deposit-refunded LOCAL_INVOICE_ID NOTE or --software-no-invoice LOCAL_INVOICE_ID NOTE.",
	);
}

export function changedRows(value) {
	if (Array.isArray(value))
		return value.reduce((total, item) => total + changedRows(item), 0);

	if (!value || typeof value !== "object") return 0;
	const changes = Number(value.meta?.changes);

	return (Number.isFinite(changes) ? changes : 0) + changedRows(value.results);
}

/**
 * The action and its values, without `--remote` and without `--config` and the path after it. Without `--config` nothing
 * else is dropped (an earlier version dropped the first argument, so `--software-deposit-refunded ID Confirmed` lost its
 * action unless `--remote` came first).
 */
export function reconciliationArgs(rawArgs) {
	const configIndex = rawArgs.indexOf("--config");

	return rawArgs.filter(
		(value, index) =>
			value !== "--remote" &&
			value !== "--config" &&
			(configIndex < 0 || index !== configIndex + 1),
	);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const remote = process.argv.includes("--remote"),
		configIndex = process.argv.indexOf("--config");

	const configPath =
		configIndex < 0 ? undefined : process.argv[configIndex + 1];

	if (configIndex >= 0 && (!remote || !configPath))
		throw new Error("Use --config path only with --remote.");
	const database = await openMusicDatabase(remote, configPath);

	try {
		const args = reconciliationArgs(process.argv.slice(2));

		if (!args.length) {
			const audio =
				await database.query(`SELECT event_id,event_type,invoice_id,request_id,installment,status,reason,received_at
        FROM stripe_unmatched_events WHERE resolved_at IS NULL ORDER BY received_at`);

			const softwareTable = await database.query(
				"SELECT name FROM sqlite_master WHERE type='table' AND name='software_stripe_unmatched_events'",
			);

			const software = softwareTable.length
				? await database.query(`SELECT event_id,event_type,invoice_id,request_id,status,occurred_at,received_at
        FROM software_stripe_unmatched_events WHERE resolved_at IS NULL ORDER BY received_at`)
				: [];

			console.log(
				JSON.stringify(software.length ? { audio, software } : audio, null, 2),
			);
		} else {
			const results = await database.batch(reconciliationStatements(args));

			if (changedRows(results) < 1)
				throw new Error(
					"No matching unresolved event or pending reservation was changed.",
				);
			console.log(
				"Stripe reconciliation recorded. Run owner:health to verify the result.",
			);
		}
	} finally {
		await database.close();
	}
}
