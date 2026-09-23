import { applySchema, pool } from "./database";

/**
 * Deterministic fixture data for the Studio database explorer.
 *
 * Everything here is reproducible: a fixed clock, a fixed PRNG seed, and
 * index-derived UUIDs. Re-running truncates the seeded tables first, so the
 * script is safe to run repeatedly and always lands identical rows — which is
 * what makes explorer screenshots and tests stable.
 */

/** Fixed clock so seeded timestamps never drift between runs. */
const EPOCH = Date.UTC(2026, 0, 5, 9, 0, 0);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const API_VERSION = "2026-08-27";

/** mulberry32: a tiny deterministic PRNG, seeded once for the whole run. */
const createRandom = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

const random = createRandom(0x5e_41_79);

/**
 * Stable UUIDs. `family` tags the table, `index` the row, so a foreign key can
 * be recomputed from the referenced row's position instead of being threaded
 * through the generators. Layout stays a valid v4-shaped UUID.
 */
const uuidFor = (family: number, index: number) =>
	`${(0x40_00_00_00 + family * 0x1_00_00).toString(16)}-${index
		.toString(16)
		.padStart(4, "0")}-4000-8000-${(family * 1_000_000 + index)
		.toString(16)
		.padStart(12, "0")}`;

const CUSTOMER = 1;
const PRODUCT = 2;
const PRICE = 3;
const SUBSCRIPTION = 4;
const PAYMENT_INTENT = 5;
const INVOICE = 6;
const TRANSACTION = 7;
const EVENT = 8;
const WEBHOOK_ENDPOINT = 9;
const WEBHOOK_DELIVERY = 10;
const LEDGER = 11;
const REFUND = 12;

const iso = (ms: number) => new Date(ms).toISOString();

/** Tables this script owns, in dependency order. */
const SEEDED_TABLES = [
	"customers",
	"products",
	"prices",
	"subscriptions",
	"payment_intents",
	"invoices",
	"transactions",
	"refunds",
	"events",
	"webhook_endpoints",
	"webhook_deliveries",
	"ledger_entries",
];

const insertRows = async (
	table: string,
	columns: string[],
	rows: unknown[][],
): Promise<void> => {
	if (rows.length === 0) {
		return;
	}
	const width = columns.length;
	const tuples: string[] = [];
	const params: unknown[] = [];
	for (let r = 0; r < rows.length; r += 1) {
		const slots: string[] = [];
		for (let c = 0; c < width; c += 1) {
			slots.push(`$${r * width + c + 1}`);
		}
		tuples.push(`(${slots.join(", ")})`);
		params.push(...rows[r]);
	}
	const names: string[] = [];
	for (const column of columns) {
		names.push(`"${column}"`);
	}
	await pool.query(
		`insert into "${table}" (${names.join(", ")}) values ${tuples.join(", ")}`,
		params,
	);
};

const FIRST_NAMES = [
	"Amina",
	"Brian",
	"Cynthia",
	"David",
	"Esther",
	"Felix",
	"Grace",
	"Hassan",
	"Irene",
	"James",
	"Kevin",
	"Lydia",
	"Mercy",
	"Nathan",
	"Otieno",
	"Purity",
	"Quincy",
	"Ruth",
	"Samuel",
	"Terry",
];

const LAST_NAMES = [
	"Achieng",
	"Barasa",
	"Chebet",
	"Daniels",
	"Ekiru",
	"Fundi",
	"Githinji",
	"Hamisi",
	"Ilako",
	"Juma",
	"Kariuki",
	"Lelei",
	"Mwangi",
	"Njoroge",
	"Omondi",
	"Pkemoi",
	"Quarcoo",
	"Rotich",
	"Sifuna",
	"Tumbo",
];

const EMAIL_DOMAINS = [
	"acme.test",
	"mailbox.test",
	"dukalink.test",
	"jamiipay.test",
];

const seedCustomers = async () => {
	const columns = [
		"id",
		"payment_method_id",
		"phone_number",
		"first_name",
		"last_name",
		"email",
		"metadata",
		"external_id",
		"deleted",
		"deleted_at",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < 40; i += 1) {
		const first = FIRST_NAMES[i % FIRST_NAMES.length];
		const last = LAST_NAMES[(i * 7) % LAST_NAMES.length];
		const createdAt = EPOCH - (39 - i) * 3 * DAY_MS - i * 7 * HOUR_MS;
		const deleted = i % 13 === 12;
		rows.push([
			uuidFor(CUSTOMER, i),
			i % 2 === 0 ? `pm_daraja_${(9_100 + i).toString(36)}` : null,
			`+2547${(10_000_000 + i * 137_021).toString()}`,
			first,
			i % 9 === 8 ? null : last,
			`${first.toLowerCase()}.${last.toLowerCase()}${i}@${EMAIL_DOMAINS[i % EMAIL_DOMAINS.length]}`,
			JSON.stringify({
				source: i % 3 === 0 ? "checkout" : "dashboard",
				lifetimeValueMinor: 25_000 + i * 4_150,
				preferences: {
					locale: i % 4 === 0 ? "sw-KE" : "en-KE",
					channels: i % 2 === 0 ? ["sms", "email"] : ["email"],
					quietHours: { from: "21:00", to: "07:00" },
				},
				referral:
					i % 5 === 0
						? {
								code: `REF${100 + i}`,
								campaign: { id: i % 3, name: "Q1 launch" },
							}
						: null,
			}),
			i % 3 === 0 ? `crm_${(4_000 + i).toString().padStart(6, "0")}` : null,
			deleted,
			deleted ? iso(createdAt + 40 * DAY_MS) : null,
			iso(createdAt),
			iso(createdAt + Math.floor(random() * 12) * DAY_MS),
		]);
	}
	await insertRows("customers", columns, rows);
};

const PRODUCT_NAMES = [
	"Starter Plan",
	"Growth Plan",
	"Scale Plan",
	"Hardware Reader",
	"Priority Support",
	"Usage Credits",
	"Onboarding Workshop",
	"Enterprise Plan",
];

const seedProducts = async () => {
	const columns = [
		"id",
		"name",
		"normalized_name",
		"description",
		"type",
		"images",
		"marketing_features",
		"package_dimensions",
		"shippable",
		"url",
		"active",
		"metadata",
		"deleted",
		"tax",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < PRODUCT_NAMES.length; i += 1) {
		const name = PRODUCT_NAMES[i];
		const slug = name.toLowerCase().replaceAll(" ", "-");
		const physical = name === "Hardware Reader";
		const createdAt = EPOCH - (300 - i * 11) * DAY_MS;
		rows.push([
			uuidFor(PRODUCT, i),
			name,
			name.toLowerCase(),
			`${name} for Kenyan mobile-money merchants.`,
			physical ? "good" : "service",
			JSON.stringify([
				`https://cdn.acme.test/products/${slug}-1.png`,
				`https://cdn.acme.test/products/${slug}-2.png`,
			]),
			JSON.stringify([
				{ name: "M-Pesa STK push" },
				{ name: i % 2 === 0 ? "Automated reconciliation" : "Webhook retries" },
			]),
			physical
				? JSON.stringify({
						unit: "cm",
						box: { height: 4.5, width: 8, length: 14 },
						weight: { value: 220, unit: "g" },
					})
				: null,
			physical,
			`https://acme.test/products/${slug}`,
			i !== 6,
			JSON.stringify({
				segment: i < 3 ? "smb" : "enterprise",
				sku: `SKU-${i + 1}`,
			}),
			false,
			physical ? 16 : 0,
			iso(createdAt),
			iso(createdAt + 30 * DAY_MS),
		]);
	}
	await insertRows("products", columns, rows);
};

/**
 * Explicit price rows rather than generated ones: the `prices` table carries
 * six interlocking check constraints (recurring fields, metering, usage
 * aggregation, unit amount, trial, transform), and spelling each combination
 * out is the only readable way to stay inside all of them.
 */
const PRICE_SPECS = [
	{
		product: 0,
		amount: 150_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "MONTH",
		count: 1,
		trial: 14,
		aggregation: null,
	},
	{
		product: 0,
		amount: 1_500_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "YEAR",
		count: 1,
		trial: 14,
		aggregation: null,
	},
	{
		product: 1,
		amount: 450_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "MONTH",
		count: 1,
		trial: 7,
		aggregation: null,
	},
	{
		product: 1,
		amount: 4_500_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "YEAR",
		count: 1,
		trial: null,
		aggregation: null,
	},
	{
		product: 2,
		amount: 1_200_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: null,
	},
	{
		product: 3,
		amount: 850_000,
		type: "ONE_TIME",
		model: "FLAT",
		interval: null,
		count: null,
		trial: null,
		aggregation: null,
	},
	{
		product: 4,
		amount: 250_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: null,
	},
	{
		product: 5,
		amount: 100,
		type: "RECURRING",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "SUM",
	},
	{
		product: 5,
		amount: 90,
		type: "RECURRING",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 3,
		trial: null,
		aggregation: "SUM",
	},
	{
		product: 6,
		amount: 2_500_000,
		type: "ONE_TIME",
		model: "FLAT",
		interval: null,
		count: null,
		trial: null,
		aggregation: null,
	},
	{
		product: 7,
		amount: 9_500_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "YEAR",
		count: 1,
		trial: 30,
		aggregation: null,
	},
	{
		product: 7,
		amount: 850_000,
		type: "RECURRING",
		model: "FLAT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: null,
	},
];

const seedPrices = async () => {
	const columns = [
		"id",
		"product_id",
		"unit_amount",
		"currency",
		"type",
		"model",
		"billing_interval",
		"billing_interval_count",
		"trial_period_days",
		"usage_aggregation",
		"active",
		"archived_at",
		"metadata",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < PRICE_SPECS.length; i += 1) {
		const spec = PRICE_SPECS[i];
		const createdAt = EPOCH - (280 - i * 9) * DAY_MS;
		const archived = i === 8;
		rows.push([
			uuidFor(PRICE, i),
			uuidFor(PRODUCT, spec.product),
			spec.amount,
			"KES",
			spec.type,
			spec.model,
			spec.interval,
			spec.count,
			spec.trial,
			spec.aggregation,
			!archived,
			archived ? iso(createdAt + 60 * DAY_MS) : null,
			JSON.stringify({
				ledgerCode: `REV-${200 + i}`,
				taxInclusive: i % 2 === 0,
			}),
			iso(createdAt),
			iso(createdAt + 5 * DAY_MS),
		]);
	}
	await insertRows("prices", columns, rows);

	// `products.default_price_id` and `prices.product_id` reference each other,
	// so the default is linked once both sides exist.
	for (let product = 0; product < PRODUCT_NAMES.length; product += 1) {
		const priceIndex = PRICE_SPECS.findIndex(
			(spec) => spec.product === product,
		);
		if (priceIndex < 0) {
			continue;
		}
		await pool.query(
			`update "products" set "default_price_id" = $1 where "id" = $2`,
			[uuidFor(PRICE, priceIndex), uuidFor(PRODUCT, product)],
		);
	}
};

const SUBSCRIPTION_STATUSES = [
	"ACTIVE",
	"ACTIVE",
	"TRIALING",
	"PAST_DUE",
	"ACTIVE",
	"CANCELED",
	"ACTIVE",
	"PAUSED",
	"INCOMPLETE",
	"UNPAID",
];

const seedSubscriptions = async () => {
	const columns = [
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
		"days_until_due",
		"ended_at",
		"pending_proration_adjustment",
		"metadata",
		"created_at",
		"updated_at",
		"paused_at",
		"resumes_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < SUBSCRIPTION_STATUSES.length; i += 1) {
		const status = SUBSCRIPTION_STATUSES[i];
		const periodStart = EPOCH - (20 - i) * DAY_MS;
		const periodEnd = periodStart + 30 * DAY_MS;
		const sendInvoice = i % 5 === 4;
		const canceled = status === "CANCELED";
		const paused = status === "PAUSED";
		rows.push([
			uuidFor(SUBSCRIPTION, i),
			uuidFor(CUSTOMER, i),
			status,
			iso(periodStart),
			iso(periodEnd),
			status === "TRIALING" ? iso(periodStart) : null,
			status === "TRIALING" ? iso(periodStart + 14 * DAY_MS) : null,
			canceled,
			canceled ? iso(periodStart + 4 * DAY_MS) : null,
			sendInvoice ? "SEND_INVOICE" : "CHARGE_AUTOMATICALLY",
			sendInvoice ? 7 : null,
			canceled ? iso(periodStart + 4 * DAY_MS) : null,
			i === 3 ? 45_000 : 0,
			JSON.stringify({
				plan: PRODUCT_NAMES[i % PRODUCT_NAMES.length],
				seats: 1 + (i % 4),
				dunning: {
					attempts: i === 3 ? 2 : 0,
					nextStep: i === 3 ? "retry" : null,
				},
			}),
			iso(periodStart - 60 * DAY_MS),
			iso(periodStart + 2 * DAY_MS),
			paused ? iso(periodStart + 6 * DAY_MS) : null,
			paused ? iso(periodEnd + 10 * DAY_MS) : null,
		]);
	}
	await insertRows("subscriptions", columns, rows);
};

/** The `payment_intent_status` enum values this fixture exercises. */
type IntentStatus =
	| "SUCCEEDED"
	| "PROCESSING"
	| "REQUIRES_CONFIRMATION"
	| "REQUIRES_ACTION"
	| "FAILED"
	| "CANCELED";

const INTENT_STATUSES: IntentStatus[] = [
	"SUCCEEDED",
	"SUCCEEDED",
	"PROCESSING",
	"REQUIRES_CONFIRMATION",
	"FAILED",
	"REQUIRES_ACTION",
	"SUCCEEDED",
	"CANCELED",
];

const INTENT_COUNT = 60;

/** Per-intent facts the invoice and transaction seeds need to stay consistent. */
const intentStatus: IntentStatus[] = [];
const intentAmount: number[] = [];
const intentCustomer: number[] = [];
const intentCreatedAt: number[] = [];

const seedPaymentIntents = async () => {
	const columns = [
		"id",
		"customer_id",
		"amount",
		"currency",
		"phone_number",
		"payment_provider",
		"status",
		"subscription_id",
		"provider_transaction_id",
		"provider_metadata",
		"idempotency_key",
		"description",
		"last_error",
		"metadata",
		"completed_at",
		"canceled_at",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < INTENT_COUNT; i += 1) {
		const status = INTENT_STATUSES[i % INTENT_STATUSES.length];
		const customer = (i * 7) % 40;
		const amount = 25_000 + ((i * 37_500) % 1_175_000);
		const createdAt = EPOCH - (INTENT_COUNT - i) * 8 * HOUR_MS;
		const subscription = i % 6 === 0 && i / 6 < 10 ? i / 6 : null;
		const settled = status === "SUCCEEDED" || status === "PROCESSING";
		intentStatus.push(status);
		intentAmount.push(amount);
		intentCustomer.push(customer);
		intentCreatedAt.push(createdAt);
		rows.push([
			uuidFor(PAYMENT_INTENT, i),
			uuidFor(CUSTOMER, customer),
			amount,
			"KES",
			`+2547${(10_000_000 + customer * 137_021).toString()}`,
			"DARAJA",
			status,
			subscription === null ? null : uuidFor(SUBSCRIPTION, subscription),
			settled ? `ws_CO_${(2_600_000 + i * 811).toString()}` : null,
			JSON.stringify({
				provider: "DARAJA",
				stkPush: {
					merchantRequestId: `MR-${41_000 + i}`,
					checkoutRequestId: `CR-${78_000 + i}`,
					accountReference: `ACME-${1_000 + i}`,
				},
				callback: { received: settled, attempts: settled ? 1 : 0 },
			}),
			`pi_idem_${i.toString().padStart(4, "0")}`,
			`Payment for order ACME-${1_000 + i}`,
			status === "FAILED"
				? JSON.stringify({
						code: "provider_declined",
						message: "The subscriber has insufficient funds.",
						provider: { resultCode: 1, resultDesc: "Insufficient balance" },
					})
				: null,
			JSON.stringify({ channel: i % 3 === 0 ? "ussd" : "app", retryOf: null }),
			status === "SUCCEEDED" ? iso(createdAt + 90_000) : null,
			status === "CANCELED" ? iso(createdAt + 600_000) : null,
			iso(createdAt),
			iso(createdAt + 120_000),
		]);
	}
	await insertRows("payment_intents", columns, rows);
};

const INVOICE_STATUSES = [
	"PAID",
	"PAID",
	"OPEN",
	"DRAFT",
	"VOID",
	"PAID",
	"UNCOLLECTIBLE",
	"OPEN",
	"PAID",
	"OPEN",
	"PAID",
	"DRAFT",
	"PAID",
	"OPEN",
	"VOID",
	"PAID",
	"PAID",
	"OPEN",
	"UNCOLLECTIBLE",
	"PAID",
];

const seedInvoices = async () => {
	const succeeded: number[] = [];
	for (let i = 0; i < intentStatus.length; i += 1) {
		if (intentStatus[i] === "SUCCEEDED") {
			succeeded.push(i);
		}
	}

	const columns = [
		"id",
		"number",
		"payment_intent_id",
		"customer_id",
		"subscription_id",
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
		"auto_advance",
		"attempt_count",
		"next_payment_attempt",
		"customer_name",
		"customer_email",
		"customer_phone",
		"payment_token",
		"description",
		"metadata",
		"finalized_at",
		"paid_at",
		"voided_at",
		"marked_uncollectible_at",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < INVOICE_STATUSES.length; i += 1) {
		const status = INVOICE_STATUSES[i];
		const customer = i < 10 ? i : (i * 3) % 40;
		const first = FIRST_NAMES[customer % FIRST_NAMES.length];
		const last = LAST_NAMES[(customer * 7) % LAST_NAMES.length];
		const subtotal = 120_000 + i * 37_500;
		const tax = Math.round(subtotal * 0.16);
		const discount = i % 4 === 0 ? 20_000 : 0;
		const total = subtotal + tax - discount;
		const paid = status === "PAID";
		const amountPaid = paid ? total : 0;
		const periodStart = EPOCH - (30 - i) * DAY_MS;
		const intent = paid ? succeeded[i % succeeded.length] : null;
		rows.push([
			uuidFor(INVOICE, i),
			`INV-${1_001 + i}`,
			intent === null ? null : uuidFor(PAYMENT_INTENT, intent),
			uuidFor(CUSTOMER, customer),
			i < 10 ? uuidFor(SUBSCRIPTION, i) : null,
			status,
			subtotal,
			tax,
			discount,
			total,
			amountPaid,
			total - amountPaid,
			"KES",
			iso(periodStart),
			iso(periodStart + 30 * DAY_MS),
			iso(periodStart + 37 * DAY_MS),
			i % 5 === 4 ? "SEND_INVOICE" : "CHARGE_AUTOMATICALLY",
			status !== "DRAFT",
			status === "UNCOLLECTIBLE" ? 4 : paid ? 1 : 0,
			status === "OPEN" ? iso(periodStart + 33 * DAY_MS) : null,
			`${first} ${last}`,
			`${first.toLowerCase()}.${last.toLowerCase()}${customer}@${EMAIL_DOMAINS[customer % EMAIL_DOMAINS.length]}`,
			`+2547${(10_000_000 + customer * 137_021).toString()}`,
			status === "OPEN" ? `tok_${(500_000 + i * 97).toString(36)}` : null,
			`Invoice for billing period starting ${iso(periodStart).slice(0, 10)}`,
			JSON.stringify({
				billingReason: i < 10 ? "subscription_cycle" : "manual",
				lines: [
					{ label: "Subscription", amountMinor: subtotal },
					{ label: "VAT (16%)", amountMinor: tax },
				],
				ledger: { code: `AR-${300 + i}`, currency: "KES" },
			}),
			status === "DRAFT" ? null : iso(periodStart + 30 * DAY_MS),
			paid ? iso(periodStart + 31 * DAY_MS) : null,
			status === "VOID" ? iso(periodStart + 32 * DAY_MS) : null,
			status === "UNCOLLECTIBLE" ? iso(periodStart + 45 * DAY_MS) : null,
			iso(periodStart),
			iso(periodStart + 31 * DAY_MS),
		]);
	}
	await insertRows("invoices", columns, rows);
};

/** Exhaustive intent-status → transaction-status projection. */
const TRANSACTION_STATUS_BY_INTENT = {
	SUCCEEDED: "COMPLETED",
	PROCESSING: "PENDING",
	REQUIRES_CONFIRMATION: "PENDING",
	REQUIRES_ACTION: "PENDING",
	FAILED: "FAILED",
	CANCELED: "REVERSED",
} satisfies Record<IntentStatus, string>;

const seedTransactions = async () => {
	const columns = [
		"id",
		"customer_id",
		"payment_intent_id",
		"amount",
		"currency",
		"type",
		"status",
		"payment_provider",
		"provider_reference",
		"provider_metadata",
		"description",
		"metadata",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < INTENT_COUNT; i += 1) {
		const refund = i % 10 === 9;
		const status = TRANSACTION_STATUS_BY_INTENT[intentStatus[i]];
		const amount = refund
			? Math.max(100, Math.floor(intentAmount[i] / 2))
			: intentAmount[i];
		const createdAt = intentCreatedAt[i] + 150_000;
		rows.push([
			uuidFor(TRANSACTION, i),
			uuidFor(CUSTOMER, intentCustomer[i]),
			uuidFor(PAYMENT_INTENT, i),
			amount,
			"KES",
			refund ? "REFUND" : "PAYMENT",
			refund ? "COMPLETED" : status,
			"DARAJA",
			`DAR${(700_000 + i * 13).toString()}`,
			JSON.stringify({
				receiptNumber: `Q${(5_000_000 + i * 37).toString(36).toUpperCase()}`,
				transactionDate: iso(createdAt).slice(0, 19).replace(/[-:T]/g, ""),
				balance: { available: 0, reserved: 0 },
			}),
			refund
				? `Refund for order ACME-${1_000 + i}`
				: `Charge for order ACME-${1_000 + i}`,
			JSON.stringify({ settlementBatch: `BATCH-${Math.floor(i / 12) + 1}` }),
			iso(createdAt),
			iso(createdAt + 60_000),
		]);
	}
	await insertRows("transactions", columns, rows);
};

/**
 * One SUCCEEDED refund per `i % 10 === 9` intent — the same intents whose
 * transaction is the half-amount REFUND — so the PaymentIntent detail's
 * Refunds list has data in every fixture run.
 */
const seedRefunds = async () => {
	const columns = [
		"id",
		"payment_intent_id",
		"transaction_id",
		"customer_id",
		"amount",
		"currency",
		"reason",
		"status",
		"payment_provider",
		"provider_reference",
		"succeeded_at",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 9; i < INTENT_COUNT; i += 10) {
		// Mirrors the REFUND transaction: half the intent (floor 100), the
		// same DARAJA reference, five minutes after the intent was created.
		const createdAt = intentCreatedAt[i] + 300_000;
		rows.push([
			uuidFor(REFUND, i),
			uuidFor(PAYMENT_INTENT, i),
			uuidFor(TRANSACTION, i),
			uuidFor(CUSTOMER, intentCustomer[i]),
			Math.max(100, Math.floor(intentAmount[i] / 2)),
			"KES",
			"REQUESTED_BY_CUSTOMER",
			"SUCCEEDED",
			"DARAJA",
			`DAR${(700_000 + i * 13).toString()}`,
			iso(createdAt),
			iso(createdAt),
			iso(createdAt + 60_000),
		]);
	}
	await insertRows("refunds", columns, rows);
};

/**
 * One balanced DEBIT/CREDIT group per COMPLETED transaction — the shape
 * `checkLedgerConservation` audits. Both legs of a group carry the same
 * amount, so the per-group DEBIT and CREDIT sums always match.
 */
const seedLedgerEntries = async () => {
	const columns = [
		"id",
		"entry_group_id",
		"account",
		"direction",
		"amount",
		"currency",
		"source_type",
		"source_id",
		"transaction_id",
		"created_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < INTENT_COUNT; i += 1) {
		const refund = i % 10 === 9;
		// A REFUND transaction settles COMPLETED whatever its intent status
		// projected to; for charges only a SUCCEEDED intent gets there.
		if (!refund && intentStatus[i] !== "SUCCEEDED") {
			continue;
		}
		const amount = refund
			? Math.max(100, Math.floor(intentAmount[i] / 2))
			: intentAmount[i];
		const sourceType = refund ? "refund" : "payment_intent";
		const sourceId = refund ? uuidFor(REFUND, i) : uuidFor(PAYMENT_INTENT, i);
		// Double-entry legs: MPESA_CLEARING against the revenue book for
		// charges, against refunds payable for give-backs.
		const legs: Array<[string, string]> = refund
			? [
					["REFUNDS_PAYABLE", "DEBIT"],
					["MPESA_CLEARING", "CREDIT"],
				]
			: [
					["MPESA_CLEARING", "DEBIT"],
					["REVENUE", "CREDIT"],
				];
		const createdAt = iso(intentCreatedAt[i] + 200_000);
		for (const [leg, [account, direction]] of legs.entries()) {
			rows.push([
				uuidFor(LEDGER, i * 2 + leg),
				uuidFor(LEDGER, i),
				account,
				direction,
				amount,
				"KES",
				sourceType,
				sourceId,
				uuidFor(TRANSACTION, i),
				createdAt,
			]);
		}
	}
	await insertRows("ledger_entries", columns, rows);
};

type EventType =
	| "payment_intent.succeeded"
	| "payment_intent.failed"
	| "invoice.paid"
	| "invoice.created"
	| "customer.created"
	| "subscription.updated"
	| "transaction.completed"
	| "webhook_endpoint.updated";

const EVENT_TYPES: EventType[] = [
	"payment_intent.succeeded",
	"payment_intent.failed",
	"invoice.paid",
	"invoice.created",
	"customer.created",
	"subscription.updated",
	"transaction.completed",
	"webhook_endpoint.updated",
];

/** Exhaustive event-type → `object_type` projection. */
const EVENT_OBJECTS = {
	"payment_intent.succeeded": "payment_intent",
	"payment_intent.failed": "payment_intent",
	"invoice.paid": "invoice",
	"invoice.created": "invoice",
	"customer.created": "customer",
	"subscription.updated": "subscription",
	"transaction.completed": "transaction",
	"webhook_endpoint.updated": "webhook_endpoint",
} satisfies Record<EventType, string>;

const EVENT_COUNT = 80;

const DELIVERY_STATUSES = [
	"SUCCEEDED",
	"SUCCEEDED",
	"FAILED",
	"PENDING",
	"RETRYING",
	"PROCESSING",
];

/** Events `0..DELIVERY_COUNT-1` each have one delivery; the rest have none. */
const DELIVERY_COUNT = 50;

/**
 * Delivery `i`, aimed at event `i`. The seeded event counters derive from it
 * the way the SDK's webhook worker writes them: each attempt bumps
 * `delivery_count` and one of `successful_deliveries` / `failed_deliveries`,
 * and stamps `last_delivered_at` / `last_delivery_status` whatever the
 * outcome. A PENDING or PROCESSING delivery has not been attempted yet.
 */
const deliveryPlan = (i: number) => {
	const status = DELIVERY_STATUSES[i % DELIVERY_STATUSES.length];
	const succeeded = status === "SUCCEEDED";
	const createdAt = EPOCH - (DELIVERY_COUNT - i) * 5 * HOUR_MS;
	return {
		status,
		succeeded,
		failed: status === "FAILED",
		attempts: succeeded
			? 1
			: status === "RETRYING"
				? 3
				: status === "FAILED"
					? 5
					: 0,
		createdAt,
		/** The latest attempt; also `delivered_at` when it succeeded. */
		attemptedAt: createdAt + 1_200,
	};
};

const seedEvents = async () => {
	const columns = [
		"id",
		"type",
		"data",
		"object_type",
		"object_id",
		"api_version",
		"idempotency_key",
		"delivery_count",
		"last_delivered_at",
		"last_delivery_status",
		"successful_deliveries",
		"failed_deliveries",
		"request_id",
		"created_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < EVENT_COUNT; i += 1) {
		const type = EVENT_TYPES[i % EVENT_TYPES.length];
		const objectType = EVENT_OBJECTS[type];
		const objectId = uuidFor(PAYMENT_INTENT, i % INTENT_COUNT);
		const createdAt = EPOCH - (EVENT_COUNT - i) * 6 * HOUR_MS;
		const delivery = i < DELIVERY_COUNT ? deliveryPlan(i) : null;
		const attempts = delivery?.attempts ?? 0;
		const successes = delivery?.succeeded === true ? 1 : 0;
		rows.push([
			uuidFor(EVENT, i),
			type,
			JSON.stringify({
				object: {
					id: objectId,
					type: objectType,
					amountMinor: 25_000 + ((i * 37_500) % 1_175_000),
					currency: "KES",
					customer: { id: uuidFor(CUSTOMER, i % 40), country: "KE" },
				},
				previousAttributes: i % 4 === 0 ? { status: "PROCESSING" } : null,
				livemode: false,
			}),
			objectType,
			objectId,
			API_VERSION,
			`evt_idem_${i.toString().padStart(4, "0")}`,
			attempts,
			attempts > 0 && delivery !== null ? iso(delivery.attemptedAt) : null,
			attempts > 0 ? (successes === 1 ? "SUCCEEDED" : "FAILED") : null,
			successes,
			attempts - successes,
			`req_${(900_000 + i * 17).toString(36)}`,
			iso(createdAt),
		]);
	}
	await insertRows("events", columns, rows);
};

const WEBHOOK_ENDPOINTS = [
	{
		path: "primary",
		description: "Primary ledger sync",
		events: [
			"payment_intent.succeeded",
			"payment_intent.failed",
			"invoice.paid",
		],
		eventShape: "snapshot",
		active: true,
	},
	{
		path: "analytics",
		description: "Analytics warehouse ingest",
		events: ["invoice.created", "invoice.paid", "subscription.updated"],
		eventShape: "thin",
		active: true,
	},
	{
		path: "ops-alerts",
		description: "Ops paging for failed charges",
		events: ["payment_intent.failed"],
		eventShape: "snapshot",
		active: true,
	},
	{
		path: "legacy-crm",
		description: "Retired CRM bridge",
		events: ["customer.created"],
		eventShape: "snapshot",
		active: false,
	},
];

const seedWebhookEndpoints = async () => {
	const columns = [
		"id",
		"url",
		"description",
		"enabled_events",
		"is_active",
		"event_shape",
		"api_version",
		"metadata",
		"deleted",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < WEBHOOK_ENDPOINTS.length; i += 1) {
		const endpoint = WEBHOOK_ENDPOINTS[i];
		const createdAt = EPOCH - (200 - i * 15) * DAY_MS;
		rows.push([
			uuidFor(WEBHOOK_ENDPOINT, i),
			`https://hooks.acme.test/senly/${endpoint.path}`,
			endpoint.description,
			JSON.stringify(endpoint.events),
			endpoint.active,
			endpoint.eventShape,
			API_VERSION,
			JSON.stringify({
				owner: i === 3 ? "archived" : "platform-team",
				region: "af-east",
			}),
			false,
			iso(createdAt),
			iso(createdAt + 20 * DAY_MS),
		]);
	}
	await insertRows("webhook_endpoints", columns, rows);
};

const seedWebhookDeliveries = async () => {
	const columns = [
		"id",
		"endpoint_id",
		"event_id",
		"url",
		"payload",
		"headers",
		"status_code",
		"response_body",
		"response_time_ms",
		"error",
		"status",
		"attempts",
		"next_retry_at",
		"delivered_at",
		"trigger",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < DELIVERY_COUNT; i += 1) {
		const endpoint = i % WEBHOOK_ENDPOINTS.length;
		const { status, succeeded, failed, attempts, createdAt, attemptedAt } =
			deliveryPlan(i);
		rows.push([
			uuidFor(WEBHOOK_DELIVERY, i),
			uuidFor(WEBHOOK_ENDPOINT, endpoint),
			uuidFor(EVENT, i),
			`https://hooks.acme.test/senly/${WEBHOOK_ENDPOINTS[endpoint].path}`,
			JSON.stringify({
				id: uuidFor(EVENT, i),
				type: EVENT_TYPES[i % EVENT_TYPES.length],
				apiVersion: API_VERSION,
				data: {
					object: {
						id: uuidFor(PAYMENT_INTENT, i),
						amountMinor: 25_000 + ((i * 37_500) % 1_175_000),
						currency: "KES",
					},
				},
			}),
			JSON.stringify({
				"content-type": "application/json",
				"senly-signature": `t=${Math.floor(createdAt / 1_000)},v1=${(i * 7_919).toString(16)}`,
				"idempotency-key": `evt_idem_${i.toString().padStart(4, "0")}`,
			}),
			succeeded ? 200 : failed ? 502 : null,
			succeeded ? '{"received":true}' : failed ? "Bad Gateway" : null,
			succeeded ? 90 + (i % 60) : failed ? 30_000 : null,
			failed ? "upstream returned 502 after 30s" : null,
			status,
			attempts,
			status === "RETRYING" ? iso(createdAt + 15 * 60_000) : null,
			succeeded ? iso(attemptedAt) : null,
			status === "RETRYING" ? "RETRY" : i % 17 === 0 ? "MANUAL" : "SYSTEM",
			iso(createdAt),
			iso(createdAt + 2_000),
		]);
	}
	await insertRows("webhook_deliveries", columns, rows);
};

const main = async () => {
	const created = await applySchema();
	console.log(
		created
			? "schema: applied packages/senly/tests/support/schema.pg.sql"
			: "schema: already present, reusing the existing database",
	);

	const targets: string[] = [];
	for (const table of SEEDED_TABLES) {
		targets.push(`"${table}"`);
	}
	await pool.query(`truncate table ${targets.join(", ")} cascade`);

	await seedCustomers();
	await seedProducts();
	await seedPrices();
	await seedSubscriptions();
	await seedPaymentIntents();
	await seedInvoices();
	await seedTransactions();
	await seedRefunds();
	await seedEvents();
	await seedWebhookEndpoints();
	await seedWebhookDeliveries();
	await seedLedgerEntries();

	// Studio's table list shows `pg_class.reltuples`, which stays at -1 until
	// the planner has seen the table — without this every freshly seeded table
	// would report an unknown row count.
	await pool.query("analyze");

	console.log("\nseeded rows");
	for (const table of SEEDED_TABLES) {
		const counted = await pool.query<{ total: number }>(
			`select count(*)::int as total from "${table}"`,
		);
		const total = counted.rows[0]?.total ?? 0;
		console.log(`  ${table.padEnd(22)}${total.toString().padStart(5)}`);
	}

	await pool.end();
};

await main();
