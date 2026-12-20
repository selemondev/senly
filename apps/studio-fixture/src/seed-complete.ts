import { createHash } from "node:crypto";

import type { Queryable } from "./database";

export type SeedCompleteContext = {
	pool: Queryable;
	mintId: (family: number, index: number, createdAt: number) => string;
	insertRows: (
		table: string,
		columns: readonly string[],
		rows: readonly unknown[][],
	) => Promise<void>;
};

const EPOCH = Date.UTC(2026, 0, 5, 9, 0, 0);
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const X402_PAYMENT = 300;
const OPERATOR_APPROVAL = 301;
const RECEIPT_ALLOCATION = 302;
const RESERVATION_GROUP = 303;
const MATCH_KEY = 304;
const PRICE_CURRENCY_OPTION = 305;
const PRICE_TIER_CURRENCY_OPTION = 306;
const METER_CREDIT_ADJUSTMENT = 307;
const WATCH_CURSOR = 308;
const REPORTING_VALUE = 309;
const VAT_RELIEF = 310;
const FEATURED_SUB = 320;
const FEATURED_SUB_ITEM = 321;
const FEATURED_INVOICE = 322;
const FEATURED_PM = 323;
const FEATURED_BAL_TX = 324;

const iso = (ms: number) => new Date(ms).toISOString();
const sha256 = (value: string) =>
	createHash("sha256").update(value).digest("hex");

export const SEEDED_COMPLETE_TABLES = [
	"x402_payments",
	"operator_approvals",
	"payment_receipt_allocations",
	"payment_reservation_groups",
	"payment_attempt_match_keys",
	"price_currency_options",
	"price_tier_currency_options",
	"customer_meter_credit_adjustments",
	"payment_instance_state",
	"payout_limit_locks",
	"provider_network_accounts",
	"provider_network_health",
	"provider_watch_cursors",
	"reporting_values",
	"vat_bad_debt_reliefs",
] as const;

export const seedComplete = async ({
	pool,
	mintId,
	insertRows,
}: SeedCompleteContext): Promise<void> => {
	const [
		attemptsRes,
		customersRes,
		agentsRes,
		policiesRes,
		receiptsRes,
		pricesRes,
		tiersRes,
		creditsRes,
		invoicesRes,
		refundsRes,
		payoutsRes,
		creditNotesRes,
	] = await Promise.all([
		pool.query<{
			id: string;
			payment_intent_id: string;
			customer_id: string | null;
			amount: string;
			currency: string;
		}>(
			`select pa.id, pa.payment_intent_id, pi.customer_id, pi.amount::text as amount, pi.currency
			   from payment_attempts pa
			   join payment_intents pi on pi.id = pa.payment_intent_id
			  order by pa.created_at desc
			  limit 20`,
		),
		pool.query<{ id: string }>(
			`select id from customers where not deleted order by created_at desc limit 12`,
		),
		pool.query<{ id: string }>(
			`select id from agent_identities order by created_at asc`,
		),
		pool.query<{ id: string }>(
			`select id from agent_authorization_policies order by created_at asc`,
		),
		pool.query<{
			id: string;
			amount: string;
			currency: string;
		}>(
			`select id, amount::text as amount, currency from payment_receipts order by created_at desc limit 12`,
		),
		pool.query<{ id: string; unit_amount: string | null; currency: string }>(
			`select id, unit_amount::text as unit_amount, currency from prices where unit_amount is not null order by created_at asc limit 8`,
		),
		pool.query<{ id: string; unit_amount: string; flat_amount: string }>(
			`select id::text as id, unit_amount::text as unit_amount, flat_amount::text as flat_amount from price_tiers order by id asc limit 5`,
		),
		pool.query<{ id: string; customer_id: string; meter_id: string }>(
			`select id, customer_id, meter_id from customer_meter_credits order by created_at desc limit 4`,
		),
		pool.query<{ id: string; total: string; currency: string }>(
			`select id, total::text as total, currency from invoices where total > 0 order by created_at desc limit 6`,
		),
		pool.query<{ id: string; amount: string; currency: string }>(
			`select id, amount::text as amount, currency from refunds order by created_at desc limit 3`,
		),
		pool.query<{ id: string; amount: string; currency: string }>(
			`select id, amount::text as amount, currency from payouts order by created_at desc limit 3`,
		),
		pool.query<{ id: string; amount: string; currency: string }>(
			`select id, amount::text as amount, currency from credit_notes order by created_at desc limit 2`,
		),
	]);

	const attempts = attemptsRes.rows;
	const customers = customersRes.rows;
	const agents = agentsRes.rows;
	const policies = policiesRes.rows;

	// 1. x402_payments (12 rows across statuses and resources)
	const x402Resources = [
		{ url: "https://api.acme.test/v1/inference/chat", method: "POST" },
		{ url: "https://api.acme.test/v1/data/market-feed", method: "GET" },
		{ url: "https://api.acme.test/v1/search/semantic", method: "POST" },
		{ url: "https://api.acme.test/v1/images/render", method: "POST" },
		{ url: "https://api.acme.test/v1/documents/extract", method: "POST" },
		{ url: "https://api.acme.test/v1/embeddings/batch", method: "POST" },
	];
	const x402Statuses = [
		"DELIVERED",
		"DELIVERED",
		"DELIVERED",
		"DELIVERED",
		"SETTLING",
		"VERIFIED",
		"CLAIMED",
		"DELIVERED",
		"UNCONFIRMED",
		"UNDELIVERED",
		"VOIDED",
		"DELIVERED",
	] as const;
	const x402Rows: unknown[][] = [];
	for (let i = 0; i < Math.min(12, attempts.length); i += 1) {
		const attempt = attempts[i];
		const resource = x402Resources[i % x402Resources.length];
		const status = x402Statuses[i];
		const createdAt = EPOCH - (12 - i) * 6 * HOUR_MS;
		const network = i % 3 === 0 ? "eip155:8453" : "eip155:84532";
		const payer = `0x${sha256(`x402-payer-${i}`).slice(0, 40)}`;
		const nonce = `0x${sha256(`x402-nonce-${i}`).slice(0, 64)}`;
		const sendStatus =
			status === "DELIVERED"
				? "answered"
				: status === "SETTLING" || status === "UNCONFIRMED"
					? "sent"
					: "not_sent";
		const deliveredAt = status === "DELIVERED" ? iso(createdAt + 45_000) : null;
		const claimedUntil =
			status === "CLAIMED" ? iso(createdAt + 5 * 60_000) : null;
		const keptAt = status === "DELIVERED" ? iso(createdAt + 90_000) : null;
		x402Rows.push([
			mintId(X402_PAYMENT, i, createdAt),
			attempt.payment_intent_id,
			attempt.id,
			network,
			"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
			payer,
			nonce,
			resource.url,
			sha256(resource.url),
			resource.method,
			`x402_${sha256(`x402-pay-${i}`).slice(0, 24)}`,
			sha256(`req-${i}-${resource.url}`),
			status === "DELIVERED" || status === "SETTLING"
				? `0x${sha256(`x402-tx-${i}`).slice(0, 64)}`
				: null,
			status,
			sendStatus,
			claimedUntil,
			deliveredAt,
			keptAt,
			attempt.customer_id ?? customers[i % customers.length]?.id ?? null,
			agents[i % agents.length]?.id ?? null,
			policies[i % policies.length]?.id ?? null,
			iso(createdAt),
			iso(createdAt + 120_000),
		]);
	}
	await insertRows(
		"x402_payments",
		[
			"id",
			"payment_intent_id",
			"attempt_id",
			"network",
			"asset_id",
			"payer",
			"nonce",
			"resource_url",
			"resource_url_hash",
			"method",
			"payment_identifier",
			"request_fingerprint",
			"facilitator_transaction",
			"status",
			"send_status",
			"claimed_until",
			"delivered_at",
			"kept_at",
			"customer_id",
			"agent_identity_id",
			"authorization_policy_id",
			"created_at",
			"updated_at",
		],
		x402Rows,
	);

	// 2. operator_approvals (5 rows)
	const approvalSpecs = [
		{
			action: "refund.approve",
			objectType: "refund",
			objectId: refundsRes.rows[0]?.id ?? "ref_demo_01",
			status: "pending",
			kind: null,
			decidedBy: null,
			amount: 450_000,
			currency: "USD",
			reasons: ["amount_above_threshold", "new_destination"],
		},
		{
			action: "payout.release",
			objectType: "payout",
			objectId: payoutsRes.rows[0]?.id ?? "po_demo_01",
			status: "approved",
			kind: "second_actor",
			decidedBy: "ops_lead_clara",
			amount: 1_250_000,
			currency: "USD",
			reasons: ["high_value_payout"],
		},
		{
			action: "refund.approve",
			objectType: "refund",
			objectId: refundsRes.rows[1]?.id ?? "ref_demo_02",
			status: "approved",
			kind: "timed_self",
			decidedBy: "ops_analyst_liam",
			amount: 180_000,
			currency: "KES",
			reasons: ["screening_review"],
		},
		{
			action: "credit_note.issue",
			objectType: "credit_note",
			objectId: creditNotesRes.rows[0]?.id ?? "cn_demo_01",
			status: "canceled",
			kind: null,
			decidedBy: "ops_lead_clara",
			amount: 95_000,
			currency: "EUR",
			reasons: ["duplicate_request"],
		},
		{
			action: "payout.release",
			objectType: "payout",
			objectId: payoutsRes.rows[1]?.id ?? "po_demo_02",
			status: "pending",
			kind: null,
			decidedBy: null,
			amount: 820_000,
			currency: "USD",
			reasons: ["velocity_check"],
		},
	];
	const approvalRows = approvalSpecs.map((spec, i) => {
		const requestedAt = EPOCH - (5 - i) * DAY_MS;
		const decidedAt =
			spec.status === "pending" ? null : iso(requestedAt + 3 * HOUR_MS);
		return [
			mintId(OPERATOR_APPROVAL, i, requestedAt),
			spec.action,
			spec.objectType,
			spec.objectId,
			JSON.stringify(spec.reasons),
			JSON.stringify({ objectId: spec.objectId, amount: spec.amount }),
			spec.amount,
			spec.currency,
			spec.status,
			spec.kind,
			"ops_analyst_liam",
			iso(requestedAt),
			iso(requestedAt + DAY_MS),
			spec.decidedBy,
			decidedAt,
			spec.status === "approved" ? JSON.stringify({ applied: true }) : null,
			iso(requestedAt),
			decidedAt ?? iso(requestedAt),
		];
	});
	await insertRows(
		"operator_approvals",
		[
			"id",
			"action",
			"object_type",
			"object_id",
			"reasons",
			"payload",
			"amount",
			"currency",
			"status",
			"approval_kind",
			"requested_by",
			"requested_at",
			"self_approve_after",
			"decided_by",
			"decided_at",
			"result",
			"created_at",
			"updated_at",
		],
		approvalRows,
	);

	// 3. payment_receipt_allocations
	const allocationCount = Math.min(
		receiptsRes.rows.length,
		attempts.length,
		10,
	);
	const allocationRows: unknown[][] = [];
	for (let i = 0; i < allocationCount; i += 1) {
		const receipt = receiptsRes.rows[i];
		const attempt = attempts[i];
		const createdAt = EPOCH - (10 - i) * 8 * HOUR_MS;
		allocationRows.push([
			mintId(RECEIPT_ALLOCATION, i, createdAt),
			receipt.id,
			attempt.payment_intent_id,
			attempt.id,
			Math.max(100, Number(receipt.amount)),
			receipt.currency,
			iso(createdAt),
		]);
	}
	await insertRows(
		"payment_receipt_allocations",
		[
			"id",
			"receipt_id",
			"payment_intent_id",
			"attempt_id",
			"amount",
			"currency",
			"created_at",
		],
		allocationRows,
	);

	// 4. payment_reservation_groups & 5. payment_attempt_match_keys
	const groupSpecs = [
		{
			provider: "evm",
			network: "eip155:8453",
			account: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
			assetId: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
			stepAmount: "1000",
		},
		{
			provider: "tron",
			network: "tron:mainnet",
			account: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
			assetId: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
			stepAmount: "1000",
		},
		{
			provider: "evm",
			network: "eip155:1",
			account: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
			assetId: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
			stepAmount: "10000",
		},
	];
	const groupIds = groupSpecs.map((_, i) =>
		mintId(RESERVATION_GROUP, i, EPOCH - (20 - i) * DAY_MS),
	);
	await insertRows(
		"payment_reservation_groups",
		[
			"id",
			"provider",
			"network",
			"account",
			"asset_id",
			"step_amount",
			"created_at",
		],
		groupSpecs.map((spec, i) => [
			groupIds[i],
			spec.provider,
			spec.network,
			spec.account,
			spec.assetId,
			spec.stepAmount,
			iso(EPOCH - (20 - i) * DAY_MS),
		]),
	);

	const matchKeyRows: unknown[][] = [];
	for (let i = 0; i < Math.min(8, attempts.length); i += 1) {
		const spec = groupSpecs[i % groupSpecs.length];
		const createdAt = EPOCH - (8 - i) * 4 * HOUR_MS;
		const active = i >= 4;
		matchKeyRows.push([
			mintId(MATCH_KEY, i, createdAt),
			attempts[i].id,
			spec.provider,
			spec.network,
			`${spec.network}:${spec.account}:${100_000 + i * 1_000}`,
			groupIds[i % groupIds.length],
			String((i + 1) * 1000),
			active,
			active,
			active ? null : iso(createdAt + HOUR_MS),
			active ? null : iso(createdAt + 2 * HOUR_MS),
			iso(createdAt),
			iso(createdAt + HOUR_MS),
		]);
	}
	await insertRows(
		"payment_attempt_match_keys",
		[
			"id",
			"attempt_id",
			"provider",
			"network",
			"match_key",
			"group_id",
			"offset",
			"active",
			"reserved",
			"released_at",
			"quarantine_until",
			"created_at",
			"updated_at",
		],
		matchKeyRows,
	);

	// 6. price_currency_options
	const currencyOptionRows: unknown[][] = [];
	for (let i = 0; i < pricesRes.rows.length; i += 1) {
		const price = pricesRes.rows[i];
		const altCurrency = price.currency === "USD" ? "EUR" : "USD";
		const createdAt = EPOCH - (60 - i) * DAY_MS;
		currencyOptionRows.push([
			mintId(PRICE_CURRENCY_OPTION, i, createdAt),
			price.id,
			altCurrency,
			Math.max(100, Math.round(Number(price.unit_amount ?? "1000") / 10)),
			null,
			iso(createdAt),
			iso(createdAt),
		]);
	}
	await insertRows(
		"price_currency_options",
		[
			"id",
			"price_id",
			"currency",
			"unit_amount",
			"billing_threshold_amount_gte",
			"created_at",
			"updated_at",
		],
		currencyOptionRows,
	);

	// 7. price_tier_currency_options
	const tierOptionRows = tiersRes.rows.map((tier, i) => {
		const createdAt = EPOCH - (50 - i) * DAY_MS;
		return [
			mintId(PRICE_TIER_CURRENCY_OPTION, i, createdAt),
			Number(tier.id),
			"USD",
			Math.max(10, Math.round(Number(tier.unit_amount) / 10)),
			Math.max(0, Math.round(Number(tier.flat_amount) / 10)),
			iso(createdAt),
			iso(createdAt),
		];
	});
	await insertRows(
		"price_tier_currency_options",
		[
			"id",
			"price_tier_id",
			"currency",
			"unit_amount",
			"flat_amount",
			"created_at",
			"updated_at",
		],
		tierOptionRows,
	);

	// 8. customer_meter_credit_adjustments
	const adjustmentReasons = [
		"credit_expired",
		"benefit_grant_revoked",
		"benefit_grant_restored",
		"invoice_voided",
	] as const;
	const adjustmentRows = creditsRes.rows.map((credit, i) => {
		const createdAt = EPOCH - (4 - i) * DAY_MS;
		return [
			mintId(METER_CREDIT_ADJUSTMENT, i, createdAt),
			credit.customer_id,
			credit.meter_id,
			credit.id,
			i === 2 ? 500 : -250,
			i + 1,
			adjustmentReasons[i % adjustmentReasons.length],
			`adj_demo_${i + 1}`,
			iso(createdAt),
		];
	});
	await insertRows(
		"customer_meter_credit_adjustments",
		[
			"id",
			"customer_id",
			"meter_id",
			"customer_meter_credit_id",
			"amount",
			"balance_sequence",
			"reason",
			"idempotency_key",
			"created_at",
		],
		adjustmentRows,
	);

	// 9. payment_instance_state
	await insertRows(
		"payment_instance_state",
		["singleton", "mode", "set_at"],
		[[true, "test", iso(EPOCH - 30 * DAY_MS)]],
	);

	// 10. payout_limit_locks
	await insertRows(
		"payout_limit_locks",
		["currency", "updated_at"],
		[
			["KES", iso(EPOCH - 2 * HOUR_MS)],
			["USD", iso(EPOCH - HOUR_MS)],
			["EUR", iso(EPOCH - 30 * 60_000)],
		],
	);

	// 11. provider_network_accounts
	await insertRows(
		"provider_network_accounts",
		["provider", "network", "account", "accepted_at", "accepted_by"],
		[
			[
				"evm",
				"eip155:8453",
				"0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
				iso(EPOCH - 25 * DAY_MS),
				"ops_lead_clara",
			],
			[
				"tron",
				"tron:mainnet",
				"TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
				iso(EPOCH - 20 * DAY_MS),
				"ops_lead_clara",
			],
			["mpesa", "mpesa", "600987", iso(EPOCH - 45 * DAY_MS), "ops_lead_clara"],
		],
	);

	// 12. provider_network_health
	await insertRows(
		"provider_network_health",
		[
			"provider",
			"network",
			"status",
			"code",
			"hold_settlement",
			"checked_at",
			"healthy_since",
			"outage_started_at",
			"updated_at",
		],
		[
			[
				"evm",
				"eip155:8453",
				"healthy",
				null,
				false,
				iso(EPOCH - 5 * 60_000),
				iso(EPOCH - 14 * DAY_MS),
				null,
				iso(EPOCH - 5 * 60_000),
			],
			[
				"tron",
				"tron:mainnet",
				"healthy",
				null,
				false,
				iso(EPOCH - 5 * 60_000),
				iso(EPOCH - 9 * DAY_MS),
				null,
				iso(EPOCH - 5 * 60_000),
			],
			[
				"evm",
				"eip155:1",
				"unhealthy",
				"rpc_lag_exceeded",
				true,
				iso(EPOCH - 2 * 60_000),
				null,
				iso(EPOCH - 45 * 60_000),
				iso(EPOCH - 2 * 60_000),
			],
		],
	);

	// 13. provider_watch_cursors
	await insertRows(
		"provider_watch_cursors",
		[
			"id",
			"provider",
			"network",
			"account",
			"stream",
			"status",
			"position_order",
			"position_token",
			"created_at",
			"updated_at",
		],
		[
			[
				mintId(WATCH_CURSOR, 0, EPOCH - 15 * DAY_MS),
				"evm",
				"eip155:8453",
				"0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
				"erc20_transfers",
				"ACTIVE",
				"24891204",
				"block:24891204:log:18",
				iso(EPOCH - 15 * DAY_MS),
				iso(EPOCH - 60_000),
			],
			[
				mintId(WATCH_CURSOR, 1, EPOCH - 12 * DAY_MS),
				"tron",
				"tron:mainnet",
				"TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
				"trc20_transfers",
				"ACTIVE",
				"68104512",
				"block:68104512:tx:4",
				iso(EPOCH - 12 * DAY_MS),
				iso(EPOCH - 90_000),
			],
			[
				mintId(WATCH_CURSOR, 2, EPOCH - 10 * DAY_MS),
				"evm",
				"eip155:1",
				"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
				"erc20_transfers",
				"PAUSED",
				"21504880",
				"block:21504880:log:2",
				iso(EPOCH - 10 * DAY_MS),
				iso(EPOCH - 40 * 60_000),
			],
		],
	);

	// 14. reporting_values
	const reportingRows: unknown[][] = [];
	let rIdx = 0;
	for (const inv of invoicesRes.rows.slice(0, 4)) {
		const createdAt = EPOCH - (10 - rIdx) * DAY_MS;
		reportingRows.push([
			mintId(REPORTING_VALUE, rIdx++, createdAt),
			"invoice",
			inv.id,
			"USD",
			Math.max(100, Math.round(Number(inv.total) / 130)),
			"0.0077",
			"merchant-accounting-sync",
			"2026-01-04",
			iso(createdAt),
			iso(createdAt),
		]);
	}
	for (const att of attempts.slice(0, 3)) {
		const createdAt = EPOCH - (10 - rIdx) * DAY_MS;
		reportingRows.push([
			mintId(REPORTING_VALUE, rIdx++, createdAt),
			"payment_intent",
			att.payment_intent_id,
			"USD",
			Math.max(100, Math.round(Number(att.amount) / 130)),
			"0.0077",
			"merchant-accounting-sync",
			"2026-01-04",
			iso(createdAt),
			iso(createdAt),
		]);
	}
	for (const ref of refundsRes.rows.slice(0, 2)) {
		const createdAt = EPOCH - (10 - rIdx) * DAY_MS;
		reportingRows.push([
			mintId(REPORTING_VALUE, rIdx++, createdAt),
			"refund",
			ref.id,
			"USD",
			Math.max(100, Math.round(Number(ref.amount) / 130)),
			"0.0077",
			"merchant-accounting-sync",
			"2026-01-04",
			iso(createdAt),
			iso(createdAt),
		]);
	}
	await insertRows(
		"reporting_values",
		[
			"id",
			"object_type",
			"object_id",
			"currency",
			"amount",
			"rate",
			"source",
			"date",
			"created_at",
			"updated_at",
		],
		reportingRows,
	);

	// 15. vat_bad_debt_reliefs
	const reliefRows = invoicesRes.rows.slice(0, 2).map((inv, i) => {
		const createdAt = EPOCH - (3 - i) * DAY_MS;
		return [
			mintId(VAT_RELIEF, i, createdAt),
			inv.id,
			inv.currency,
			Math.max(100, Math.round(Number(inv.total) * 0.16)),
			"finance_lead_clara",
			"Bad debt VAT relief recorded after write-off period.",
			`vat_relief_demo_${i + 1}`,
			iso(createdAt),
			iso(createdAt),
		];
	});
	await insertRows(
		"vat_bad_debt_reliefs",
		[
			"id",
			"invoice_id",
			"currency",
			"amount",
			"actor",
			"note",
			"idempotency_key",
			"recorded_at",
			"created_at",
		],
		reliefRows,
	);

	// 16. Enrich featured customers (Hannah Ito & Sam Ortega) so single customer detail pages feel rich and full
	const featuredIds = [
		"01996aa4-a880-7004-880d-f763eb2a913e", // Hannah Ito
		"019b52ce-2400-7027-a501-8ae0a4a63d5a", // Sam Ortega
	];
	const [featuredCustomersRes, recurringPricesRes, maxLineRes] =
		await Promise.all([
			pool.query<{
				id: string;
				first_name: string;
				last_name: string;
				email: string;
				phone_number: string;
			}>(
				`select id, first_name, last_name, email, phone_number from customers where id = any($1::uuid[])`,
				[featuredIds],
			),
			pool.query<{
				id: string;
				unit_amount: string;
				currency: string;
				product_name: string;
			}>(
				`select p.id, p.unit_amount::text as unit_amount, p.currency, pr.name as product_name
				   from prices p
				   join products pr on pr.id = p.product_id
				  where p.type = 'RECURRING' and p.active and p.unit_amount is not null
				    and p.currency = 'KES' and p.billing_interval = 'MONTH' and p.billing_interval_count = 1
				    and p.model::text not in ('TIERED', 'VOLUME')
				  order by p.unit_amount asc, p.id
				  limit 4`,
			),
			pool.query<{ max_id: string }>(
				`select coalesce(max(id), 0)::text as max_id from invoice_line_items`,
			),
		]);

	const recurringPrices = recurringPricesRes.rows;
	let nextLineId = Number(maxLineRes.rows[0]?.max_id ?? "0") + 100;
	let subIdx = 0;
	let invIdx = 0;
	let pmIdx = 0;
	let balIdx = 0;

	const subRows: unknown[][] = [];
	const subItemRows: unknown[][] = [];
	const invRows: unknown[][] = [];
	const invLineRows: unknown[][] = [];
	const pmRows: unknown[][] = [];
	const balTxRows: unknown[][] = [];

	for (const cust of featuredCustomersRes.rows) {
		const fullName = `${cust.first_name} ${cust.last_name}`;
		const subSpecs = [
			{ priceIdx: 1, status: "ACTIVE", daysAgo: 75, cancelEnd: false },
			{ priceIdx: 2, status: "TRIALING", daysAgo: 12, cancelEnd: false },
			{ priceIdx: 0, status: "CANCELED", daysAgo: 140, cancelEnd: true },
		];
		for (const spec of subSpecs) {
			const price = recurringPrices[spec.priceIdx % recurringPrices.length];
			if (!price) continue;
			const createdAt = EPOCH - spec.daysAgo * DAY_MS;
			const periodStart = EPOCH - 14 * DAY_MS;
			const periodEnd = EPOCH + 16 * DAY_MS;
			const subId = mintId(FEATURED_SUB, subIdx, createdAt);
			const itemId = mintId(FEATURED_SUB_ITEM, subIdx, createdAt);
			subIdx += 1;

			subRows.push([
				subId,
				cust.id,
				spec.status,
				iso(periodStart),
				iso(periodEnd),
				spec.status === "TRIALING" ? iso(createdAt) : null,
				spec.status === "TRIALING" ? iso(EPOCH + 14 * DAY_MS) : null,
				spec.cancelEnd,
				spec.status === "CANCELED" ? iso(EPOCH - 30 * DAY_MS) : null,
				"SEND_INVOICE",
				price.currency,
				JSON.stringify({ seats: 1 }),
				iso(createdAt),
				iso(EPOCH - 2 * DAY_MS),
				"UTC",
			]);
			subItemRows.push([
				itemId,
				subId,
				price.id,
				1,
				JSON.stringify({}),
				iso(createdAt),
				iso(createdAt),
			]);
		}

		// Add 4 extra invoices per featured customer
		const invSpecs = [
			{
				status: "PAID",
				daysAgo: 45,
				amount: 450_000,
				desc: "Growth Plan · Monthly",
			},
			{
				status: "PAID",
				daysAgo: 15,
				amount: 450_000,
				desc: "Growth Plan · Monthly",
			},
			{
				status: "OPEN",
				daysAgo: 3,
				amount: 850_000,
				desc: "Scale Plan · Upgrade",
			},
			{
				status: "DRAFT",
				daysAgo: 1,
				amount: 250_000,
				desc: "Priority Support · Add-on",
			},
		];
		for (const spec of invSpecs) {
			const createdAt = EPOCH - spec.daysAgo * DAY_MS;
			const invId = mintId(FEATURED_INVOICE, invIdx, createdAt);
			const num = `INV-${1120 + invIdx}`;
			invIdx += 1;
			const paid = spec.status === "PAID" ? spec.amount : 0;
			const due = spec.amount - paid;
			invRows.push([
				invId,
				num,
				cust.id,
				spec.status,
				spec.amount,
				0,
				0,
				spec.amount,
				paid,
				due,
				"KES",
				iso(createdAt - 30 * DAY_MS),
				iso(createdAt),
				iso(createdAt + 7 * DAY_MS),
				"SEND_INVOICE",
				fullName,
				cust.email,
				cust.phone_number,
				spec.desc,
				spec.status !== "DRAFT" ? iso(createdAt) : null,
				spec.status === "PAID" ? iso(createdAt + HOUR_MS) : null,
				iso(createdAt),
				iso(createdAt + HOUR_MS),
			]);
			invLineRows.push([
				nextLineId++,
				invId,
				spec.desc,
				1,
				spec.amount,
				spec.amount,
				0,
				0,
				"KES",
				iso(createdAt),
			]);
		}

		// Add 2 extra payment methods per featured customer
		const pmSpecs = [
			{
				provider: "stripe",
				payerType: "card",
				identifier: "Visa •••• 4242",
				daysAgo: 60,
			},
			{
				provider: "evm",
				payerType: "wallet",
				identifier: "0x71C7...8976F",
				daysAgo: 20,
			},
		];
		for (const spec of pmSpecs) {
			const createdAt = EPOCH - spec.daysAgo * DAY_MS;
			pmRows.push([
				mintId(FEATURED_PM, pmIdx++, createdAt),
				cust.id,
				spec.provider,
				spec.payerType,
				spec.identifier,
				sha256(`${cust.id}:${spec.identifier}`),
				false,
				iso(EPOCH - 3 * DAY_MS),
				JSON.stringify({ label: spec.identifier }),
				false,
				iso(createdAt),
				iso(createdAt),
			]);
		}

		// Ensure customer has balance + 4 balance transactions
		await pool.query(
			`insert into "customer_balances" ("customer_id", "currency", "balance", "updated_at")
			 values ($1, 'KES', 125000, $2)
			 on conflict ("customer_id", "currency") do update set "balance" = 125000, "updated_at" = $2`,
			[cust.id, iso(EPOCH - 2 * HOUR_MS)],
		);
		const balSpecs = [
			{
				amount: 250_000,
				ending: 250_000,
				type: "ADJUSTMENT",
				desc: "Prepaid credit top-up",
				daysAgo: 30,
			},
			{
				amount: -100_000,
				ending: 150_000,
				type: "INVOICE_APPLIED",
				desc: "Applied to monthly invoice",
				daysAgo: 20,
			},
			{
				amount: 50_000,
				ending: 200_000,
				type: "PRORATION_CREDIT",
				desc: "Mid-cycle plan proration credit",
				daysAgo: 10,
			},
			{
				amount: -75_000,
				ending: 125_000,
				type: "INVOICE_APPLIED",
				desc: "Applied to renewal invoice",
				daysAgo: 4,
			},
		];
		for (const spec of balSpecs) {
			const createdAt = EPOCH - spec.daysAgo * DAY_MS;
			balTxRows.push([
				mintId(FEATURED_BAL_TX, balIdx++, createdAt),
				cust.id,
				spec.amount,
				spec.ending,
				spec.type,
				"KES",
				spec.desc,
				JSON.stringify({}),
				`bal_featured_${balIdx}`,
				iso(createdAt),
			]);
		}
	}

	if (subRows.length > 0) {
		await insertRows(
			"subscriptions",
			[
				"id",
				"customer_id",
				"status",
				"current_period_start",
				"current_period_end",
				"trial_start",
				"trial_end",
				"cancel_at_period_end",
				"canceled_at",
				"collection_method",
				"currency",
				"metadata",
				"created_at",
				"updated_at",
				"billing_time_zone",
			],
			subRows,
		);
	}
	if (subItemRows.length > 0) {
		await insertRows(
			"subscription_items",
			[
				"id",
				"subscription_id",
				"price_id",
				"quantity",
				"metadata",
				"created_at",
				"updated_at",
			],
			subItemRows,
		);
	}
	if (invRows.length > 0) {
		await insertRows(
			"invoices",
			[
				"id",
				"number",
				"customer_id",
				"status",
				"subtotal",
				"tax",
				"discount",
				"total",
				"amount_paid",
				"amount_due",
				"currency",
				"period_start",
				"period_end",
				"due_date",
				"collection_method",
				"customer_name",
				"customer_email",
				"customer_phone",
				"description",
				"finalized_at",
				"paid_at",
				"created_at",
				"updated_at",
			],
			invRows,
		);
	}
	if (invLineRows.length > 0) {
		await insertRows(
			"invoice_line_items",
			[
				"id",
				"invoice_id",
				"description",
				"quantity",
				"unit_amount",
				"amount",
				"discount_amount",
				"tax_amount",
				"currency",
				"created_at",
			],
			invLineRows,
		);
	}
	if (pmRows.length > 0) {
		await insertRows(
			"payment_methods",
			[
				"id",
				"customer_id",
				"payment_provider",
				"payer_type",
				"payer_identifier",
				"payer_hash",
				"is_default",
				"last_used_at",
				"metadata",
				"deleted",
				"created_at",
				"updated_at",
			],
			pmRows,
		);
	}
	if (balTxRows.length > 0) {
		await insertRows(
			"customer_balance_transactions",
			[
				"id",
				"customer_id",
				"amount",
				"ending_balance",
				"type",
				"currency",
				"description",
				"metadata",
				"idempotency_key",
				"created_at",
			],
			balTxRows,
		);
	}
};
