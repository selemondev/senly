import { createHash } from "node:crypto";

import type { ExtraSeedContext } from "./seed-extra";
import {
	fixtureEndpointSecret,
	resolveSigningSecret,
	sealWithInstanceSecret,
} from "./signing";

export const SEEDED_OPS_TABLES = [
	"test_clocks",
	"email_deliveries",
	"payouts",
	"ledger_findings",
	"limit_usage_counters",
	"limit_usage_changes",
	"revenue_recognition_slices",
	"plugin_hook_deliveries",
	"discount_codes",
	"payment_links",
	"customer_portal_sessions",
	"benefit_portal_sessions",
	"entitlement_overrides",
	"invoice_number_sequences",
	"usage_alerts",
	"meter_usage_rollups",
	"provider_callbacks",
	"credit_notes",
];

const EPOCH = Date.UTC(2026, 0, 5, 9, 0, 0);
const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const TEST_CLOCK = 140;
const EMAIL_DELIVERY = 141;
const PAYOUT = 142;
const PAYOUT_LEDGER_GROUP = 143;
const PAYOUT_LEDGER = 144;
const BALANCE_TRANSACTION = 145;
const LEDGER_FINDING = 146;
const LIMIT_COUNTER = 147;
const LIMIT_CHANGE = 148;
const RECOGNITION_SLICE = 149;
const RECOGNITION_LEDGER_GROUP = 150;
const RECOGNITION_LEDGER = 151;
const HOOK_DELIVERY = 152;
const DISCOUNT_CODE = 153;
const PAYMENT_LINK = 154;
const CUSTOMER_PORTAL_SESSION = 155;
const BENEFIT_PORTAL_SESSION = 156;
const ENTITLEMENT_OVERRIDE = 157;
const INVOICE_SEQUENCE = 158;
const USAGE_ALERT = 159;
const USAGE_ROLLUP = 160;
const PROVIDER_CALLBACK = 161;
const CREDIT_NOTE = 162;
const CREDIT_NOTE_LEDGER_GROUP = 163;
const CREDIT_NOTE_LEDGER = 164;
const RECONCILED_BALANCE_TRANSACTION = 165;
const RECONCILED_LEDGER_GROUP = 166;
const RECONCILED_LEDGER = 167;
const DELETED_CUSTOMER_INTENT = 168;
const DELETED_CUSTOMER_ATTEMPT = 169;

let ctx: ExtraSeedContext;

const iso = (ms: number) => new Date(ms).toISOString();
const toMs = (value: Date | string | number) => new Date(value).getTime();
const unix = (ms: number) => Math.floor(ms / SECOND_MS);
const sha256 = (text: string) =>
	createHash("sha256").update(text).digest("hex");
const token = (seed: string, length: number) =>
	createHash("sha512")
		.update(seed)
		.digest("base64url")
		.replace(/[^A-Za-z0-9]/g, "")
		.slice(0, length);
const upperToken = (seed: string, length: number) =>
	token(seed, length + 8)
		.toUpperCase()
		.slice(0, length);

const query = async <Row extends object>(
	text: string,
	values?: unknown[],
): Promise<Row[]> =>
	// SAFETY: every call site names the row shape of its own select list.
	(await ctx.pool.query(text, values)).rows as Row[];

interface CustomerRow {
	id: string;
	first_name: string;
	last_name: string | null;
	email: string;
	phone_number: string | null;
	created_at: Date;
}

const providerPhone = (customer: CustomerRow) =>
	(customer.phone_number ?? "+254700000000").replace(/^\+/, "");

const pick = <Item>(items: readonly Item[], index: number, label: string) => {
	const item = items[index];
	if (item === undefined) {
		throw new Error(`studio fixture: ${label} ${index} is missing`);
	}
	return item;
};

const insertLedger = async (rows: unknown[][]): Promise<void> =>
	ctx.insertRows(
		"ledger_entries",
		[
			"id",
			"entry_group_id",
			"account",
			"direction",
			"amount",
			"currency",
			"source_type",
			"source_id",
			"transaction_id",
			"description",
			"created_at",
			"provider",
		],
		rows,
	);

type LedgerPost = {
	family: number;
	groupFamily: number;
	groupIndex: number;
	at: number;
	sourceType: string;
	sourceId: string;
	description: string;
	legs: { account: string; direction: "DEBIT" | "CREDIT"; amount: number }[];
};

const ledgerRowsFor = (posts: LedgerPost[]): unknown[][] => {
	const rows: unknown[][] = [];
	for (const post of posts) {
		const groupId = ctx.mintId(post.groupFamily, post.groupIndex, post.at);
		for (const leg of post.legs) {
			rows.push([
				ctx.mintId(post.family, rows.length, post.at),
				groupId,
				leg.account,
				leg.direction,
				leg.amount,
				"KES",
				post.sourceType,
				post.sourceId,
				null,
				post.description,
				iso(post.at),
				leg.account.startsWith("PROVIDER_") ? "DARAJA" : null,
			]);
		}
	}
	return rows;
};

interface PayoutSpec {
	status: "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "CANCELED";
	amount: number;
	fromBalance: boolean;
	customer: "wallet" | "balance";
	customerIndex: number;
	at: number;
	description: string;
	fee?: number;
	acknowledged?: boolean;
	reconciliation?: "result_not_received" | "result_unapplied";
	failure?: { code: string; message: string; resultCode: number; desc: string };
}

const FUNDINGS = [
	{ customerIndex: 5, amount: 600_000, at: EPOCH - 30 * DAY_MS },
	{ customerIndex: 11, amount: 200_000, at: EPOCH - 20 * DAY_MS },
	{ customerIndex: 17, amount: 75_000, at: EPOCH - 12 * DAY_MS },
];

const PAYOUTS: PayoutSpec[] = [
	{
		status: "SUCCEEDED",
		amount: 250_000,
		fromBalance: false,
		customer: "wallet",
		customerIndex: 2,
		at: EPOCH - 21 * DAY_MS,
		description: "Vendor settlement for November deliveries",
		fee: 3_300,
	},
	{
		status: "SUCCEEDED",
		amount: 80_000,
		fromBalance: false,
		customer: "wallet",
		customerIndex: 7,
		at: EPOCH - 14 * DAY_MS,
		description: "Affiliate commission, week 49",
		fee: 2_300,
	},
	{
		status: "SUCCEEDED",
		amount: 100_000,
		fromBalance: true,
		customer: "balance",
		customerIndex: 5,
		at: EPOCH - 9 * DAY_MS,
		description: "Cash-out of account balance",
		fee: 3_300,
	},
	{
		status: "FAILED",
		amount: 60_000,
		fromBalance: false,
		customer: "wallet",
		customerIndex: 13,
		at: EPOCH - 6 * DAY_MS,
		description: "Deposit return",
		failure: {
			code: "provider_declined",
			message: "The initiator information is invalid.",
			resultCode: 2001,
			desc: "The initiator information is invalid.",
		},
	},
	{
		status: "FAILED",
		amount: 30_000,
		fromBalance: true,
		customer: "balance",
		customerIndex: 5,
		at: EPOCH - 7 * DAY_MS,
		description: "Cash-out of account balance",
		failure: {
			code: "provider_declined",
			message: "The receiver's M-PESA account is not active.",
			resultCode: 2040,
			desc: "Receiver party is not registered or active",
		},
	},
	{
		status: "CANCELED",
		amount: 45_000,
		fromBalance: false,
		customer: "wallet",
		customerIndex: 19,
		at: EPOCH - 4 * DAY_MS,
		description: "Duplicate partner payment",
	},
	{
		status: "CANCELED",
		amount: 25_000,
		fromBalance: true,
		customer: "balance",
		customerIndex: 17,
		at: EPOCH - 3 * DAY_MS,
		description: "Cash-out entered in error",
	},
	{
		status: "PENDING",
		amount: 120_000,
		fromBalance: false,
		customer: "wallet",
		customerIndex: 2,
		at: EPOCH - 2 * HOUR_MS,
		description: "Vendor settlement for December deliveries",
	},
	{
		status: "PENDING",
		amount: 50_000,
		fromBalance: true,
		customer: "balance",
		customerIndex: 5,
		at: EPOCH - HOUR_MS,
		description: "Cash-out of account balance",
	},
	{
		status: "PROCESSING",
		amount: 70_000,
		fromBalance: false,
		customer: "wallet",
		customerIndex: 7,
		at: EPOCH - 12 * MINUTE_MS,
		description: "Affiliate commission, week 1",
		acknowledged: true,
	},
	{
		status: "PROCESSING",
		amount: 80_000,
		fromBalance: true,
		customer: "balance",
		customerIndex: 11,
		at: EPOCH - DAY_MS,
		description: "Cash-out of account balance",
		acknowledged: true,
		reconciliation: "result_not_received",
	},
	{
		status: "PROCESSING",
		amount: 95_000,
		fromBalance: false,
		customer: "wallet",
		customerIndex: 13,
		at: EPOCH - 2 * DAY_MS,
		description: "Deposit return",
		acknowledged: true,
		reconciliation: "result_unapplied",
	},
];

const seedPayoutsAndBalances = async (live: CustomerRow[]) => {
	const balanceRows: unknown[][] = [];
	const ledgerPosts: LedgerPost[] = [];
	const balances = new Map<string, number>();
	const timeline: {
		at: number;
		customerId: string;
		amount: number;
		type: string;
		description: string;
		payoutId: string | null;
		key: string;
	}[] = [];

	const fundingPosts: LedgerPost[] = [];
	for (let f = 0; f < FUNDINGS.length; f += 1) {
		const funding = FUNDINGS[f];
		const customer = pick(live, funding.customerIndex, "customer");
		timeline.push({
			at: funding.at,
			customerId: customer.id,
			amount: funding.amount,
			type: "ADJUSTMENT",
			description: "Settlement float credited to the account balance",
			payoutId: null,
			key: `funding:${f}`,
		});
	}

	const payoutRows: unknown[][] = [];
	const payoutIds: string[] = [];
	for (let i = 0; i < PAYOUTS.length; i += 1) {
		const spec = PAYOUTS[i];
		const customer = pick(live, spec.customerIndex, "customer");
		const id = ctx.mintId(PAYOUT, i, spec.at);
		payoutIds.push(id);
		const phone = providerPhone(customer);
		const originator = `${upperToken(`${id}:o`, 8)}-${upperToken(`${id}:p`, 4)}-${i + 1}`;
		const conversationId =
			spec.status === "SUCCEEDED" ||
			spec.status === "FAILED" ||
			spec.acknowledged === true
				? `AG_${new Date(spec.at).toISOString().slice(0, 10).replace(/-/g, "")}_${upperToken(`${id}:c`, 20)}`
				: null;
		const providerReference =
			spec.status === "SUCCEEDED" ? `SLP${upperToken(`${id}:r`, 7)}` : null;
		const resultAt = spec.at + 90 * SECOND_MS;
		const succeededAt = spec.status === "SUCCEEDED" ? resultAt : null;
		const failedAt = spec.status === "FAILED" ? resultAt : null;
		const canceledAt =
			spec.status === "CANCELED" ? spec.at + 20 * MINUTE_MS : null;
		const updatedAt =
			succeededAt ?? failedAt ?? canceledAt ?? spec.at + 2 * SECOND_MS;

		const providerMetadata: Record<string, unknown> = {};
		if (conversationId !== null) {
			providerMetadata.payout_requested_at = spec.at + SECOND_MS;
			providerMetadata.payout_attempts = 1;
		}
		if (spec.status === "SUCCEEDED") {
			Object.assign(providerMetadata, {
				result_code: 0,
				result_desc: "The service request is processed successfully.",
				transaction_id: providerReference,
				transaction_completed_time: new Date(resultAt)
					.toISOString()
					.slice(0, 19)
					.replace(/[-T:]/g, ""),
				receiver_party_public_name:
					`${phone} - ${customer.first_name} ${customer.last_name ?? ""}`.trim(),
			});
		}
		if (spec.reconciliation === "result_not_received") {
			providerMetadata.reconciliation = {
				pending: true,
				reason: "payout_result_not_received",
				last_reconcile_attempt_at_ms: EPOCH - 6 * HOUR_MS,
				status_query_initiated: true,
			};
		}
		if (spec.reconciliation === "result_unapplied") {
			providerMetadata.exhausted_result_event_id = ctx.mintId(
				PAYOUT_LEDGER_GROUP,
				100 + i,
				spec.at + 5 * MINUTE_MS,
			);
			providerMetadata.reconciliation = {
				pending: true,
				reason: "payout_result_unapplied",
				flagged_at_ms: EPOCH - 30 * HOUR_MS,
			};
		}
		const lastError =
			spec.failure !== undefined
				? {
						code: spec.failure.code,
						message: spec.failure.message,
						provider: {
							resultCode: spec.failure.resultCode,
							resultDesc: spec.failure.desc,
						},
					}
				: spec.reconciliation === "result_unapplied"
					? {
							code: "payout_result_unapplied",
							message:
								"M-PESA reported a result Senly could not apply to this payout.",
							provider: { resultCode: 0, resultDesc: "Result not applied" },
						}
					: null;

		payoutRows.push([
			id,
			customer.id,
			spec.amount,
			spec.fromBalance,
			"KES",
			spec.status,
			"DARAJA",
			phone,
			spec.status === "SUCCEEDED"
				? `${phone} - ${customer.first_name} ${customer.last_name ?? ""}`.trim()
				: null,
			originator,
			conversationId,
			providerReference,
			spec.fee ?? null,
			JSON.stringify(providerMetadata),
			`studio-fixture-payout-${i + 1}`,
			lastError === null ? null : JSON.stringify(lastError),
			spec.description,
			JSON.stringify({
				batch: `settlement-${i % 4}`,
				requested_by: "finance-ops",
			}),
			succeededAt === null ? null : iso(succeededAt),
			failedAt === null ? null : iso(failedAt),
			canceledAt === null ? null : iso(canceledAt),
			iso(spec.at),
			iso(updatedAt),
		]);

		if (spec.fromBalance) {
			timeline.push({
				at: spec.at,
				customerId: customer.id,
				amount: -spec.amount,
				type: "PAYOUT",
				description: "Reserved for a payout",
				payoutId: id,
				key: `payout:${i}`,
			});
			if (spec.status === "FAILED" || spec.status === "CANCELED") {
				timeline.push({
					at: failedAt ?? canceledAt ?? spec.at,
					customerId: customer.id,
					amount: spec.amount,
					type: "PAYOUT_RETURNED",
					description:
						spec.status === "FAILED"
							? "Returned after the payout failed"
							: "Returned after the payout was canceled",
					payoutId: id,
					key: `payout-returned:${i}`,
				});
			}
		}

		if (spec.status === "SUCCEEDED") {
			const legs: LedgerPost["legs"] = [];
			if (spec.fromBalance) {
				legs.push({
					account: "CUSTOMER_BALANCE",
					direction: "DEBIT",
					amount: spec.amount,
				});
			} else {
				legs.push({
					account: "PAYOUTS_PAYABLE",
					direction: "DEBIT",
					amount: spec.amount,
				});
			}
			legs.push({
				account: "PROVIDER_PAYOUT_FLOAT",
				direction: "CREDIT",
				amount: spec.amount,
			});
			ledgerPosts.push({
				family: PAYOUT_LEDGER,
				groupFamily: PAYOUT_LEDGER_GROUP,
				groupIndex: ledgerPosts.length,
				at: resultAt,
				sourceType: "payout",
				sourceId: id,
				description: "M-PESA B2C payout sent to the customer",
				legs,
			});
			ledgerPosts.push({
				family: PAYOUT_LEDGER,
				groupFamily: PAYOUT_LEDGER_GROUP,
				groupIndex: ledgerPosts.length,
				at: resultAt,
				sourceType: "payout_fee",
				sourceId: id,
				description: "M-PESA B2C charge for a payout",
				legs: [
					{
						account: "PROVIDER_FEES",
						direction: "DEBIT",
						amount: spec.fee ?? 0,
					},
					{
						account: "PROVIDER_PAYOUT_FLOAT",
						direction: "CREDIT",
						amount: spec.fee ?? 0,
					},
				],
			});
		}
	}

	timeline.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
	const balanceIds = new Map<string, string>();
	for (let t = 0; t < timeline.length; t += 1) {
		const entry = timeline[t];
		const next = (balances.get(entry.customerId) ?? 0) + entry.amount;
		balances.set(entry.customerId, next);
		const id = ctx.mintId(BALANCE_TRANSACTION, t, entry.at);
		balanceIds.set(entry.key, id);
		balanceRows.push([
			id,
			entry.customerId,
			entry.amount,
			next,
			entry.type,
			"KES",
			entry.description,
			JSON.stringify({}),
			null,
			entry.payoutId,
			iso(entry.at),
		]);
		if (entry.key.startsWith("funding:")) {
			fundingPosts.push({
				family: PAYOUT_LEDGER,
				groupFamily: PAYOUT_LEDGER_GROUP,
				groupIndex: 50 + fundingPosts.length,
				at: entry.at,
				sourceType: "customer_balance_transaction",
				sourceId: id,
				description: "Settlement float credited to the account balance",
				legs: [
					{ account: "REVENUE", direction: "DEBIT", amount: entry.amount },
					{
						account: "CUSTOMER_BALANCE",
						direction: "CREDIT",
						amount: entry.amount,
					},
				],
			});
		}
	}

	await ctx.insertRows(
		"payouts",
		[
			"id",
			"customer_id",
			"amount",
			"from_balance",
			"currency",
			"status",
			"provider",
			"recipient_identifier",
			"receiver_party_public_name",
			"originator_conversation_id",
			"conversation_id",
			"provider_reference",
			"fee",
			"provider_metadata",
			"idempotency_key",
			"last_error",
			"description",
			"metadata",
			"succeeded_at",
			"failed_at",
			"canceled_at",
			"created_at",
			"updated_at",
		],
		payoutRows,
	);
	await ctx.insertRows(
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
			"payout_id",
			"created_at",
		],
		balanceRows,
	);
	await insertLedger(ledgerRowsFor([...fundingPosts, ...ledgerPosts]));
	for (const [customerId, ending] of balances) {
		const existing = await query<{ balance: string }>(
			`select balance from customers where id = $1`,
			[customerId],
		);
		if (Number(existing[0]?.balance ?? 0) !== 0) {
			throw new Error(
				`studio fixture: customer ${customerId} already has a balance`,
			);
		}
		await ctx.pool.query(`update customers set balance = $2 where id = $1`, [
			customerId,
			ending,
		]);
	}
};

const seedTestClocks = async (live: CustomerRow[]) => {
	const specs = [
		{
			name: "Renewal walkthrough",
			status: "READY",
			frozen: EPOCH + 3 * DAY_MS,
			target: null,
			failure: null,
			queue: [
				{ kind: "payment", outcome: "success" },
				{ kind: "payment", outcome: "insufficient_funds" },
				{ kind: "payout", outcome: "success" },
			],
			simulated: {
				SLCLK3FQ1A: { outcome: "success", pushed_at: unix(EPOCH - 2 * DAY_MS) },
				SLCLK3FQ2B: {
					outcome: "insufficient_funds",
					pushed_at: unix(EPOCH - DAY_MS),
				},
			},
			deletedAt: null,
			createdAt: EPOCH - 6 * DAY_MS,
			customerIndexes: [28, 29],
		},
		{
			name: "Dunning rehearsal",
			status: "ADVANCING",
			frozen: EPOCH - 10 * DAY_MS,
			target: EPOCH + 35 * DAY_MS,
			failure: null,
			queue: [{ kind: "payment", outcome: "no_response" }],
			simulated: {},
			deletedAt: null,
			createdAt: EPOCH - 4 * DAY_MS,
			customerIndexes: [30],
		},
		{
			name: "Trial expiry check",
			status: "FAILED",
			frozen: EPOCH + DAY_MS,
			target: null,
			failure: {
				code: "test_clock_advance_failed",
				message: "The advance stopped while renewing a subscription.",
				context: { phase: "renewal", attempts: 3 },
			},
			queue: [],
			simulated: {},
			deletedAt: null,
			createdAt: EPOCH - 3 * DAY_MS,
			customerIndexes: [31],
		},
		{
			name: "Retired sandbox clock",
			status: "READY",
			frozen: EPOCH - 40 * DAY_MS,
			target: null,
			failure: null,
			queue: [],
			simulated: {},
			deletedAt: EPOCH - 20 * DAY_MS,
			createdAt: EPOCH - 45 * DAY_MS,
			customerIndexes: [],
		},
	];
	const ids: string[] = [];
	const rows: unknown[][] = [];
	for (let i = 0; i < specs.length; i += 1) {
		const spec = specs[i];
		const id = ctx.mintId(TEST_CLOCK, i, spec.createdAt);
		ids.push(id);
		rows.push([
			id,
			spec.name,
			iso(spec.frozen),
			spec.status,
			spec.target === null ? null : iso(spec.target),
			spec.failure === null ? null : JSON.stringify(spec.failure),
			JSON.stringify(spec.queue),
			JSON.stringify(spec.simulated),
			spec.deletedAt === null ? null : iso(spec.deletedAt),
			iso(spec.createdAt),
			iso(spec.deletedAt ?? spec.createdAt + HOUR_MS),
		]);
	}
	await ctx.insertRows(
		"test_clocks",
		[
			"id",
			"name",
			"frozen_time",
			"status",
			"advance_target",
			"failure",
			"outcome_queue",
			"simulated_results",
			"deleted_at",
			"created_at",
			"updated_at",
		],
		rows,
	);
	for (let i = 0; i < specs.length; i += 1) {
		for (const index of specs[i].customerIndexes) {
			const customer = pick(live, index, "customer");
			await ctx.pool.query(
				`update customers set test_clock_id = $2 where id = $1`,
				[customer.id, ids[i]],
			);
			await ctx.pool.query(
				`update subscriptions set test_clock_id = $2 where customer_id = $1`,
				[customer.id, ids[i]],
			);
		}
	}
	return { ids, specs };
};

interface InvoiceRow {
	id: string;
	number: string;
	customer_id: string;
	subscription_id: string | null;
	total: string;
	amount_due: string;
	amount_paid: string;
	status: string;
	paid_at: Date | null;
	created_at: Date;
}

const seedEmailDeliveries = async (
	live: CustomerRow[],
	clocks: { ids: string[] },
	invoices: InvoiceRow[],
) => {
	const rows: unknown[][] = [];
	const add = (
		customer: CustomerRow,
		type: string,
		at: number,
		outcome:
			| { kind: "sent" }
			| { kind: "failed"; error: string }
			| { kind: "held"; clockId: string; clockTime: number },
		data: Record<string, unknown> | null,
	) => {
		const id = ctx.mintId(EMAIL_DELIVERY, rows.length, at);
		rows.push([
			id,
			customer.id,
			type,
			customer.email,
			outcome.kind === "held" ? null : "studio-fixture",
			outcome.kind === "sent" ? `msg_${token(`${id}:m`, 18)}` : null,
			outcome.kind,
			outcome.kind === "failed" ? outcome.error : null,
			outcome.kind === "held" ? outcome.clockId : null,
			data === null ? null : JSON.stringify(data),
			outcome.kind === "held" ? iso(outcome.clockTime) : null,
			iso(at),
		]);
	};

	const paid = invoices.filter((invoice) => invoice.status === "PAID");
	const customerOf = (customerId: string) =>
		live.find((customer) => customer.id === customerId);
	let sentSeed = 0;
	for (const invoice of paid.slice(-6)) {
		const customer = customerOf(invoice.customer_id);
		if (customer === undefined) continue;
		add(
			customer,
			"invoice.paid",
			toMs(invoice.paid_at ?? invoice.created_at) + 30 * SECOND_MS,
			{ kind: "sent" },
			null,
		);
		sentSeed += 1;
	}
	const open = invoices.filter((invoice) => invoice.status === "OPEN");
	for (const invoice of open.slice(0, 3)) {
		const customer = customerOf(invoice.customer_id);
		if (customer === undefined) continue;
		add(
			customer,
			"invoice.payment_failed",
			toMs(invoice.created_at) + 2 * HOUR_MS,
			{
				kind: "failed",
				error:
					sentSeed % 2 === 0
						? "Resend API error 422: the recipient address is not valid"
						: "connect ETIMEDOUT 76.76.21.21:443",
			},
			null,
		);
		sentSeed += 1;
	}
	add(
		pick(live, 0, "customer"),
		"benefits.ready",
		EPOCH - 3 * DAY_MS,
		{ kind: "sent" },
		null,
	);
	add(
		pick(live, 1, "customer"),
		"subscription.canceled",
		EPOCH - 5 * DAY_MS,
		{
			kind: "failed",
			error: "Email adapter rejected the message: mailbox full",
		},
		null,
	);

	const clockA = pick(clocks.ids, 0, "test clock");
	const clockB = pick(clocks.ids, 1, "test clock");
	const heldCustomers = [
		{ customer: pick(live, 28, "customer"), clockId: clockA, day: 3 },
		{ customer: pick(live, 29, "customer"), clockId: clockA, day: 4 },
		{ customer: pick(live, 30, "customer"), clockId: clockB, day: 12 },
	];
	for (const held of heldCustomers) {
		const subs = await query<{ id: string }>(
			`select id from subscriptions where customer_id = $1 order by created_at limit 1`,
			[held.customer.id],
		);
		const subscriptionId = subs[0] === undefined ? null : `sub_${subs[0].id}`;
		const clockTime = EPOCH + held.day * DAY_MS;
		add(
			held.customer,
			"invoice.upcoming",
			EPOCH - HOUR_MS,
			{ kind: "held", clockId: held.clockId, clockTime },
			{
				subscription_id: subscriptionId,
				amount_due: 150_000,
				renews_at: unix(clockTime),
				time_zone: "Africa/Nairobi",
			},
		);
	}
	add(
		pick(live, 30, "customer"),
		"subscription.trial_ending",
		EPOCH - 30 * MINUTE_MS,
		{ kind: "held", clockId: clockB, clockTime: EPOCH + 2 * DAY_MS },
		{
			subscription_id: null,
			trial_end: unix(EPOCH + 2 * DAY_MS),
			charges_automatically: true,
			amount_due: 150_000,
			time_zone: "Africa/Nairobi",
		},
	);

	await ctx.insertRows(
		"email_deliveries",
		[
			"id",
			"customer_id",
			"type",
			"recipient",
			"provider",
			"provider_message_id",
			"status",
			"error",
			"test_clock_id",
			"data",
			"clock_time",
			"created_at",
		],
		rows,
	);
};

const seedLedgerFindings = async (invoices: InvoiceRow[]) => {
	const groups = await query<{ entry_group_id: string }>(
		`select entry_group_id from ledger_entries
		where source_type = 'payment_intent' order by created_at, id limit 40`,
	);
	const failedIntents = await query<{ id: string; status: string }>(
		`select id, status from payment_intents where status in ('FAILED', 'CANCELED')
		order by created_at, id limit 6`,
	);
	const grantTuples = await query<{
		customer_id: string;
		benefit_id: string;
		payment_intent_id: string;
	}>(
		`select customer_id, benefit_id, payment_intent_id from benefit_grants
		where status = 'GRANTED' and payment_intent_id is not null order by created_at, id limit 4`,
	);
	const customerBalance = await query<{ total: string }>(
		`select coalesce(sum(balance), 0) as total from customers`,
	);
	const posted = await query<{ posted: string }>(
		`select coalesce(sum(case direction when 'CREDIT' then amount else -amount end), 0) as posted
		from ledger_entries where account = 'CUSTOMER_BALANCE'`,
	);
	const reserved = await query<{ total: string }>(
		`select coalesce(sum(amount), 0) as total from payouts
		where from_balance and status in ('PENDING', 'PROCESSING')`,
	);
	const invoice = pick(
		invoices.filter((row) => row.status === "PAID"),
		4,
		"paid invoice",
	);
	const group = pick(groups, 6, "ledger group");
	const grant = pick(grantTuples, 0, "benefit grant");
	const failed = pick(failedIntents, 0, "failed payment intent");
	const canceled = pick(failedIntents, 3, "canceled payment intent");

	const identity = (evidence: Record<string, unknown>) =>
		["entryGroupId", "paymentIntentId", "providerEventId", "check"].map(
			(field) => String(evidence[field] ?? ""),
		);
	const key = (
		invariant: string,
		detail: string,
		evidence: Record<string, unknown>,
	) =>
		`${invariant}:${sha256(JSON.stringify([invariant, detail, identity(evidence)])).slice(0, 32)}`;

	const specs = [
		{
			invariant: "I1_CONSERVATION",
			severity: "CRITICAL",
			detail: "ledger entry group does not balance (debits !== credits)",
			evidence: {
				entryGroupId: group.entry_group_id,
				debitTotal: 350_000,
				creditTotal: 340_000,
			},
			detectedAt: EPOCH - 2 * DAY_MS,
			lastSeenAt: EPOCH - 4 * MINUTE_MS,
			resolvedAt: null,
		},
		{
			invariant: "I11_CAPTURES_POSTED",
			severity: "CRITICAL",
			detail: "a capture posting exists for a payment that did not succeed",
			evidence: { paymentIntentId: failed.id, status: failed.status },
			detectedAt: EPOCH - 9 * HOUR_MS,
			lastSeenAt: EPOCH - 4 * MINUTE_MS,
			resolvedAt: null,
		},
		{
			invariant: "I13_CUSTOMER_BALANCE_POSTED",
			severity: "CRITICAL",
			detail:
				"customer balances plus in-flight refunds and payouts from balance disagree with the CUSTOMER_BALANCE ledger account",
			evidence: {
				customerBalances: Number(customerBalance[0]?.total ?? 0),
				inFlightBalanceRefunds: 0,
				inFlightBalancePayouts: Number(reserved[0]?.total ?? 0),
				customerBalancePosted: Number(posted[0]?.posted ?? 0) + 15_000,
			},
			detectedAt: EPOCH - 5 * HOUR_MS,
			lastSeenAt: EPOCH - 4 * MINUTE_MS,
			resolvedAt: null,
		},
		{
			invariant: "I15_PAYOUTS_POSTED",
			severity: "CRITICAL",
			detail:
				"paid payouts and payout postings disagree: a payout is posted twice, posted without being paid, or paid without a posting",
			evidence: { paidOperational: 430_000, paidPosted: 330_000 },
			detectedAt: EPOCH - 3 * HOUR_MS,
			lastSeenAt: EPOCH - 4 * MINUTE_MS,
			resolvedAt: null,
		},
		{
			invariant: "I7_BENEFIT_NON_DOUBLE_ISSUE",
			severity: "HIGH",
			detail:
				"benefit granted more than once for the same (customer, benefit, source)",
			evidence: {
				tuple: `${grant.customer_id}:${grant.benefit_id}:payment_intent:${grant.payment_intent_id}`,
				grantCount: 2,
			},
			detectedAt: EPOCH - 4 * DAY_MS,
			lastSeenAt: EPOCH - 4 * MINUTE_MS,
			resolvedAt: null,
		},
		{
			invariant: "I6_INVOICE_ARITHMETIC",
			severity: "HIGH",
			detail: "invoice amountDue != total - amountPaid - amountCredited",
			evidence: {
				id: invoice.id,
				amountDue: 5_000,
				total: Number(invoice.total),
				amountPaid: Number(invoice.amount_paid),
				amountCredited: 0,
			},
			detectedAt: EPOCH - 26 * HOUR_MS,
			lastSeenAt: EPOCH - 4 * MINUTE_MS,
			resolvedAt: null,
		},
		{
			invariant: "I11_CAPTURES_POSTED",
			severity: "CRITICAL",
			detail: "a capture posting exists for a payment that did not succeed",
			evidence: { paymentIntentId: canceled.id, status: canceled.status },
			detectedAt: EPOCH - 6 * DAY_MS,
			lastSeenAt: EPOCH - 5 * DAY_MS - 20 * MINUTE_MS,
			resolvedAt: EPOCH - 5 * DAY_MS,
		},
	];
	const rows = specs.map((spec, index) => [
		ctx.mintId(LEDGER_FINDING, index, spec.detectedAt),
		key(spec.invariant, spec.detail, spec.evidence),
		spec.invariant,
		spec.severity,
		spec.detail,
		JSON.stringify(spec.evidence),
		iso(spec.detectedAt),
		iso(spec.lastSeenAt),
		spec.resolvedAt === null ? null : iso(spec.resolvedAt),
		iso(spec.detectedAt),
		iso(spec.resolvedAt ?? spec.lastSeenAt),
	]);
	await ctx.insertRows(
		"ledger_findings",
		[
			"id",
			"finding_key",
			"invariant",
			"severity",
			"detail",
			"evidence",
			"detected_at",
			"last_seen_at",
			"resolved_at",
			"created_at",
			"updated_at",
		],
		rows,
	);
};

const seedLimitUsage = async (live: CustomerRow[]) => {
	const plans = [
		{
			customerIndex: 0,
			key: "team_seats",
			changes: [
				{ operation: "add", amount: 1 },
				{ operation: "add", amount: 1 },
				{ operation: "add", amount: 3 },
				{ operation: "set", amount: 4 },
			],
		},
		{
			customerIndex: 1,
			key: "api_keys",
			changes: [
				{ operation: "add", amount: 2 },
				{ operation: "add", amount: 1 },
			],
		},
		{
			customerIndex: 1,
			key: "exports_per_month",
			changes: [
				{ operation: "add", amount: 40 },
				{ operation: "set", amount: 25 },
			],
		},
		{
			customerIndex: 4,
			key: "team_seats",
			changes: [{ operation: "set", amount: 12 }],
		},
	];
	const counterRows: unknown[][] = [];
	const changeRows: unknown[][] = [];
	for (let p = 0; p < plans.length; p += 1) {
		const plan = plans[p];
		const customer = pick(live, plan.customerIndex, "customer");
		const start = EPOCH - (20 - p * 3) * DAY_MS;
		let used = 0;
		let firstAt = start;
		let lastAt = start;
		for (let c = 0; c < plan.changes.length; c += 1) {
			const change = plan.changes[c];
			const at = start + c * 2 * DAY_MS + p * HOUR_MS;
			used = change.operation === "add" ? used + change.amount : change.amount;
			if (c === 0) firstAt = at;
			lastAt = at;
			changeRows.push([
				ctx.mintId(LIMIT_CHANGE, changeRows.length, at),
				customer.id,
				plan.key,
				`studio-fixture-${plan.key}-${customer.id.slice(-6)}-${c + 1}`,
				change.operation,
				change.amount,
				used,
				iso(at),
			]);
		}
		counterRows.push([
			ctx.mintId(LIMIT_COUNTER, p, firstAt),
			customer.id,
			plan.key,
			used,
			iso(firstAt),
			iso(lastAt),
		]);
	}
	await ctx.insertRows(
		"limit_usage_counters",
		["id", "customer_id", "counter_key", "used", "created_at", "updated_at"],
		counterRows,
	);
	await ctx.insertRows(
		"limit_usage_changes",
		[
			"id",
			"customer_id",
			"counter_key",
			"idempotency_key",
			"operation",
			"amount",
			"used_after",
			"created_at",
		],
		changeRows,
	);
};

const seedRevenueRecognition = async (invoices: InvoiceRow[]) => {
	const candidates = invoices
		.filter((invoice) => invoice.status === "PAID")
		.slice(-3);
	const slices: unknown[][] = [];
	const posts: LedgerPost[] = [];
	for (let n = 0; n < candidates.length; n += 1) {
		const invoice = candidates[n];
		const lines = await query<{
			amount: string;
			discount_amount: string;
			period_start: Date | null;
		}>(
			`select amount, discount_amount, period_start from invoice_line_items
			where invoice_id = $1 and period_start is not null order by id limit 1`,
			[invoice.id],
		);
		const line = lines[0];
		if (line === undefined || line.period_start === null) {
			throw new Error(
				`studio fixture: invoice ${invoice.id} has no line with a period`,
			);
		}
		const net = Number(line.amount) - Number(line.discount_amount);
		const months = 4;
		const start = toMs(line.period_start);
		const finalizedAt = toMs(invoice.paid_at ?? invoice.created_at);
		const base = Math.floor(net / months);
		posts.push({
			family: RECOGNITION_LEDGER,
			groupFamily: RECOGNITION_LEDGER_GROUP,
			groupIndex: posts.length,
			at: finalizedAt + SECOND_MS,
			sourceType: "invoice",
			sourceId: invoice.id,
			description: "Invoice amount deferred over four months",
			legs: [
				{ account: "REVENUE", direction: "DEBIT", amount: net },
				{ account: "DEFERRED_REVENUE", direction: "CREDIT", amount: net },
			],
		});
		for (let m = 0; m < months; m += 1) {
			const amount = m === months - 1 ? net - base * (months - 1) : base;
			const recognizeAt = Date.UTC(
				new Date(start).getUTCFullYear(),
				new Date(start).getUTCMonth() + m,
				new Date(start).getUTCDate(),
				new Date(start).getUTCHours(),
			);
			const recognized = recognizeAt <= EPOCH;
			const sliceId = ctx.mintId(RECOGNITION_SLICE, slices.length, finalizedAt);
			slices.push([
				sliceId,
				invoice.id,
				invoice.subscription_id,
				iso(recognizeAt),
				amount,
				recognized ? iso(recognizeAt) : null,
				iso(finalizedAt),
			]);
			if (recognized) {
				posts.push({
					family: RECOGNITION_LEDGER,
					groupFamily: RECOGNITION_LEDGER_GROUP,
					groupIndex: posts.length,
					at: recognizeAt,
					sourceType: "revenue_recognition",
					sourceId: sliceId,
					description: "Deferred revenue recognized",
					legs: [
						{
							account: "DEFERRED_REVENUE",
							direction: "DEBIT",
							amount,
						},
						{ account: "REVENUE", direction: "CREDIT", amount },
					],
				});
			}
		}
	}
	await ctx.insertRows(
		"revenue_recognition_slices",
		[
			"id",
			"invoice_id",
			"subscription_id",
			"recognize_at",
			"amount",
			"recognized_at",
			"created_at",
		],
		slices,
	);
	await insertLedger(ledgerRowsFor(posts));
};

const seedPluginHookDeliveries = async () => {
	const events = await query<{ id: string; type: string; created_at: Date }>(
		`select id, type, created_at from events
		where type in ('customer.created', 'subscription.created', 'payment_intent.succeeded', 'invoice.paid')
		order by created_at desc, id limit 60`,
	);
	const hookFor = {
		"customer.created": "onCustomerCreated",
		"subscription.created": "onSubscriptionCreated",
		"payment_intent.succeeded": "onPaymentSucceeded",
		"invoice.paid": "onInvoicePaid",
	} as const;
	const plugins = ["better-auth", "acme-crm-sync", "acme-analytics"];
	const failures = [
		"CRM API returned 503 Service Unavailable",
		"Request to analytics ingest timed out after 10000ms",
		"CRM contact 4471 was not found",
	];
	const rows: unknown[][] = [];
	let failureIndex = 0;
	for (let e = 0; e < events.length && rows.length < 36; e += 1) {
		const event = events[e];
		const hook = Object.entries(hookFor).find(
			([type]) => type === event.type,
		)?.[1];
		if (hook === undefined) continue;
		const plugin = plugins[e % plugins.length];
		if (plugin === "better-auth" && hook !== "onCustomerCreated") continue;
		const createdAt = toMs(event.created_at) + 200;
		const state =
			e < 3
				? "pending"
				: e === 3
					? "claimed"
					: e % 7 === 0
						? "failed"
						: "completed";
		const claimedAt = state === "pending" ? null : createdAt + 300;
		const completedAt =
			state === "completed" || state === "failed" ? createdAt + 900 : null;
		rows.push([
			ctx.mintId(HOOK_DELIVERY, rows.length, createdAt),
			event.id,
			plugin,
			hook,
			state === "claimed" ? "pending" : state,
			claimedAt === null ? null : iso(claimedAt),
			completedAt === null ? null : iso(completedAt),
			state === "failed" ? failures[failureIndex++ % failures.length] : null,
			iso(createdAt),
			iso(completedAt ?? claimedAt ?? createdAt),
		]);
	}
	await ctx.insertRows(
		"plugin_hook_deliveries",
		[
			"id",
			"event_id",
			"plugin_id",
			"hook",
			"status",
			"claimed_at",
			"completed_at",
			"error",
			"created_at",
			"updated_at",
		],
		rows,
	);
};

const seedStackedDiscounts = async () => {
	const discounts = await query<{ id: string; code: string }>(
		`select id, code from discounts where deleted = false and active = true order by created_at, id`,
	);
	const byCode = (code: string) => {
		const found = discounts.find((discount) => discount.code === code);
		if (found === undefined) {
			throw new Error(`studio fixture: discount ${code} is missing`);
		}
		return found;
	};
	const welcome = byCode("WELCOME20");
	const flat = byCode("KES500OFF");
	const workshop = byCode("WORKSHOP10");
	const summer = byCode("SUMMER");
	const launch = byCode("LAUNCH100");
	const partner = byCode("PARTNER15");

	const codeSpecs = [
		{
			discount: welcome,
			code: "WELCOME20-NAIROBI",
			maxUses: 100,
			customerIndex: null,
		},
		{ discount: summer, code: "SUMMER-VIP", maxUses: 25, customerIndex: null },
		{ discount: partner, code: "PARTNER15-ACME", maxUses: 1, customerIndex: 3 },
		{ discount: flat, code: "KES500-RETURN", maxUses: 1, customerIndex: 8 },
		{
			discount: launch,
			code: "LAUNCH100-PRESS",
			maxUses: 10,
			customerIndex: null,
		},
	];
	const live = await query<CustomerRow>(
		`select id, first_name, last_name, email, phone_number, created_at
		from customers where deleted = false order by created_at, id`,
	);
	const codeIds = new Map<string, string>();
	const codeRows = codeSpecs.map((spec, index) => {
		const createdAt = EPOCH - (40 - index * 4) * DAY_MS;
		const id = ctx.mintId(DISCOUNT_CODE, index, createdAt);
		codeIds.set(spec.code, id);
		return [
			id,
			spec.discount.id,
			spec.code,
			spec.code.toLowerCase(),
			spec.maxUses,
			spec.customerIndex === null
				? null
				: pick(live, spec.customerIndex, "customer").id,
			iso(createdAt),
			iso(createdAt),
		];
	});
	await ctx.insertRows(
		"discount_codes",
		[
			"id",
			"discount_id",
			"code",
			"normalized_code",
			"max_uses",
			"customer_id",
			"created_at",
			"updated_at",
		],
		codeRows,
	);

	const sessions = await query<{ id: string }>(
		`select id from checkout_sessions where status = 'OPEN' order by created_at, id limit 3`,
	);
	const stacks = [
		{
			primary: welcome,
			code: "WELCOME20-NAIROBI",
			additional: [{ discount: flat, code: null }],
		},
		{
			primary: summer,
			code: "SUMMER-VIP",
			additional: [
				{ discount: launch, code: "LAUNCH100-PRESS" },
				{ discount: workshop, code: null },
			],
		},
		{
			primary: partner,
			code: "PARTNER15-ACME",
			additional: [{ discount: flat, code: "KES500-RETURN" }],
		},
	];
	for (let s = 0; s < stacks.length; s += 1) {
		const session = pick(sessions, s, "open checkout session");
		const stack = stacks[s];
		await ctx.pool.query(
			`update checkout_sessions set discount_id = $2, discount_code_id = $3, additional_discounts = $4
			where id = $1`,
			[
				session.id,
				stack.primary.id,
				codeIds.get(stack.code) ?? null,
				JSON.stringify(
					stack.additional.map((entry) => ({
						discount_id: entry.discount.id,
						discount_code_id:
							entry.code === null ? null : (codeIds.get(entry.code) ?? null),
					})),
				),
			],
		);
	}

	const discounted = await query<{ id: string }>(
		`select id from subscriptions where discount_id = $1 order by created_at, id`,
		[partner.id],
	);
	const subscriptionStacks = [[flat.id], [flat.id, workshop.id], [welcome.id]];
	for (let s = 0; s < subscriptionStacks.length; s += 1) {
		await ctx.pool.query(
			`update subscriptions set additional_discount_ids = $2 where id = $1`,
			[
				pick(discounted, s, "discounted subscription").id,
				JSON.stringify(subscriptionStacks[s]),
			],
		);
	}
};

const seedReconciledIntents = async () => {
	const holders = await query<{ id: string; receipt: string | null }>(
		`select pi.id, t.provider_metadata ->> 'receiptNumber' as receipt
		from payment_intents pi
		join transactions t on t.payment_intent_id = pi.id
		where pi.status = 'SUCCEEDED' and t.provider_metadata ->> 'receiptNumber' is not null
		order by pi.created_at, pi.id limit 12`,
	);
	const candidates = await query<{
		id: string;
		customer_id: string;
		amount: string;
		latest_attempt_id: string | null;
		provider_metadata: Record<string, unknown> | null;
		created_at: Date;
	}>(
		`select pi.id, pi.customer_id, pi.amount, pi.latest_attempt_id, a.raw as provider_metadata, pi.created_at
		from payment_intents pi
		left join payment_attempts a on a.id = pi.latest_attempt_id
		where pi.status in ('FAILED', 'CANCELED') and pi.invoice_id is null and pi.subscription_id is null
		order by pi.created_at, pi.id`,
	);
	const deletedCustomer = pick(
		await query<{ id: string }>(
			`select id from customers where deleted order by created_at, id`,
		),
		0,
		"deleted customer",
	);
	const targets = [
		{ intent: pick(candidates, 0, "unpaid intent"), credited: true },
		{ intent: pick(candidates, 1, "unpaid intent"), credited: true },
		{ intent: pick(candidates, 2, "unpaid intent"), credited: false },
		{ intent: pick(candidates, 3, "unpaid intent"), credited: false },
	];
	const borrowed = targets[3].intent;
	const deletedCustomerIntentId = ctx.mintId(
		DELETED_CUSTOMER_INTENT,
		0,
		toMs(borrowed.created_at),
	);
	await ctx.pool.query(
		`insert into payment_intents
		select (jsonb_populate_record(null::payment_intents, to_jsonb(pi) || jsonb_build_object(
			'id', $2::text, 'customer_id', $3::text, 'idempotency_key', null, 'latest_attempt_id', null
		))).*
		from payment_intents pi where pi.id = $1`,
		[borrowed.id, deletedCustomerIntentId, deletedCustomer.id],
	);
	let deletedCustomerAttemptId: string | null = null;
	if (borrowed.latest_attempt_id !== null) {
		deletedCustomerAttemptId = ctx.mintId(
			DELETED_CUSTOMER_ATTEMPT,
			0,
			toMs(borrowed.created_at),
		);
		await ctx.pool.query(
			`insert into payment_attempts
			select (jsonb_populate_record(null::payment_attempts, to_jsonb(a) || jsonb_build_object(
				'id', $2::text, 'payment_intent_id', $3::text, 'provider_reference', null
			))).*
			from payment_attempts a where a.id = $1`,
			[
				borrowed.latest_attempt_id,
				deletedCustomerAttemptId,
				deletedCustomerIntentId,
			],
		);
		await ctx.pool.query(
			`update payment_intents set latest_attempt_id = $2 where id = $1`,
			[deletedCustomerIntentId, deletedCustomerAttemptId],
		);
	}
	targets[3].intent = {
		...borrowed,
		id: deletedCustomerIntentId,
		customer_id: deletedCustomer.id,
		latest_attempt_id: deletedCustomerAttemptId,
	};
	const posts: LedgerPost[] = [];
	for (let n = 0; n < targets.length; n += 1) {
		const { intent, credited } = targets[n];
		const holder = pick(holders, n * 3 + 1, "paid intent");
		const flaggedAt = toMs(intent.created_at) + 3 * HOUR_MS;
		const amount = Number(intent.amount);
		const reconciliation: Record<string, unknown> = {
			receipt_number: holder.receipt,
			holder_payment_intent_id: `pi_${holder.id}`,
			flagged_at: unix(flaggedAt),
		};
		if (credited) {
			const [{ balance }] = await query<{ balance: string }>(
				`select balance from customers where id = $1`,
				[intent.customer_id],
			);
			const transactionId = ctx.mintId(
				RECONCILED_BALANCE_TRANSACTION,
				n,
				flaggedAt,
			);
			await ctx.insertRows(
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
					"payment_intent_id",
					"created_at",
				],
				[
					[
						transactionId,
						intent.customer_id,
						amount,
						Number(balance) + amount,
						"ADJUSTMENT",
						"KES",
						`M-PESA prompt payment that repeated paybill receipt ${holder.receipt}`,
						JSON.stringify({}),
						`stk_reconciliation:${intent.id}`,
						intent.id,
						iso(flaggedAt),
					],
				],
			);
			await ctx.pool.query(
				`update customers set balance = balance + $2 where id = $1`,
				[intent.customer_id, amount],
			);
			posts.push({
				family: RECONCILED_LEDGER,
				groupFamily: RECONCILED_LEDGER_GROUP,
				groupIndex: n,
				at: flaggedAt,
				sourceType: "customer_balance_transaction",
				sourceId: transactionId,
				description: "M-PESA prompt payment credited to customer balance",
				legs: [
					{ account: "PROVIDER_CLEARING", direction: "DEBIT", amount },
					{ account: "CUSTOMER_BALANCE", direction: "CREDIT", amount },
				],
			});
			reconciliation.credited_at = unix(flaggedAt);
			reconciliation.balance_transaction_id = `cbt_${transactionId}`;
		}
		await ctx.pool.query(
			`update payment_intents
			set status = 'PROCESSING', customer_id = $3, canceled_at = null,
				reconciliation_required_at = $2
			where id = $1`,
			[intent.id, iso(flaggedAt), intent.customer_id],
		);
		if (intent.latest_attempt_id !== null) {
			await ctx.pool.query(
				`update payment_attempts
				set status = 'PENDING', last_error = null, raw = $2, reconciliation_required_at = $3
				where id = $1`,
				[
					intent.latest_attempt_id,
					JSON.stringify({ ...intent.provider_metadata, reconciliation }),
					iso(flaggedAt),
				],
			);
		}
	}
	await insertLedger(ledgerRowsFor(posts));
};

const seedWebhookSecrets = async () => {
	const endpoints = await query<{ id: string }>(
		`select id from webhook_endpoints order by created_at, id`,
	);
	const instanceSecret = resolveSigningSecret();
	const own = [
		{ index: 0, label: "primary", previous: false },
		{ index: 2, label: "ops-alerts", previous: true },
	];
	for (const entry of own) {
		const endpoint = pick(endpoints, entry.index, "webhook endpoint");
		await ctx.pool.query(
			`update webhook_endpoints
			set secret_sealed = $2, previous_secret_sealed = $3, previous_secret_expires_at = $4
			where id = $1`,
			[
				endpoint.id,
				sealWithInstanceSecret(
					fixtureEndpointSecret(entry.label),
					instanceSecret,
				),
				entry.previous
					? sealWithInstanceSecret(
							fixtureEndpointSecret(`${entry.label}:previous`),
							instanceSecret,
						)
					: null,
				entry.previous ? iso(EPOCH + 2 * DAY_MS) : null,
			],
		);
	}
};

const seedEntitlementsAndAlerts = async (live: CustomerRow[]) => {
	const subscriptions = await query<{
		id: string;
		customer_id: string;
		created_at: Date;
	}>(
		`select id, customer_id, created_at from subscriptions
		where status in ('ACTIVE', 'TRIALING') order by created_at, id limit 3`,
	);
	const overrides = [
		{ key: "team_seats", value: 25 },
		{ key: "api_keys", value: 10 },
		{ key: "exports_per_month", value: 500 },
	];
	await ctx.insertRows(
		"entitlement_overrides",
		[
			"id",
			"subscription_id",
			"customer_id",
			"entitlement_key",
			"limit_value",
			"created_at",
			"updated_at",
		],
		subscriptions.map((subscription, index) => {
			const at = EPOCH - (15 - index * 3) * DAY_MS;
			return [
				ctx.mintId(ENTITLEMENT_OVERRIDE, index, at),
				subscription.id,
				subscription.customer_id,
				overrides[index].key,
				overrides[index].value,
				iso(at),
				iso(at),
			];
		}),
	);

	const meters = await query<{ id: string; slug: string }>(
		`select id, slug from meters where active = true order by created_at, id limit 2`,
	);
	const items = await query<{ id: string; subscription_id: string }>(
		`select si.id, si.subscription_id from subscription_items si
		where si.meter_id is not null order by si.created_at, si.id limit 1`,
	);
	const subscriptionCustomers = await query<{
		id: string;
		customer_id: string;
	}>(`select id, customer_id from subscriptions`);
	const customerOfSubscription = (subscriptionId: string) =>
		subscriptionCustomers.find((row) => row.id === subscriptionId)?.customer_id;
	const item = pick(items, 0, "metered subscription item");
	const itemCustomer = customerOfSubscription(item.subscription_id);
	if (itemCustomer === undefined) {
		throw new Error(
			"studio fixture: metered subscription item has no customer",
		);
	}
	const alertSpecs = [
		{
			customerId: pick(live, 0, "customer").id,
			meterId: pick(meters, 0, "meter").id,
			itemId: null,
			limit: 10_000,
			thresholds: [
				{ type: "PERCENT", value: 80 },
				{ type: "PERCENT", value: 100 },
			],
			stop: true,
		},
		{
			customerId: pick(live, 1, "customer").id,
			meterId: pick(meters, 1, "meter").id,
			itemId: null,
			limit: null,
			thresholds: [{ type: "UNITS", value: 5_000 }],
			stop: false,
		},
		{
			customerId: itemCustomer,
			meterId: null,
			itemId: item.id,
			limit: 250_000,
			thresholds: [{ type: "PERCENT", value: 90 }],
			stop: false,
		},
	];
	await ctx.insertRows(
		"usage_alerts",
		[
			"id",
			"customer_id",
			"meter_id",
			"subscription_item_id",
			"usage_limit",
			"thresholds",
			"channels",
			"stop_at_limit",
			"metadata",
			"created_at",
			"updated_at",
		],
		alertSpecs.map((spec, index) => {
			const at = EPOCH - (25 - index * 5) * DAY_MS;
			return [
				ctx.mintId(USAGE_ALERT, index, at),
				spec.customerId,
				spec.meterId,
				spec.itemId,
				spec.limit,
				JSON.stringify(spec.thresholds),
				JSON.stringify(["email"]),
				spec.stop,
				JSON.stringify({ owner: "billing-ops" }),
				iso(at),
				iso(at),
			];
		}),
	);
};

const seedPortalSessions = async (live: CustomerRow[]) => {
	const specs = [
		{
			customerIndex: 0,
			createdAgo: 2 * HOUR_MS,
			ttl: 24 * HOUR_MS,
			revoked: false,
		},
		{
			customerIndex: 6,
			createdAgo: 3 * DAY_MS,
			ttl: 24 * HOUR_MS,
			revoked: false,
		},
		{ customerIndex: 12, createdAgo: DAY_MS, ttl: 24 * HOUR_MS, revoked: true },
	];
	const build = (family: number) =>
		specs.map((spec, index) => {
			const createdAt = EPOCH - spec.createdAgo;
			return [
				ctx.mintId(family, index, createdAt),
				pick(live, spec.customerIndex, "customer").id,
				iso(createdAt + spec.ttl),
				spec.revoked ? iso(createdAt + 3 * HOUR_MS) : null,
				iso(createdAt),
				iso(spec.revoked ? createdAt + 3 * HOUR_MS : createdAt),
			];
		});
	const columns = [
		"id",
		"customer_id",
		"expires_at",
		"revoked_at",
		"created_at",
		"updated_at",
	];
	await ctx.insertRows(
		"customer_portal_sessions",
		columns,
		build(CUSTOMER_PORTAL_SESSION),
	);
	await ctx.insertRows(
		"benefit_portal_sessions",
		columns,
		build(BENEFIT_PORTAL_SESSION),
	);
};

const seedPaymentLinks = async () => {
	const prices = await query<{
		id: string;
		billing_interval: string | null;
		type: string;
	}>(
		`select id, billing_interval, type from prices where active = true and archived_at is null order by created_at, id`,
	);
	const oneTime = prices.filter((price) => price.type === "ONE_TIME");
	const recurring = prices.filter(
		(price) => price.type === "RECURRING" && price.billing_interval === "MONTH",
	);
	const specs = [
		{
			label: "starter-kit",
			mode: "PAYMENT",
			prices: [pick(oneTime, 0, "one-time price")],
			active: true,
			trialDays: null,
			limit: 200,
			endsAt: null,
			promo: true,
			ago: 30,
		},
		{
			label: "growth-plan",
			mode: "SUBSCRIPTION",
			prices: [pick(recurring, 0, "recurring price")],
			active: true,
			trialDays: 14,
			limit: null,
			endsAt: null,
			promo: true,
			ago: 21,
		},
		{
			label: "launch-week",
			mode: "PAYMENT",
			prices: [pick(oneTime, 1, "one-time price")],
			active: false,
			trialDays: null,
			limit: 50,
			endsAt: EPOCH - 6 * DAY_MS,
			promo: false,
			ago: 45,
		},
	];
	await ctx.insertRows(
		"payment_links",
		[
			"id",
			"public_token",
			"mode",
			"active",
			"line_items",
			"success_url",
			"cancel_url",
			"checkout_base_url",
			"checkout_path",
			"url",
			"allow_promotion_codes",
			"trial_period_days",
			"purchase_limit",
			"ends_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		specs.map((spec, index) => {
			const createdAt = EPOCH - spec.ago * DAY_MS;
			const publicToken = `plink_pub_${token(`link:${spec.label}`, 32)}`;
			return [
				ctx.mintId(PAYMENT_LINK, index, createdAt),
				publicToken,
				spec.mode,
				spec.active,
				JSON.stringify(
					spec.prices.map((price) => ({
						price_id: `price_${price.id}`,
						quantity: 1,
					})),
				),
				"/checkout/success",
				"/checkout/canceled",
				"https://pay.acme.test",
				`/pay/${publicToken}`,
				`https://pay.acme.test/pay/${publicToken}`,
				spec.promo,
				spec.trialDays,
				spec.limit,
				spec.endsAt === null ? null : iso(spec.endsAt),
				JSON.stringify({ campaign: spec.label }),
				iso(createdAt),
				iso(spec.endsAt ?? createdAt),
			];
		}),
	);
};

const seedInvoiceSequence = async (invoices: InvoiceRow[]) => {
	const highest = invoices.reduce((max, invoice) => {
		const value = Number(invoice.number.replace(/^[A-Z0-9-]*?(\d+)$/, "$1"));
		return Number.isFinite(value) ? Math.max(max, value) : max;
	}, 0);
	await ctx.insertRows(
		"invoice_number_sequences",
		["id", "prefix", "last_value"],
		[[ctx.mintId(INVOICE_SEQUENCE, 0, EPOCH - 90 * DAY_MS), "INV-", highest]],
	);
};

const seedUsageRollups = async () => {
	const buckets = await query<{
		meter_id: string;
		customer_id: string;
		bucket_start: Date;
		event_count: string;
		value_count: string;
		value_sum: string;
		min_value: string | null;
		max_value: string | null;
		last_value: string | null;
		last_timestamp: Date;
		last_event_id: string;
	}>(
		`with valued as (
			select m.id as meter_id, e.customer_id, e.id, e.timestamp,
				date_trunc('hour', e.timestamp at time zone 'UTC') at time zone 'UTC' as bucket_start,
				case when m.aggregation_property is not null
					and (e.properties ->> m.aggregation_property) ~ '^[0-9]{1,15}$'
					then (e.properties ->> m.aggregation_property)::bigint end as amount
			from usage_events e join meters m on m.event_name = e.name
			where e.canceled_at is null and e.customer_id is not null
		)
		select meter_id, customer_id, bucket_start,
			count(*) as event_count, count(amount) as value_count,
			coalesce(sum(amount), 0) as value_sum, min(amount) as min_value, max(amount) as max_value,
			(array_agg(amount order by timestamp desc, id desc))[1] as last_value,
			max(timestamp) as last_timestamp,
			(array_agg(id order by timestamp desc, id desc))[1] as last_event_id
		from valued group by meter_id, customer_id, bucket_start
		order by bucket_start, meter_id, customer_id`,
	);
	await ctx.insertRows(
		"meter_usage_rollups",
		[
			"id",
			"meter_id",
			"customer_id",
			"bucket_start",
			"event_count",
			"value_count",
			"value_sum",
			"min_value",
			"max_value",
			"last_value",
			"last_timestamp",
			"last_event_id",
			"updated_at",
		],
		buckets.map((bucket, index) => [
			ctx.mintId(USAGE_ROLLUP, index, toMs(bucket.bucket_start)),
			bucket.meter_id,
			bucket.customer_id,
			iso(toMs(bucket.bucket_start)),
			bucket.event_count,
			bucket.value_count,
			bucket.value_sum,
			bucket.min_value,
			bucket.max_value,
			bucket.last_value,
			iso(toMs(bucket.last_timestamp)),
			bucket.last_event_id,
			iso(toMs(bucket.last_timestamp)),
		]),
	);
};

const DARAJA_ACK = { ResultCode: 0, ResultDesc: "Accepted" };

const seedProviderCallbacks = async () => {
	const records = await query<{
		id: string;
		payment_intent_id: string | null;
		raw_payload: {
			callback?: {
				Body?: {
					stkCallback?: {
						CheckoutRequestID?: string;
						MerchantRequestID?: string;
						ResultCode?: number;
						ResultDesc?: string;
						CallbackMetadata?: {
							Item?: { Name: string; Value?: string | number }[];
						};
					};
				};
			};
		};
		created_at: Date;
	}>(
		`select id, payment_intent_id, raw_payload, created_at from provider_event_records
		where event_type = 'stk.callback' order by created_at desc, id limit 28`,
	);
	const rows: unknown[][] = [];
	const columns = [
		"id",
		"provider",
		"route",
		"kind",
		"source_ip",
		"headers",
		"token_present",
		"body",
		"body_bytes",
		"body_sha256",
		"http_status",
		"response_body",
		"outcome",
		"outcome_code",
		"provider_code",
		"provider_reference",
		"receipt_number",
		"amount",
		"payment_intent_id",
		"provider_event_record_id",
		"duration_ms",
		"created_at",
		"processed_at",
		"updated_at",
	];
	const add = (spec: {
		at: number;
		route: string;
		kind: string;
		ip: string;
		tokenPresent: boolean;
		body: object | null;
		status: number;
		response: object;
		outcome: string;
		code: string | null;
		resultCode: string | null;
		reference: string | null;
		receipt: string | null;
		amount: number | null;
		intentId: string | null;
		recordId: string | null;
		duration: number;
	}) => {
		const text = spec.body === null ? "" : JSON.stringify(spec.body);
		const settled = !["received"].includes(spec.outcome);
		rows.push([
			ctx.mintId(PROVIDER_CALLBACK, rows.length, spec.at),
			"DARAJA",
			spec.route,
			spec.kind,
			spec.ip,
			JSON.stringify({
				"content-type": "application/json",
				"content-length": String(Buffer.byteLength(text)),
				"user-agent": "Safaricom-Daraja/1.0",
			}),
			spec.tokenPresent,
			spec.body === null ? null : text,
			Buffer.byteLength(text),
			spec.body === null ? null : sha256(text),
			spec.status,
			JSON.stringify(spec.response),
			spec.outcome,
			spec.code,
			spec.resultCode,
			spec.reference,
			spec.receipt,
			spec.amount,
			spec.intentId,
			spec.recordId,
			spec.duration,
			iso(spec.at),
			settled ? iso(spec.at + spec.duration) : null,
			iso(spec.at + spec.duration),
		]);
	};

	const maskedBody = (record: (typeof records)[number]) => {
		const callback = record.raw_payload.callback;
		const stk = callback?.Body?.stkCallback;
		return {
			Body: {
				stkCallback: {
					...stk,
					CallbackMetadata: {
						Item: (stk?.CallbackMetadata?.Item ?? []).map((item) =>
							item.Name === "PhoneNumber"
								? {
										Name: item.Name,
										Value: `****${String(item.Value).slice(-3)}`,
									}
								: item,
						),
					},
				},
			},
		};
	};
	const receiptOf = (record: (typeof records)[number]) =>
		String(
			record.raw_payload.callback?.Body?.stkCallback?.CallbackMetadata?.Item?.find(
				(item) => item.Name === "MpesaReceiptNumber",
			)?.Value ?? "",
		) || null;
	const amountOf = (record: (typeof records)[number]) => {
		const value =
			record.raw_payload.callback?.Body?.stkCallback?.CallbackMetadata?.Item?.find(
				(item) => item.Name === "Amount",
			)?.Value;
		return value === undefined ? null : Number(value) * 100;
	};

	records.forEach((record, index) => {
		const stk = record.raw_payload.callback?.Body?.stkCallback;
		add({
			at: toMs(record.created_at) - 600,
			route: "/providers/daraja/stk/callback",
			kind: "stk",
			ip: "196.201.214.200",
			tokenPresent: true,
			body: maskedBody(record),
			status: 200,
			response: DARAJA_ACK,
			outcome: "processed",
			code: "payment_settled",
			resultCode: String(stk?.ResultCode ?? 0),
			reference: stk?.CheckoutRequestID ?? null,
			receipt: receiptOf(record),
			amount: amountOf(record),
			intentId: record.payment_intent_id,
			recordId: record.id,
			duration: 38 + ((index * 17) % 90),
		});
	});

	const first = pick(records, 0, "provider event record");
	const second = pick(records, 1, "provider event record");
	const firstAt = toMs(first.created_at);
	add({
		at: firstAt + 4_200,
		route: "/providers/daraja/stk/callback",
		kind: "stk",
		ip: "196.201.214.206",
		tokenPresent: true,
		body: maskedBody(first),
		status: 200,
		response: DARAJA_ACK,
		outcome: "duplicate",
		code: "already_processed",
		resultCode: "0",
		reference:
			first.raw_payload.callback?.Body?.stkCallback?.CheckoutRequestID ?? null,
		receipt: receiptOf(first),
		amount: amountOf(first),
		intentId: first.payment_intent_id,
		recordId: first.id,
		duration: 12,
	});
	add({
		at: toMs(second.created_at) + 90_000,
		route: "/providers/daraja/stk/callback",
		kind: "stk",
		ip: "196.201.214.200",
		tokenPresent: true,
		body: {
			Body: {
				stkCallback: {
					MerchantRequestID: "29115-99999999-9",
					CheckoutRequestID: "ws_CO_9999999",
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					CallbackMetadata: {
						Item: [
							{ Name: "Amount", Value: 1250 },
							{ Name: "MpesaReceiptNumber", Value: "UNM4X7K2Q9" },
							{ Name: "PhoneNumber", Value: "****318" },
						],
					},
				},
			},
		},
		status: 200,
		response: DARAJA_ACK,
		outcome: "unmatched",
		code: "payment_intent_not_found",
		resultCode: "0",
		reference: "ws_CO_9999999",
		receipt: "UNM4X7K2Q9",
		amount: 125_000,
		intentId: null,
		recordId: null,
		duration: 21,
	});
	add({
		at: EPOCH - 3 * HOUR_MS,
		route: "/providers/daraja/stk/callback",
		kind: "stk",
		ip: "41.89.12.7",
		tokenPresent: false,
		body: null,
		status: 401,
		response: { error: "invalid_callback_token" },
		outcome: "refused",
		code: "invalid_callback_token",
		resultCode: null,
		reference: null,
		receipt: null,
		amount: null,
		intentId: null,
		recordId: null,
		duration: 3,
	});
	add({
		at: EPOCH - 5 * HOUR_MS,
		route: "/providers/daraja/stk/callback",
		kind: "stk",
		ip: "196.201.214.200",
		tokenPresent: true,
		body: maskedBody(second),
		status: 500,
		response: { error: "internal_error" },
		outcome: "failed",
		code: "settlement_failed",
		resultCode: "0",
		reference:
			second.raw_payload.callback?.Body?.stkCallback?.CheckoutRequestID ?? null,
		receipt: receiptOf(second),
		amount: amountOf(second),
		intentId: second.payment_intent_id,
		recordId: null,
		duration: 1_204,
	});

	const payouts = await query<{
		id: string;
		status: string;
		amount: number;
		conversation_id: string | null;
		originator_conversation_id: string;
		provider_reference: string | null;
		created_at: Date;
	}>(
		`select id, status, amount, conversation_id, originator_conversation_id, provider_reference, created_at
		from payouts where conversation_id is not null order by created_at, id`,
	);
	for (const payout of payouts) {
		const succeeded = payout.status === "SUCCEEDED";
		const failed = payout.status === "FAILED";
		const settledAt = toMs(payout.created_at) + 95 * SECOND_MS;
		const interim = payout.status === "PROCESSING";
		add({
			at: settledAt,
			route: "/providers/daraja/b2c/result",
			kind: "b2c_result",
			ip: "196.201.214.202",
			tokenPresent: true,
			body: {
				Result: {
					ResultType: 0,
					ResultCode: succeeded ? 0 : failed ? 2001 : 0,
					ResultDesc: succeeded
						? "The service request is processed successfully."
						: failed
							? "The initiator information is invalid."
							: "The service request is being processed.",
					OriginatorConversationID: payout.originator_conversation_id,
					ConversationID: payout.conversation_id,
					TransactionID: payout.provider_reference ?? "",
					ResultParameters: {
						ResultParameter: [
							{ Key: "TransactionAmount", Value: payout.amount / 100 },
							{
								Key: "TransactionReceipt",
								Value: payout.provider_reference ?? "",
							},
						],
					},
				},
			},
			status: 200,
			response: DARAJA_ACK,
			outcome: interim ? "interim_result" : "processed",
			code: interim
				? "result_not_final"
				: succeeded
					? "payout_settled"
					: "payout_failed",
			resultCode: succeeded || interim ? "0" : "2001",
			reference: payout.conversation_id,
			receipt: payout.provider_reference,
			amount: payout.amount,
			intentId: null,
			recordId: null,
			duration: 44,
		});
	}

	rows.sort((a, b) => String(a[21]).localeCompare(String(b[21])));
	await ctx.insertRows("provider_callbacks", columns, rows);
};

const seedCreditNotes = async (invoices: InvoiceRow[]) => {
	const open = invoices.filter(
		(invoice) =>
			invoice.status === "OPEN" && Number(invoice.amount_due) >= 400_000,
	);
	const specs = [
		{
			invoice: pick(open, 0, "open invoice"),
			amount: 400_000,
			reason: "ORDER_CHANGE",
			status: "ISSUED",
			memo: "Two seats removed before the renewal date.",
			ago: 3 * DAY_MS,
		},
		{
			invoice: pick(open, 1, "open invoice"),
			amount: 150_000,
			reason: "DUPLICATE",
			status: "VOID",
			memo: "Issued twice for the same adjustment; the second note was voided.",
			ago: 2 * DAY_MS,
		},
	];
	const rows: unknown[][] = [];
	const posts: LedgerPost[] = [];
	for (let n = 0; n < specs.length; n += 1) {
		const spec = specs[n];
		const createdAt = EPOCH - spec.ago;
		const voidedAt = spec.status === "VOID" ? createdAt + 4 * HOUR_MS : null;
		const lines = await query<{ id: string; description: string }>(
			`select id, description from invoice_line_items where invoice_id = $1 order by id limit 1`,
			[spec.invoice.id],
		);
		const line = pick(lines, 0, "invoice line");
		const id = ctx.mintId(CREDIT_NOTE, n, createdAt);
		rows.push([
			id,
			`CN-${String(n + 1).padStart(6, "0")}`,
			spec.invoice.id,
			spec.invoice.customer_id,
			spec.status,
			"REDUCE_AMOUNT_DUE",
			spec.reason,
			spec.amount,
			0,
			"KES",
			JSON.stringify([
				{
					invoice_item_id: `il_${line.id}`,
					description: line.description,
					amount: spec.amount,
					tax: 0,
				},
			]),
			null,
			spec.memo,
			JSON.stringify({}),
			voidedAt === null ? null : iso(voidedAt),
			iso(createdAt),
			iso(voidedAt ?? createdAt),
		]);
		posts.push({
			family: CREDIT_NOTE_LEDGER,
			groupFamily: CREDIT_NOTE_LEDGER_GROUP,
			groupIndex: posts.length,
			at: createdAt,
			sourceType: "credit_note",
			sourceId: id,
			description: "Credit note reduced the amount due",
			legs: [
				{ account: "REVENUE", direction: "DEBIT", amount: spec.amount },
				{
					account: "CUSTOMER_RECEIVABLE",
					direction: "CREDIT",
					amount: spec.amount,
				},
			],
		});
		if (voidedAt !== null) {
			posts.push({
				family: CREDIT_NOTE_LEDGER,
				groupFamily: CREDIT_NOTE_LEDGER_GROUP,
				groupIndex: posts.length,
				at: voidedAt,
				sourceType: "credit_note",
				sourceId: id,
				description: "Voided credit note restored the amount due",
				legs: [
					{ account: "REVENUE", direction: "CREDIT", amount: spec.amount },
					{
						account: "CUSTOMER_RECEIVABLE",
						direction: "DEBIT",
						amount: spec.amount,
					},
				],
			});
		} else {
			await ctx.pool.query(
				`update invoices set amount_credited = amount_credited + $2, amount_due = amount_due - $2, updated_at = $3
				where id = $1`,
				[spec.invoice.id, spec.amount, iso(createdAt)],
			);
		}
	}
	await ctx.insertRows(
		"credit_notes",
		[
			"id",
			"number",
			"invoice_id",
			"customer_id",
			"status",
			"outcome",
			"reason",
			"amount",
			"tax",
			"currency",
			"lines",
			"refund_id",
			"memo",
			"metadata",
			"voided_at",
			"created_at",
			"updated_at",
		],
		rows,
	);
	await insertLedger(ledgerRowsFor(posts));
	await ctx.insertRows(
		"invoice_number_sequences",
		["id", "prefix", "last_value"],
		[
			[
				ctx.mintId(INVOICE_SEQUENCE, 1, EPOCH - 90 * DAY_MS),
				"CN-",
				specs.length,
			],
		],
	);
};

export const seedOps = async (context: ExtraSeedContext): Promise<void> => {
	ctx = context;
	const live = await query<CustomerRow>(
		`select id, first_name, last_name, email, phone_number, created_at
		from customers where deleted = false order by created_at, id`,
	);
	const invoices = await query<InvoiceRow>(
		`select id, number, customer_id, subscription_id, total, amount_due, amount_paid, status, paid_at, created_at
		from invoices where number is not null order by created_at, id`,
	);

	const clocks = await seedTestClocks(live);
	await seedPayoutsAndBalances(live);
	await seedEmailDeliveries(live, clocks, invoices);
	await seedRevenueRecognition(invoices);
	await seedLedgerFindings(invoices);
	await seedLimitUsage(live);
	await seedPluginHookDeliveries();
	await seedStackedDiscounts();
	await seedReconciledIntents();
	await seedWebhookSecrets();
	await seedEntitlementsAndAlerts(live);
	await seedPortalSessions(live);
	await seedPaymentLinks();
	await seedInvoiceSequence(invoices);
	await seedUsageRollups();
	await seedProviderCallbacks();
	await seedCreditNotes(invoices);
};
