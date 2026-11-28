import { createHash } from "node:crypto";

import type { QueryResultRow } from "pg";

import type { Queryable } from "./database";

export interface ExtraSeedContext {
	pool: Queryable;
	mintId: (family: number, index: number, createdAt: number) => string;
	insertRows: (
		table: string,
		columns: string[],
		rows: unknown[][],
	) => Promise<void>;
}

export const SEEDED_EXTRA_TABLES = [
	"agent_identities",
	"agent_authorization_policies",
	"agent_authorization_policy_limits",
	"agent_quotes",
	"agent_orders",
	"agent_order_approvals",
	"discount_prices",
	"discount_customers",
	"usage_records",
	"subscription_schedules",
	"benefits",
	"product_benefits",
	"benefit_files",
	"benefit_grants",
	"license_keys",
	"license_key_activations",
	"customer_meter_credits",
	"customer_meter_credit_consumptions",
	"customer_meter_credit_allocations",
	"customer_meter_credit_remainders",
	"customer_meter_credit_balances",
	"benefit_oauth_links",
	"benefit_fulfillments",
	"payment_receipts",
	"customer_balances",
	"customer_balance_transactions",
	"discount_currency_options",
	"provider_event_records",
	"idempotency_records",
	"audit_logs",
];

const EPOCH = Date.UTC(2026, 0, 5, 9, 0, 0);
const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const LIVE_EXPIRES_AT = Date.UTC(2099, 0, 5, 9, 0, 0);
const API_VERSION = "2026-11-26";
const PAYBILL_SHORT_CODE = "600984";

const AGENT_IDENTITY = 100;
const AGENT_POLICY = 101;
const AGENT_QUOTE = 102;
const AGENT_ORDER = 103;
const AGENT_APPROVAL = 104;
const USAGE_RECORD = 105;
const IDEMPOTENCY_RECORD = 106;
const SESSION_EVENT = 107;
const PAYMENT_RECEIPT = 108;
const PROVIDER_EVENT = 109;
const AUDIT_LOG = 110;
const SUBSCRIPTION_SCHEDULE = 111;
const BENEFIT = 112;
const BENEFIT_GRANT = 113;
const LICENSE_KEY = 114;
const LICENSE_ACTIVATION = 115;
const METER_CREDIT = 116;
const METER_CREDIT_BALANCE = 117;
const METER_CREDIT_CONSUMPTION = 118;
const METER_CREDIT_ALLOCATION = 127;
const METER_CREDIT_REMAINDER = 128;
const BENEFIT_FULFILLMENT = 119;
const OAUTH_LINK = 120;
const BENEFIT_FILE = 121;
const USAGE_RECORD_KEY = 122;
const DISCOUNT_PRICE = 123;
const DISCOUNT_CUSTOMER = 124;
const PRODUCT_BENEFIT = 125;
const BENEFIT_EVENT = 126;
const BALANCE_TRANSACTION = 134;
const BALANCE_INTENT = 135;
const BALANCE_ATTEMPT = 136;
const BALANCE_PAYMENT = 129;
const BALANCE_LEDGER = 130;
const BALANCE_LEDGER_GROUP = 131;
const REVERSAL_REFUND = 132;
const REVERSAL_TRANSACTION = 133;
const USD_PRICE = 210;
const USD_DISCOUNT_OPTION = 211;
const USD_INTENT = 212;
const USD_ATTEMPT = 213;
const USD_RECEIPT = 214;
const USD_TRANSACTION = 215;
const USD_LEDGER = 216;
const USD_LEDGER_GROUP = 217;
const USD_BALANCE_TX = 218;
const CREDITED_RECEIPT_INDEX = 0xf00;
const UNVERIFIED_RECEIPT_INDEX = 0xf01;

let ctx: ExtraSeedContext;
let random: () => number;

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

const RANDOM_SEED = 0xbe_0e_f1;

const iso = (ms: number) => new Date(ms).toISOString();
const toMs = (value: Date | string | number) => new Date(value).getTime();
const serialFor = (family: number, index: number) => family * 1_000_000 + index;
const randomInt = (min: number, max: number) =>
	min + Math.floor(random() * (max - min + 1));
const sha256 = (text: string) =>
	createHash("sha256").update(text).digest("hex");
const base64url = (seed: string, length: number) =>
	createHash("sha512").update(seed).digest("base64url").slice(0, length);

type JsonValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

type JsonObject = { readonly [key: string]: JsonValue };

const stableStringify = (value: JsonValue): string =>
	JSON.stringify(value, (_key, item: JsonValue) =>
		item instanceof Object && !Array.isArray(item)
			? Object.fromEntries(
					Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
				)
			: item,
	) ?? "null";

const stableUuid = (seed: string) => {
	const h = sha256(seed);
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const darajaTime = (ms: number) => iso(ms).slice(0, 19).replace(/[-T:]/g, "");

const fromDarajaTime = (value: string) =>
	Date.UTC(
		Number(value.slice(0, 4)),
		Number(value.slice(4, 6)) - 1,
		Number(value.slice(6, 8)),
		Number(value.slice(8, 10)),
		Number(value.slice(10, 12)),
		Number(value.slice(12, 14)),
	);

const query = async <Row extends QueryResultRow>(
	text: string,
): Promise<Row[]> => (await ctx.pool.query<Row>(text)).rows;

interface CustomerRow {
	id: string;
	first_name: string;
	last_name: string | null;
	email: string;
	phone_number: string | null;
	external_id: string | null;
	deleted: boolean;
	deleted_at: Date | null;
	created_at: Date;
}

interface ProductRow {
	id: string;
	name: string;
	type: string;
	created_at: Date;
}

interface PriceRow {
	id: string;
	product_id: string;
	meter_id: string | null;
	unit_amount: number;
	type: string;
	model: string;
	usage_aggregation: string | null;
	billing_interval: string | null;
	active: boolean;
	archived_at: Date | null;
	created_at: Date;
	updated_at: Date;
}

interface MeterRow {
	id: string;
	slug: string;
	event_name: string;
	active: boolean;
}

interface DiscountRow {
	id: string;
	code: string;
	applies_to_all_prices: boolean;
	applies_to_all_customers: boolean;
	created_at: Date;
}

interface SubscriptionRow {
	id: string;
	customer_id: string;
	status: SubscriptionStatus;
	current_period_start: Date;
	current_period_end: Date;
	canceled_at: Date | null;
	created_at: Date;
}

interface SubscriptionItemRow {
	id: string;
	subscription_id: string;
	price_id: string;
	meter_id: string | null;
	quantity: number;
	created_at: Date;
}

interface PaymentMethodRow {
	id: string;
	customer_id: string;
}

type StkCallback = {
	Body?: {
		stkCallback?: {
			MerchantRequestID?: string;
			CheckoutRequestID?: string;
			ResultCode?: number;
			ResultDesc?: string;
			CallbackMetadata?: { Item?: { Name: string; Value?: string | number }[] };
		};
	};
};

interface PaymentIntentRow {
	id: string;
	customer_id: string;
	amount: number;
	phone_number: string | null;
	status: string;
	subscription_id: string | null;
	invoice_id: string | null;
	provider_transaction_id: string | null;
	provider_metadata: {
		amount?: number;
		callback?: StkCallback;
		merchant_request_id?: string;
	} | null;
	idempotency_key: string | null;
	description: string | null;
	completed_at: Date | null;
	canceled_at: Date | null;
	created_at: Date;
	updated_at: Date;
}

interface TransactionRow {
	id: string;
	payment_intent_id: string;
	type: string;
	status: string;
	provider_reference: string | null;
	provider_metadata: {
		receiptNumber?: string;
		transactionDate?: string;
	} | null;
	created_at: Date;
}

interface InvoiceRow {
	id: string;
	number: string;
	customer_id: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
	status: string;
	total: number;
	amount_paid: number;
	paid_at: Date | null;
	created_at: Date;
	updated_at: Date;
}

interface CheckoutSessionRow {
	id: string;
	customer_id: string;
	status: string;
	mode: string;
	payment_intent_id: string | null;
	agent_order_id: string | null;
	metadata: { orderRef?: string } | null;
	created_at: Date;
	completed_at: Date | null;
}

interface SessionLineRow {
	session_id: string;
	price_id: string;
	quantity: number;
}

interface EventRow {
	id: string;
	type: string;
	object_type: string;
	object_id: string;
	created_at: Date;
}

interface RefundRow {
	id: string;
	payment_intent_id: string;
	amount: number;
	status: string;
	provider_reference: string | null;
	idempotency_key: string | null;
	reason: string;
	created_at: Date;
	succeeded_at: Date | null;
}

interface RedemptionRow {
	discount_id: string;
	customer_id: string;
	created_at: Date;
}

interface DiscountProductRow {
	discount_id: string;
	product_id: string;
}

interface Core {
	customers: CustomerRow[];
	liveCustomers: CustomerRow[];
	customerById: Map<string, CustomerRow>;
	products: ProductRow[];
	productById: Map<string, ProductRow>;
	prices: PriceRow[];
	priceById: Map<string, PriceRow>;
	meters: MeterRow[];
	discounts: DiscountRow[];
	discountProducts: DiscountProductRow[];
	redemptions: RedemptionRow[];
	subscriptions: SubscriptionRow[];
	items: SubscriptionItemRow[];
	paymentMethods: PaymentMethodRow[];
	intents: PaymentIntentRow[];
	intentById: Map<string, PaymentIntentRow>;
	transactions: TransactionRow[];
	invoices: InvoiceRow[];
	sessions: CheckoutSessionRow[];
	sessionLines: SessionLineRow[];
	events: EventRow[];
	refunds: RefundRow[];
}

const byId = <Row extends { id: string }>(rows: Row[]) => {
	const map = new Map<string, Row>();
	for (const row of rows) {
		map.set(row.id, row);
	}
	return map;
};

const loadCore = async (): Promise<Core> => {
	const customers = await query<CustomerRow>(
		`select id, first_name, last_name, email, phone_number, external_id, deleted, deleted_at, created_at
		from customers order by created_at, id`,
	);
	const products = await query<ProductRow>(
		"select id, name, type, created_at from products order by created_at, id",
	);
	const prices = await query<PriceRow>(
		`select id, product_id, meter_id, unit_amount, type, model, usage_aggregation, billing_interval, active, archived_at,
			created_at, updated_at
		from prices order by created_at, id`,
	);
	const intents = await query<PaymentIntentRow>(
		`select pi.id, pi.customer_id, pi.amount,
			coalesce(a.payer_identifier, pi.metadata ->> '_senly_phone_number') as phone_number,
			pi.status, pi.subscription_id, pi.invoice_id,
			a.provider_reference as provider_transaction_id,
			a.raw as provider_metadata,
			pi.idempotency_key, pi.description, pi.completed_at, pi.canceled_at, pi.created_at, pi.updated_at
		from payment_intents pi
		left join payment_attempts a on a.id = pi.latest_attempt_id
		order by pi.created_at, pi.id`,
	);
	return {
		customers,
		liveCustomers: customers.filter((customer) => !customer.deleted),
		customerById: byId(customers),
		products,
		productById: byId(products),
		prices,
		priceById: byId(prices),
		meters: await query<MeterRow>(
			"select id, slug, event_name, active from meters order by created_at, id",
		),
		discounts: await query<DiscountRow>(
			`select id, code, applies_to_all_prices, applies_to_all_customers, created_at
			from discounts where deleted = false order by created_at, id`,
		),
		discountProducts: await query<DiscountProductRow>(
			"select discount_id, product_id from discount_products order by id",
		),
		redemptions: await query<RedemptionRow>(
			"select discount_id, customer_id, created_at from discount_redemptions order by created_at, id",
		),
		subscriptions: await query<SubscriptionRow>(
			`select id, customer_id, status, current_period_start, current_period_end, canceled_at, created_at
			from subscriptions order by created_at, id`,
		),
		items: await query<SubscriptionItemRow>(
			`select id, subscription_id, price_id, meter_id, quantity, created_at
			from subscription_items order by created_at, id`,
		),
		paymentMethods: await query<PaymentMethodRow>(
			"select id, customer_id from payment_methods where deleted = false order by created_at, id",
		),
		intents,
		intentById: byId(intents),
		transactions: await query<TransactionRow>(
			`select id, payment_intent_id, type, status, provider_reference, provider_metadata, created_at
			from transactions order by created_at, id`,
		),
		invoices: await query<InvoiceRow>(
			`select id, number, customer_id, subscription_id, payment_intent_id, status, total, amount_paid, paid_at,
				created_at, updated_at
			from invoices order by created_at, id`,
		),
		sessions: await query<CheckoutSessionRow>(
			`select id, customer_id, status, mode, payment_intent_id, agent_order_id, metadata, created_at, completed_at
			from checkout_sessions order by created_at, id`,
		),
		sessionLines: await query<SessionLineRow>(
			"select session_id, price_id, quantity from checkout_session_line_items order by id",
		),
		events: await query<EventRow>(
			"select id, type, object_type, object_id, created_at from events order by created_at, id",
		),
		refunds: await query<RefundRow>(
			`select id, payment_intent_id, amount, status, provider_reference, idempotency_key, reason, created_at,
				succeeded_at
			from refunds order by created_at, id`,
		),
	};
};

const fullName = (customer: CustomerRow) =>
	customer.last_name === null
		? customer.first_name
		: `${customer.first_name} ${customer.last_name}`;

const handleFor = (customer: CustomerRow) =>
	fullName(customer)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-");

const digitsFor = (seed: string, length: number) => {
	const h = sha256(seed);
	let digits = "";
	for (let i = 0; digits.length < length; i += 1) {
		digits += (Number.parseInt(h.slice(i * 2, i * 2 + 2), 16) % 10).toString();
	}
	return `${(Number(digits[0]) % 9) + 1}${digits.slice(1)}`;
};

const sealed = (seed: string, length: number) =>
	`sb1.${base64url(`${seed}:iv`, 16)}.${base64url(`${seed}:tag`, 22)}.${base64url(`${seed}:ct`, length)}`;

const isPlanProduct = (product: ProductRow | undefined) =>
	product !== undefined && product.name.endsWith(" Plan");

type BenefitProperties = {
	meter_slug?: string;
	units?: number;
	prefix?: string;
	limit_activations?: number;
	expires_days?: number;
	flag?: string;
	guild_id?: string;
	role_id?: string;
	owner?: string;
	repository?: string;
	permission?: string;
	channel_id?: string;
	note?: string;
};

type BenefitType =
	| "CUSTOM"
	| "CREDITS"
	| "LICENSE_KEYS"
	| "FEATURE_FLAG"
	| "FILE_DOWNLOADS"
	| "DISCORD"
	| "GITHUB_REPOSITORY"
	| "SLACK_CONNECT";

interface BenefitSpec {
	type: BenefitType;
	name: string;
	slug: string;
	description: string;
	properties: (core: Core) => BenefitProperties;
	metadata: { team: string; replaced_by?: string };
	deleted?: boolean;
	deactivatedAfterDays?: number;
}

const creditsMeter = (core: Core) =>
	core.meters.find((meter) => meter.event_name === "api.call") ??
	core.meters[0];

const BENEFIT_SPECS: BenefitSpec[] = [
	{
		type: "CREDITS",
		name: "API call credits",
		slug: "api-call-credits",
		description:
			"5,000 prepaid API calls each billing period, used before metered charges.",
		properties: (core) => ({
			meter_slug: creditsMeter(core).slug,
			units: 5000,
		}),
		metadata: { team: "platform" },
	},
	{
		type: "LICENSE_KEYS",
		name: "Point-of-sale app licence",
		slug: "pos-app-licence",
		description: "Activates the Acme POS app on up to three tills for a year.",
		properties: () => ({
			prefix: "ACMEPOS",
			limit_activations: 3,
			expires_days: 365,
		}),
		metadata: { team: "hardware" },
	},
	{
		type: "FEATURE_FLAG",
		name: "Bulk payouts",
		slug: "bulk-payouts",
		description: "Unlocks B2C bulk payouts of up to 500 recipients per batch.",
		properties: () => ({ flag: "bulk_payouts" }),
		metadata: { team: "payments" },
	},
	{
		type: "FILE_DOWNLOADS",
		name: "Integration starter kit",
		slug: "integration-starter-kit",
		description:
			"Integration guide, Postman collection and webhook signature samples.",
		properties: () => ({}),
		metadata: { team: "developer-experience" },
	},
	{
		type: "DISCORD",
		name: "Developer community",
		slug: "developer-community",
		description: "The Builders role in the Acme Developers Discord server.",
		properties: () => ({
			guild_id: "1187425536290619402",
			role_id: "1187431890011750451",
		}),
		metadata: { team: "developer-experience" },
	},
	{
		type: "GITHUB_REPOSITORY",
		name: "SDK source access",
		slug: "sdk-source-access",
		description:
			"Read access to the private acme-payments/acme-sdk repository.",
		properties: () => ({
			owner: "acme-payments",
			repository: "acme-sdk",
			permission: "pull",
		}),
		metadata: { team: "developer-experience" },
	},
	{
		type: "SLACK_CONNECT",
		name: "Shared support channel",
		slug: "shared-support-channel",
		description: "A Slack Connect channel with the Acme support team.",
		properties: () => ({ channel_id: "C07H2LQ8M4R" }),
		metadata: { team: "support" },
	},
	{
		type: "CUSTOM",
		name: "Onboarding call",
		slug: "onboarding-call",
		description: "A 45-minute setup call with a solutions engineer.",
		properties: () => ({
			note: "Book the call within 14 days of purchase at acme.test/onboarding.",
		}),
		metadata: { team: "solutions" },
	},
	{
		type: "FEATURE_FLAG",
		name: "Legacy reports",
		slug: "legacy-reports",
		description: "CSV settlement reports from the 2024 dashboard.",
		properties: () => ({ flag: "legacy_reports" }),
		metadata: { team: "payments", replaced_by: "settlement-exports" },
		deleted: true,
	},
	{
		type: "CUSTOM",
		name: "Quarterly account review",
		slug: "quarterly-account-review",
		description:
			"A quarterly review of payment volumes and failure rates with the support lead.",
		properties: () => ({
			note: "Retired; Priority Support now includes a monthly account report.",
		}),
		metadata: { team: "support" },
		deactivatedAfterDays: 119,
	},
];

const PRODUCT_BENEFIT_SPECS: [RegExp, string[]][] = [
	[/^Starter/, ["developer-community", "integration-starter-kit"]],
	[
		/^Growth/,
		[
			"api-call-credits",
			"developer-community",
			"integration-starter-kit",
			"sdk-source-access",
		],
	],
	[
		/^Scale/,
		[
			"api-call-credits",
			"bulk-payouts",
			"developer-community",
			"sdk-source-access",
			"shared-support-channel",
		],
	],
	[
		/^Enterprise/,
		[
			"api-call-credits",
			"bulk-payouts",
			"sdk-source-access",
			"shared-support-channel",
			"onboarding-call",
		],
	],
	[/Reader/, ["pos-app-licence"]],
	[/Support/, ["shared-support-channel", "quarterly-account-review"]],
	[/Workshop/, ["onboarding-call", "integration-starter-kit"]],
	[/Credits/, ["api-call-credits"]],
];

interface SeededBenefit {
	id: string;
	type: BenefitType;
	name: string;
	slug: string;
	description: string;
	properties: BenefitProperties;
	metadata: BenefitSpec["metadata"];
	active: boolean;
	createdAt: number;
	updatedAt: number;
	deactivatedAt: number | null;
	deletedAt: number | null;
	deleted: boolean;
}

const benefitCreatedAt = (index: number) => EPOCH - (210 - index * 9) * DAY_MS;

const seedBenefits = async (core: Core): Promise<SeededBenefit[]> => {
	const benefits: SeededBenefit[] = [];
	const rows: unknown[][] = [];
	for (let i = 0; i < BENEFIT_SPECS.length; i += 1) {
		const spec = BENEFIT_SPECS[i];
		const createdAt = benefitCreatedAt(i);
		const deletedAt = spec.deleted === true ? createdAt + 120 * DAY_MS : null;
		const deactivatedAt =
			spec.deactivatedAfterDays === undefined
				? null
				: createdAt + spec.deactivatedAfterDays * DAY_MS;
		const updatedAt = deletedAt ?? deactivatedAt ?? createdAt + 2 * DAY_MS;
		const active = spec.deleted !== true && deactivatedAt === null;
		const id = ctx.mintId(BENEFIT, i, createdAt);
		const properties = spec.properties(core);
		benefits.push({
			id,
			type: spec.type,
			name: spec.name,
			slug: spec.slug,
			description: spec.description,
			properties,
			metadata: spec.metadata,
			active,
			createdAt,
			updatedAt,
			deactivatedAt,
			deletedAt,
			deleted: spec.deleted === true,
		});
		auditTrail.push({
			at: createdAt,
			action: "CREATE",
			actor: "API",
			objectType: "benefit",
			objectId: `ben_${id}`,
			changes: { after: { type: spec.type, slug: spec.slug } },
		});
		if (deactivatedAt !== null) {
			auditTrail.push({
				at: deactivatedAt,
				action: "UPDATE",
				actor: "API",
				objectType: "benefit",
				objectId: `ben_${id}`,
				changes: { before: { active: true }, after: { active: false } },
			});
		}
		if (deletedAt !== null) {
			auditTrail.push({
				at: deletedAt,
				action: "DELETE",
				actor: "API",
				objectType: "benefit",
				objectId: `ben_${id}`,
				changes: { before: { slug: spec.slug, active: true } },
			});
		}
		rows.push([
			id,
			spec.type,
			spec.name,
			spec.slug,
			spec.description,
			JSON.stringify(properties),
			active,
			JSON.stringify(spec.metadata),
			spec.deleted === true,
			deletedAt === null ? null : iso(deletedAt),
			iso(createdAt),
			iso(updatedAt),
		]);
	}
	await ctx.insertRows(
		"benefits",
		[
			"id",
			"type",
			"name",
			"slug",
			"description",
			"properties",
			"active",
			"metadata",
			"deleted",
			"deleted_at",
			"created_at",
			"updated_at",
		],
		rows,
	);
	return benefits;
};

const seedProductBenefits = async (
	core: Core,
	benefits: SeededBenefit[],
): Promise<Map<string, SeededBenefit[]>> => {
	const bySlug = new Map<string, SeededBenefit>();
	for (const benefit of benefits) {
		bySlug.set(benefit.slug, benefit);
	}
	const granted = new Map<string, SeededBenefit[]>();
	const rows: unknown[][] = [];
	for (const product of core.products) {
		const spec = PRODUCT_BENEFIT_SPECS.find(([pattern]) =>
			pattern.test(product.name),
		);
		if (spec === undefined) {
			continue;
		}
		const linked: SeededBenefit[] = [];
		for (const slug of spec[1]) {
			const benefit = bySlug.get(slug);
			if (benefit === undefined) {
				continue;
			}
			linked.push(benefit);
			rows.push([
				serialFor(PRODUCT_BENEFIT, rows.length + 1),
				product.id,
				benefit.id,
				iso(Math.max(toMs(product.created_at), benefit.createdAt) + HOUR_MS),
			]);
		}
		granted.set(product.id, linked);
	}
	await ctx.insertRows(
		"product_benefits",
		["id", "product_id", "benefit_id", "created_at"],
		rows,
	);
	return granted;
};

const BENEFIT_FILE_SPECS = [
	{
		filename: "Acme integration guide.pdf",
		size: 2_486_113,
		contentType: "application/pdf",
		version: "2026.1",
	},
	{
		filename: "acme-api.postman_collection.json",
		size: 184_302,
		contentType: "application/json",
		version: "2026.1",
	},
	{
		filename: "webhook-signature-samples.zip",
		size: 61_847,
		contentType: "application/zip",
		version: "1.3.0",
	},
	{
		filename: "Daraja go-live checklist.xlsx",
		size: 38_912,
		contentType:
			"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		version: "2025.4",
	},
];

const seedBenefitFiles = async (benefits: SeededBenefit[]) => {
	const rows: unknown[][] = [];
	for (const benefit of benefits) {
		if (benefit.type !== "FILE_DOWNLOADS") {
			continue;
		}
		for (let i = 0; i < BENEFIT_FILE_SPECS.length; i += 1) {
			const spec = BENEFIT_FILE_SPECS[i];
			const createdAt = benefit.createdAt + (i + 1) * 3 * HOUR_MS;
			const safeName = spec.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
			rows.push([
				ctx.mintId(BENEFIT_FILE, rows.length, createdAt),
				benefit.id,
				`benefits/ben_${benefit.id}/${stableUuid(`file:${spec.filename}`)}/${safeName}`,
				spec.filename,
				spec.size,
				spec.contentType,
				sha256(`${spec.filename}:${spec.version}`),
				JSON.stringify({
					version: spec.version,
					uploaded_by: "dx-team@acme.test",
				}),
				iso(createdAt),
				iso(createdAt),
			]);
		}
	}
	await ctx.insertRows(
		"benefit_files",
		[
			"id",
			"benefit_id",
			"storage_key",
			"filename",
			"size",
			"content_type",
			"checksum",
			"metadata",
			"created_at",
			"updated_at",
		],
		rows,
	);
};

interface SeededGrant {
	id: string;
	benefit: SeededBenefit;
	customer: CustomerRow;
	subscriptionId: string | null;
	intentId: string | null;
	status: string;
	error: string | null;
	metadata: JsonObject;
	createdAt: number;
	updatedAt: number;
	grantedAt: number | null;
	revokedAt: number | null;
	expiresAt: number | null;
}

type SubscriptionStatus =
	| "INCOMPLETE"
	| "INCOMPLETE_EXPIRED"
	| "TRIALING"
	| "ACTIVE"
	| "PAST_DUE"
	| "CANCELED"
	| "UNPAID"
	| "PAUSED";

const GRANT_STATUS_BY_SUBSCRIPTION: Record<SubscriptionStatus, string> = {
	ACTIVE: "GRANTED",
	TRIALING: "GRANTED",
	PAST_DUE: "GRANTED",
	PAUSED: "REVOKED",
	CANCELED: "REVOKED",
	UNPAID: "REVOKED",
	INCOMPLETE_EXPIRED: "REVOKED",
	INCOMPLETE: "PENDING",
};

const FAILED_LICENSE_GRANT = 2;

const LICENSE_GRANT_FAILURE =
	'duplicate key value violates unique constraint "license_keys_key_idx"';

const GRANT_OUTCOMES: {
	slug: string;
	nth: number;
	status: "PENDING" | "FAILED";
	error?: string;
}[] = [
	{
		slug: "api-call-credits",
		nth: 3,
		status: "FAILED",
		error: "canceling statement due to lock timeout",
	},
	{
		slug: "bulk-payouts",
		nth: 2,
		status: "FAILED",
		error: "could not serialize access due to concurrent update",
	},
	{ slug: "api-call-credits", nth: 9, status: "PENDING" },
	{ slug: "sdk-source-access", nth: 5, status: "PENDING" },
	{ slug: "shared-support-channel", nth: 4, status: "PENDING" },
	{ slug: "bulk-payouts", nth: 5, status: "PENDING" },
];

const MANUAL_GRANTS: {
	slug: string;
	customerIndex: number;
	status: "GRANTED" | "REVOKED";
	daysAgo: number;
	expiresInDays: number | null;
	reason: string;
}[] = [
	{
		slug: "bulk-payouts",
		customerIndex: 3,
		status: "GRANTED",
		daysAgo: 12,
		expiresInDays: 30,
		reason: "Pilot of bulk payouts",
	},
	{
		slug: "bulk-payouts",
		customerIndex: 9,
		status: "GRANTED",
		daysAgo: 5,
		expiresInDays: 90,
		reason: "Partner trial",
	},
	{
		slug: "onboarding-call",
		customerIndex: 14,
		status: "GRANTED",
		daysAgo: 2,
		expiresInDays: 7,
		reason: "Complimentary onboarding session",
	},
	{
		slug: "onboarding-call",
		customerIndex: 21,
		status: "GRANTED",
		daysAgo: 20,
		expiresInDays: null,
		reason: "Support goodwill",
	},
	{
		slug: "bulk-payouts",
		customerIndex: 27,
		status: "REVOKED",
		daysAgo: 60,
		expiresInDays: -10,
		reason: "Pilot ended",
	},
];

const seedBenefitGrants = async (
	core: Core,
	productBenefits: Map<string, SeededBenefit[]>,
): Promise<SeededGrant[]> => {
	interface Plan {
		benefit: SeededBenefit;
		customer: CustomerRow;
		subscriptionId: string | null;
		intentId: string | null;
		status: string;
		error: string | null;
		base: number;
		revokeAt: number;
		expiresAt?: number;
		source: { source: string; plan?: string; order?: string; reason?: string };
	}
	const plans: Plan[] = [];

	for (const subscription of core.subscriptions) {
		const customer = core.customerById.get(subscription.customer_id);
		if (customer === undefined) {
			continue;
		}
		const benefits = new Map<string, SeededBenefit>();
		let planName = "";
		for (const item of core.items) {
			if (item.subscription_id !== subscription.id) {
				continue;
			}
			const price = core.priceById.get(item.price_id);
			const product =
				price === undefined
					? undefined
					: core.productById.get(price.product_id);
			if (product === undefined) {
				continue;
			}
			if (planName === "" || isPlanProduct(product)) {
				planName = product.name;
			}
			for (const benefit of productBenefits.get(product.id) ?? []) {
				benefits.set(benefit.id, benefit);
			}
		}
		const intent =
			core.intents.find(
				(row) =>
					row.subscription_id === subscription.id && row.status === "SUCCEEDED",
			) ??
			core.intents.find(
				(row) =>
					row.customer_id === subscription.customer_id &&
					row.status === "SUCCEEDED",
			);
		const created = toMs(subscription.created_at);
		const canceled =
			subscription.canceled_at === null
				? Math.min(created + 45 * DAY_MS, EPOCH - DAY_MS)
				: toMs(subscription.canceled_at);
		for (const benefit of benefits.values()) {
			plans.push({
				benefit,
				customer,
				subscriptionId: subscription.id,
				intentId: intent?.id ?? null,
				status: GRANT_STATUS_BY_SUBSCRIPTION[subscription.status],
				error: null,
				base: created,
				revokeAt: canceled,
				source: { source: "subscription", plan: planName },
			});
		}
	}

	const sessionProducts = new Map<string, Set<string>>();
	for (const line of core.sessionLines) {
		const price = core.priceById.get(line.price_id);
		if (price === undefined) {
			continue;
		}
		const products = sessionProducts.get(line.session_id) ?? new Set<string>();
		products.add(price.product_id);
		sessionProducts.set(line.session_id, products);
	}
	const fullyRefundedAt = (intent: PaymentIntentRow) => {
		let refunded = 0;
		for (const refund of core.refunds) {
			if (
				refund.payment_intent_id !== intent.id ||
				refund.status !== "SUCCEEDED" ||
				refund.succeeded_at === null
			) {
				continue;
			}
			refunded += refund.amount;
			if (refunded >= intent.amount) {
				return toMs(refund.succeeded_at);
			}
		}
		return null;
	};
	let licenseGrants = 0;
	for (const session of core.sessions) {
		if (
			session.mode !== "PAYMENT" ||
			session.status !== "COMPLETE" ||
			session.payment_intent_id === null
		) {
			continue;
		}
		const intent = core.intentById.get(session.payment_intent_id);
		const customer = core.customerById.get(session.customer_id);
		if (
			intent === undefined ||
			intent.status !== "SUCCEEDED" ||
			customer === undefined ||
			customer.deleted
		) {
			continue;
		}
		const benefits = new Map<string, SeededBenefit>();
		for (const productId of sessionProducts.get(session.id) ?? []) {
			for (const benefit of productBenefits.get(productId) ?? []) {
				benefits.set(benefit.id, benefit);
			}
		}
		const base = toMs(intent.completed_at ?? intent.updated_at);
		const refundedAt = fullyRefundedAt(intent);
		for (const benefit of benefits.values()) {
			let failed = false;
			if (benefit.type === "LICENSE_KEYS") {
				failed = licenseGrants === FAILED_LICENSE_GRANT;
				licenseGrants += 1;
			}
			plans.push({
				benefit,
				customer,
				subscriptionId: null,
				intentId: intent.id,
				status: failed ? "FAILED" : refundedAt !== null ? "REVOKED" : "GRANTED",
				error: failed ? LICENSE_GRANT_FAILURE : null,
				base,
				revokeAt: refundedAt ?? EPOCH,
				source: {
					source: "checkout",
					order: intent.description ?? `Order for ${fullName(customer)}`,
				},
			});
		}
	}

	plans.sort((a, b) => a.base - b.base);
	const grantedSeen = new Map<string, number>();
	for (const plan of plans) {
		if (plan.subscriptionId === null || plan.status !== "GRANTED") {
			continue;
		}
		const nth = (grantedSeen.get(plan.benefit.slug) ?? 0) + 1;
		grantedSeen.set(plan.benefit.slug, nth);
		const outcome = GRANT_OUTCOMES.find(
			(entry) => entry.slug === plan.benefit.slug && entry.nth === nth,
		);
		if (outcome !== undefined) {
			plan.status = outcome.status;
			plan.error = outcome.error ?? null;
		}
	}
	const benefitBySlug = new Map<string, SeededBenefit>();
	for (const benefits of productBenefits.values()) {
		for (const benefit of benefits) {
			benefitBySlug.set(benefit.slug, benefit);
		}
	}
	for (const spec of MANUAL_GRANTS) {
		const benefit = benefitBySlug.get(spec.slug);
		const customer = core.liveCustomers[spec.customerIndex];
		if (benefit === undefined || customer === undefined) {
			throw new Error(
				`studio fixture: manual grant ${spec.slug} needs its benefit and customer ${spec.customerIndex}`,
			);
		}
		plans.push({
			benefit,
			customer,
			subscriptionId: null,
			intentId: null,
			status: spec.status,
			error: null,
			base: EPOCH - spec.daysAgo * DAY_MS,
			revokeAt:
				spec.expiresInDays === null
					? EPOCH
					: EPOCH + spec.expiresInDays * DAY_MS,
			...(spec.expiresInDays === null
				? {}
				: { expiresAt: EPOCH + spec.expiresInDays * DAY_MS }),
			source: { source: "manual", reason: spec.reason },
		});
	}
	const grants: SeededGrant[] = [];
	const rows: unknown[][] = [];
	for (let i = 0; i < plans.length; i += 1) {
		const plan = plans[i];
		const createdAt = plan.base + MINUTE_MS + i * SECOND_MS;
		const grantedAt =
			plan.status === "GRANTED" || plan.status === "REVOKED"
				? createdAt + 2 * SECOND_MS
				: null;
		const revokedAt =
			plan.status === "REVOKED"
				? Math.max(plan.revokeAt, createdAt + HOUR_MS)
				: null;
		const updatedAt = revokedAt ?? grantedAt ?? createdAt + 5 * SECOND_MS;
		const id = ctx.mintId(BENEFIT_GRANT, i, createdAt);
		grants.push({
			id,
			benefit: plan.benefit,
			customer: plan.customer,
			subscriptionId: plan.subscriptionId,
			intentId: plan.intentId,
			status: plan.status,
			error: plan.error,
			metadata: plan.source,
			createdAt,
			updatedAt,
			grantedAt,
			revokedAt,
			expiresAt: plan.expiresAt ?? null,
		});
		rows.push([
			id,
			plan.benefit.id,
			plan.customer.id,
			plan.subscriptionId,
			plan.intentId,
			plan.status,
			grantedAt === null ? null : iso(grantedAt),
			revokedAt === null ? null : iso(revokedAt),
			plan.expiresAt === undefined ? null : iso(plan.expiresAt),
			JSON.stringify(plan.benefit.properties),
			plan.error,
			JSON.stringify(plan.source),
			iso(createdAt),
			iso(updatedAt),
		]);
	}
	await ctx.insertRows(
		"benefit_grants",
		[
			"id",
			"benefit_id",
			"customer_id",
			"subscription_id",
			"payment_intent_id",
			"status",
			"granted_at",
			"revoked_at",
			"expires_at",
			"properties",
			"error",
			"metadata",
			"created_at",
			"updated_at",
		],
		rows,
	);
	return grants;
};

const LICENSE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const licenseSegment = () => {
	let segment = "";
	for (let i = 0; i < 6; i += 1) {
		segment += LICENSE_ALPHABET[Math.floor(random() * LICENSE_ALPHABET.length)];
	}
	return segment;
};

const ACTIVATION_LABELS = [
	"Till 1 – Westlands",
	"Till 2 – Westlands",
	"Back office laptop",
];

const seedLicenseKeys = async (grants: SeededGrant[]) => {
	const keyRows: unknown[][] = [];
	const activationRows: unknown[][] = [];
	for (const grant of grants) {
		if (grant.benefit.type !== "LICENSE_KEYS" || grant.grantedAt === null) {
			continue;
		}
		const k = keyRows.length;
		const prefix = grant.benefit.properties.prefix ?? "SENLY";
		const limit = grant.benefit.properties.limit_activations ?? 3;
		const segments = [licenseSegment(), licenseSegment(), licenseSegment()];
		const status =
			grant.status === "REVOKED" ? "REVOKED" : k === 3 ? "DISABLED" : "GRANTED";
		const createdAt = grant.grantedAt + SECOND_MS;
		const lastUse =
			status === "GRANTED"
				? EPOCH - (k + 1) * 3 * HOUR_MS
				: (grant.revokedAt ?? createdAt + 9 * DAY_MS) - HOUR_MS;
		const validations = 40 + k * 17;
		const id = ctx.mintId(LICENSE_KEY, k, createdAt);
		keyRows.push([
			id,
			grant.id,
			grant.customer.id,
			`${prefix}-${segments.join("-")}`,
			`${prefix}-${segments[0]}-••••••-••••••`,
			status,
			limit,
			validations - 5,
			100_000,
			validations,
			iso(lastUse),
			iso(grant.grantedAt + 365 * DAY_MS),
			JSON.stringify(
				status === "DISABLED"
					? {
							reader_serial: `AR2-${segments[1]}`,
							disabled_reason: "Reader reported stolen",
						}
					: { reader_serial: `AR2-${segments[1]}` },
			),
			iso(createdAt),
			iso(status === "GRANTED" ? lastUse : (grant.revokedAt ?? lastUse)),
		]);
		const activations = 1 + (k % limit);
		for (let a = 0; a < activations; a += 1) {
			const activatedAt = createdAt + (a + 1) * 2 * HOUR_MS;
			const deleted = status === "REVOKED" || (a === 1 && k % 2 === 0);
			const deletedAt = deleted
				? (grant.revokedAt ?? activatedAt + 12 * DAY_MS)
				: null;
			activationRows.push([
				ctx.mintId(LICENSE_ACTIVATION, activationRows.length, activatedAt),
				id,
				ACTIVATION_LABELS[a],
				JSON.stringify({ device_id: `AR2-${segments[a]}` }),
				JSON.stringify({
					app_version: a === 2 ? "3.3.8" : "3.4.1",
					platform: a === 2 ? "windows" : "android",
				}),
				deleted,
				deletedAt === null ? null : iso(deletedAt),
				iso(activatedAt),
				iso(deletedAt ?? activatedAt),
			]);
		}
	}
	await ctx.insertRows(
		"license_keys",
		[
			"id",
			"benefit_grant_id",
			"customer_id",
			"key",
			"display_key",
			"status",
			"limit_activations",
			"usage",
			"limit_usage",
			"validations",
			"last_validated_at",
			"expires_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		keyRows,
	);
	await ctx.insertRows(
		"license_key_activations",
		[
			"id",
			"license_key_id",
			"label",
			"conditions",
			"meta",
			"deleted",
			"deleted_at",
			"created_at",
			"updated_at",
		],
		activationRows,
	);
};

const seedMeterCredits = async (core: Core, grants: SeededGrant[]) => {
	const meter = creditsMeter(core);
	if (meter === undefined) {
		return;
	}
	interface SeededCredit {
		id: string;
		index: number;
		createdAt: number;
		expiresAt: number | null;
		remaining: number;
		updatedAt: number;
	}
	interface Ledger {
		customer: CustomerRow;
		credits: SeededCredit[];
		credited: number;
		consumed: number;
		updatedAt: number;
	}
	const creditExpiry = (createdAt: number, days: number) => {
		const expiresAt = createdAt + days * DAY_MS;
		return expiresAt > EPOCH ? expiresAt : EPOCH + 30 * DAY_MS;
	};
	const ledgers = new Map<string, Ledger>();
	const creditRows: unknown[][] = [];
	for (const grant of grants) {
		if (grant.benefit.type !== "CREDITS" || grant.grantedAt === null) {
			continue;
		}
		const index = creditRows.length;
		const units = grant.benefit.properties.units ?? 5000;
		const createdAt = grant.grantedAt + SECOND_MS;
		const expiresAt =
			index % 3 === 2
				? creditExpiry(createdAt, 90)
				: index === 0
					? creditExpiry(createdAt, 400)
					: null;
		const credit: SeededCredit = {
			id: ctx.mintId(METER_CREDIT, index, createdAt),
			index,
			createdAt,
			expiresAt,
			remaining: units,
			updatedAt: createdAt,
		};
		creditRows.push([
			credit.id,
			grant.customer.id,
			meter.id,
			units,
			grant.id,
			`Credits from benefit ${grant.benefit.slug}`,
			expiresAt === null ? null : iso(expiresAt),
			iso(createdAt),
		]);
		const ledger = ledgers.get(grant.customer.id) ?? {
			customer: grant.customer,
			credits: [],
			credited: 0,
			consumed: 0,
			updatedAt: createdAt,
		};
		ledger.credits.push(credit);
		ledger.credited += units;
		ledger.updatedAt = Math.max(ledger.updatedAt, createdAt);
		ledgers.set(grant.customer.id, ledger);
	}

	const consumptionRows: unknown[][] = [];
	const allocationRows: unknown[][] = [];
	for (const ledger of ledgers.values()) {
		const pool = [...ledger.credits].sort(
			(a, b) =>
				(a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) ||
				a.createdAt - b.createdAt ||
				a.index - b.index,
		);
		for (const invoice of core.invoices) {
			if (
				invoice.customer_id !== ledger.customer.id ||
				invoice.status === "DRAFT" ||
				invoice.status === "VOID"
			) {
				continue;
			}
			const createdAt = toMs(invoice.created_at) + 30 * SECOND_MS;
			const amount = Math.min(
				ledger.credited - ledger.consumed,
				900 + ((consumptionRows.length * 613) % 2400),
			);
			if (amount <= 0) {
				continue;
			}
			const consumptionId = ctx.mintId(
				METER_CREDIT_CONSUMPTION,
				consumptionRows.length,
				createdAt,
			);
			consumptionRows.push([
				consumptionId,
				ledger.customer.id,
				meter.id,
				invoice.id,
				amount,
				`meter-credit:${invoice.id}:${meter.id}`,
				iso(createdAt),
			]);
			let left = amount;
			for (const credit of pool) {
				if (left === 0) {
					break;
				}
				const drawn = Math.min(credit.remaining, left);
				if (drawn <= 0) {
					continue;
				}
				credit.remaining -= drawn;
				credit.updatedAt = createdAt;
				left -= drawn;
				allocationRows.push([
					ctx.mintId(METER_CREDIT_ALLOCATION, allocationRows.length, createdAt),
					consumptionId,
					credit.id,
					ledger.customer.id,
					meter.id,
					drawn,
					iso(createdAt),
				]);
			}
			ledger.consumed += amount;
			ledger.updatedAt = Math.max(ledger.updatedAt, createdAt);
		}
	}

	const remainderRows: unknown[][] = [];
	for (const ledger of ledgers.values()) {
		for (const credit of ledger.credits) {
			remainderRows.push([
				ctx.mintId(METER_CREDIT_REMAINDER, credit.index, credit.updatedAt),
				credit.id,
				ledger.customer.id,
				meter.id,
				null,
				credit.remaining,
				0,
				0,
				0,
				credit.expiresAt === null ? null : iso(credit.expiresAt),
				credit.remaining > 0 && credit.expiresAt !== null
					? iso(credit.expiresAt)
					: null,
				iso(credit.updatedAt),
			]);
		}
	}

	const balanceRows: unknown[][] = [];
	for (const ledger of ledgers.values()) {
		balanceRows.push([
			ctx.mintId(METER_CREDIT_BALANCE, balanceRows.length, ledger.updatedAt),
			ledger.customer.id,
			meter.id,
			ledger.credits.reduce((sum, credit) => sum + credit.remaining, 0),
			iso(ledger.updatedAt),
		]);
	}

	await ctx.insertRows(
		"customer_meter_credits",
		[
			"id",
			"customer_id",
			"meter_id",
			"amount",
			"benefit_grant_id",
			"description",
			"expires_at",
			"created_at",
		],
		creditRows,
	);
	await ctx.insertRows(
		"customer_meter_credit_consumptions",
		[
			"id",
			"customer_id",
			"meter_id",
			"invoice_id",
			"amount",
			"idempotency_key",
			"created_at",
		],
		consumptionRows,
	);
	await ctx.insertRows(
		"customer_meter_credit_allocations",
		[
			"id",
			"consumption_id",
			"customer_meter_credit_id",
			"customer_id",
			"meter_id",
			"amount",
			"created_at",
		],
		allocationRows,
	);
	await ctx.insertRows(
		"customer_meter_credit_remainders",
		[
			"id",
			"customer_meter_credit_id",
			"customer_id",
			"meter_id",
			"test_clock_id",
			"remaining",
			"revoked",
			"restores",
			"balance_sequence",
			"expires_at",
			"expiry_due_at",
			"updated_at",
		],
		remainderRows,
	);
	await ctx.insertRows(
		"customer_meter_credit_balances",
		["id", "customer_id", "meter_id", "available", "updated_at"],
		balanceRows,
	);
};

type FulfillmentProvider = "DISCORD" | "GITHUB_REPOSITORY" | "SLACK_CONNECT";

const FULFILLMENT_PROVIDERS: FulfillmentProvider[] = [
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
];

const isFulfillmentProvider = (type: string): type is FulfillmentProvider =>
	(FULFILLMENT_PROVIDERS as string[]).includes(type);

const RETRY_ERRORS: Record<FulfillmentProvider, string> = {
	DISCORD: "Discord API 429: You are being rate limited.",
	GITHUB_REPOSITORY: "GitHub API 502: Server Error",
	SLACK_CONNECT: "Slack API error: ratelimited",
};

const DELIVERY_FAILURES: Record<
	FulfillmentProvider,
	{ nth: number; error: string }
> = {
	DISCORD: { nth: 3, error: "Discord API 403: Missing Permissions" },
	GITHUB_REPOSITORY: {
		nth: 2,
		error: "GitHub API 403: Resource not accessible by integration",
	},
	SLACK_CONNECT: { nth: 2, error: "Slack API error: restricted_action" },
};

const DELIVERY_RUN_MS = 30 * SECOND_MS;
const SWEEP_INTERVAL_MS = 15 * MINUTE_MS;
const MAX_DELIVERY_ATTEMPTS = 10;
const MAX_DELIVERY_PENDING_MS = 30 * DAY_MS;

interface FulfillmentState {
	status: "PENDING" | "DELIVERED" | "FAILED" | "REVOCATION_REQUIRED";
	externalRef: string | null;
	attempts: number;
	lastError: string | null;
	deliveredAt: number | null;
	updatedAt: number;
}

interface SeededFulfillment extends FulfillmentState {
	id: string;
	grant: SeededGrant;
	provider: FulfillmentProvider;
	metadata: JsonObject;
	createdAt: number;
	history: {
		type: "delivered" | "failed" | "manual_revocation_required";
		state: FulfillmentState;
	}[];
}

const awaitingDelivery = (grants: SeededGrant[]) => {
	const awaiting = new Set<string>();
	for (const provider of FULFILLMENT_PROVIDERS) {
		const ofType = grants.filter(
			(grant) =>
				grant.benefit.type === provider &&
				(grant.status === "GRANTED" || grant.status === "REVOKED"),
		);
		const perCustomer = new Map<string, number>();
		for (const grant of ofType) {
			perCustomer.set(
				grant.customer.id,
				(perCustomer.get(grant.customer.id) ?? 0) + 1,
			);
		}
		const newest = ofType
			.filter(
				(grant) =>
					grant.status === "GRANTED" &&
					perCustomer.get(grant.customer.id) === 1 &&
					grant.createdAt > EPOCH - MAX_DELIVERY_PENDING_MS,
			)
			.sort((a, b) => b.createdAt - a.createdAt)[0];
		if (newest !== undefined) {
			awaiting.add(newest.id);
		}
	}
	return awaiting;
};

const seedBenefitDelivery = async (
	grants: SeededGrant[],
): Promise<SeededFulfillment[]> => {
	const discordId = (customer: CustomerRow) =>
		digitsFor(`discord:${customer.id}`, 18);
	const githubId = (customer: CustomerRow) =>
		digitsFor(`github:${customer.id}`, 8);

	const awaiting = awaitingDelivery(grants);
	const linkRows: unknown[][] = [];
	const linked = new Set<string>();
	const fulfillmentRows: unknown[][] = [];
	const fulfillments: SeededFulfillment[] = [];
	const grantedSeen = new Map<FulfillmentProvider, number>();
	for (const grant of grants) {
		const provider = grant.benefit.type;
		if (!isFulfillmentProvider(provider)) {
			continue;
		}
		if (grant.status !== "GRANTED" && grant.status !== "REVOKED") {
			continue;
		}
		const { customer, benefit } = grant;
		const waiting = awaiting.has(grant.id);
		const linkKey = `${customer.id}:${provider}`;
		if (provider !== "SLACK_CONNECT" && !waiting && !linked.has(linkKey)) {
			linked.add(linkKey);
			const createdAt = grant.createdAt - 20 * SECOND_MS;
			const isDiscord = provider === "DISCORD";
			const tokenSeed = `${linkKey}:token`;
			linkRows.push([
				ctx.mintId(OAUTH_LINK, linkRows.length, createdAt),
				customer.id,
				provider,
				isDiscord ? discordId(customer) : githubId(customer),
				isDiscord
					? handleFor(customer).replace(/-/g, ".")
					: handleFor(customer),
				sealed(tokenSeed, 40),
				sealed(`${tokenSeed}:refresh`, 40),
				isDiscord ? "identify guilds.join" : "read:user",
				iso(isDiscord ? EPOCH + 6 * DAY_MS : EPOCH + 180 * DAY_MS),
				JSON.stringify(
					isDiscord
						? { locale: "en-GB", global_name: fullName(customer) }
						: { profile_url: `https://github.com/${handleFor(customer)}` },
				),
				iso(createdAt),
				iso(EPOCH - (linkRows.length % 9) * DAY_MS),
			]);
		}

		const n = fulfillments.length;
		const createdAt = grant.createdAt + 3 * SECOND_MS;
		const history: SeededFulfillment["history"] = [];
		let state: FulfillmentState;
		let failed = false;
		if (!waiting && grant.status === "GRANTED") {
			const nth = (grantedSeen.get(provider) ?? 0) + 1;
			grantedSeen.set(provider, nth);
			failed = nth === DELIVERY_FAILURES[provider].nth;
		}
		if (waiting) {
			state = {
				status: "PENDING",
				externalRef: null,
				attempts: 0,
				lastError: null,
				deliveredAt: null,
				updatedAt: createdAt,
			};
		} else if (failed) {
			const failedRun = (attempt: number): FulfillmentState => ({
				status: "FAILED",
				externalRef: null,
				attempts: attempt,
				lastError: DELIVERY_FAILURES[provider].error,
				deliveredAt: null,
				updatedAt:
					createdAt + DELIVERY_RUN_MS + (attempt - 1) * SWEEP_INTERVAL_MS,
			});
			for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt++) {
				history.push({ type: "failed", state: failedRun(attempt) });
			}
			state = failedRun(MAX_DELIVERY_ATTEMPTS);
		} else {
			const retried = n % 4 === 3;
			const retryError = RETRY_ERRORS[provider];
			if (retried) {
				history.push({
					type: "failed",
					state: {
						status: "FAILED",
						externalRef: null,
						attempts: 1,
						lastError: retryError,
						deliveredAt: null,
						updatedAt: createdAt + DELIVERY_RUN_MS,
					},
				});
			}
			const deliveredAt = createdAt + (retried ? 2 : 1) * DELIVERY_RUN_MS;
			state = {
				status: "DELIVERED",
				externalRef:
					provider === "DISCORD"
						? discordId(customer)
						: provider === "GITHUB_REPOSITORY"
							? handleFor(customer)
							: `I07${base64url(`slack:${grant.id}`, 8)
									.toUpperCase()
									.replace(/[^A-Z0-9]/g, "Q")}`,
				attempts: retried ? 1 : 0,
				lastError: retried ? retryError : null,
				deliveredAt,
				updatedAt: deliveredAt,
			};
			history.push({ type: "delivered", state });
			if (
				provider === "SLACK_CONNECT" &&
				grant.status === "REVOKED" &&
				grant.revokedAt !== null
			) {
				state = {
					...state,
					status: "REVOCATION_REQUIRED",
					updatedAt: grant.revokedAt,
				};
				history.push({ type: "manual_revocation_required", state });
			} else if (grant.status === "REVOKED" && grant.revokedAt !== null) {
				const sweptAt =
					grant.revokedAt + SWEEP_INTERVAL_MS + (n % 15) * MINUTE_MS;
				state =
					sweptAt <= EPOCH
						? {
								...state,
								status: "FAILED",
								attempts: MAX_DELIVERY_ATTEMPTS,
								lastError: "benefit grant is REVOKED",
								updatedAt: sweptAt,
							}
						: { ...state, status: "PENDING", updatedAt: grant.revokedAt };
			}
		}
		const metadata =
			provider === "DISCORD"
				? {
						guild_id: benefit.properties.guild_id,
						role_id: benefit.properties.role_id,
					}
				: provider === "GITHUB_REPOSITORY"
					? {
							repository: `${String(benefit.properties.owner)}/${String(benefit.properties.repository)}`,
							permission: benefit.properties.permission,
						}
					: {
							channel_id: benefit.properties.channel_id,
							invite_email: customer.email,
						};
		const id = ctx.mintId(BENEFIT_FULFILLMENT, n, createdAt);
		fulfillments.push({
			...state,
			id,
			grant,
			provider,
			metadata,
			createdAt,
			history,
		});
		fulfillmentRows.push([
			id,
			grant.id,
			provider,
			state.status,
			state.externalRef,
			state.attempts,
			state.lastError,
			state.deliveredAt === null ? null : iso(state.deliveredAt),
			JSON.stringify(metadata),
			iso(createdAt),
			iso(state.updatedAt),
		]);
	}
	await ctx.insertRows(
		"benefit_oauth_links",
		[
			"id",
			"customer_id",
			"provider",
			"external_id",
			"external_username",
			"access_token",
			"refresh_token",
			"scopes",
			"expires_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		linkRows,
	);
	await ctx.insertRows(
		"benefit_fulfillments",
		[
			"id",
			"benefit_grant_id",
			"provider",
			"status",
			"external_ref",
			"attempts",
			"last_error",
			"delivered_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		fulfillmentRows,
	);
	return fulfillments;
};

const unixSeconds = (ms: number) => Math.floor(ms / SECOND_MS);

const benefitPayload = (
	benefit: SeededBenefit,
	active: boolean,
	updatedAt: number,
): JsonObject => ({
	id: `ben_${benefit.id}`,
	object: "benefit",
	type: benefit.type,
	name: benefit.name,
	slug: benefit.slug,
	description: benefit.description,
	properties: benefit.properties,
	active,
	metadata: benefit.metadata,
	created_at: unixSeconds(benefit.createdAt),
	updated_at: unixSeconds(updatedAt),
});

const grantPayload = (
	grant: SeededGrant,
	status: string,
	updatedAt: number,
): JsonObject => ({
	id: `bgr_${grant.id}`,
	object: "benefit_grant",
	benefit_id: `ben_${grant.benefit.id}`,
	customer_id: `cus_${grant.customer.id}`,
	subscription_id:
		grant.subscriptionId === null ? null : `sub_${grant.subscriptionId}`,
	payment_intent_id: grant.intentId === null ? null : `pi_${grant.intentId}`,
	status,
	granted_at: grant.grantedAt === null ? null : unixSeconds(grant.grantedAt),
	revoked_at:
		status === "REVOKED" && grant.revokedAt !== null
			? unixSeconds(grant.revokedAt)
			: null,
	expires_at: grant.expiresAt === null ? null : unixSeconds(grant.expiresAt),
	properties: grant.benefit.properties,
	error: grant.error,
	metadata: grant.metadata,
	created_at: unixSeconds(grant.createdAt),
	updated_at: unixSeconds(updatedAt),
});

const fulfillmentPayload = (
	fulfillment: SeededFulfillment,
	state: FulfillmentState,
): JsonObject => ({
	id: `bfl_${fulfillment.id}`,
	object: "benefit_fulfillment",
	benefit_grant_id: `bgr_${fulfillment.grant.id}`,
	provider: fulfillment.provider,
	status: state.status,
	external_ref: state.externalRef,
	attempts: state.attempts,
	last_error: state.lastError,
	delivered_at:
		state.deliveredAt === null ? null : unixSeconds(state.deliveredAt),
	metadata: fulfillment.metadata,
	created_at: unixSeconds(fulfillment.createdAt),
	updated_at: unixSeconds(state.updatedAt),
});

interface BenefitEvent {
	at: number;
	type: string;
	objectType: "benefit" | "benefit_grant" | "benefit_fulfillment";
	objectId: string;
	data: JsonObject;
	fromApi: boolean;
}

const seedBenefitEvents = async (
	benefits: SeededBenefit[],
	grants: SeededGrant[],
	fulfillments: SeededFulfillment[],
) => {
	const events: BenefitEvent[] = [];
	for (const benefit of benefits) {
		events.push({
			at: benefit.createdAt,
			type: "benefit.created",
			objectType: "benefit",
			objectId: benefit.id,
			data: { benefit: benefitPayload(benefit, true, benefit.createdAt) },
			fromApi: true,
		});
		if (benefit.deactivatedAt !== null) {
			events.push({
				at: benefit.deactivatedAt,
				type: "benefit.updated",
				objectType: "benefit",
				objectId: benefit.id,
				data: {
					benefit: benefitPayload(benefit, false, benefit.deactivatedAt),
					previous_attributes: benefitPayload(benefit, true, benefit.createdAt),
				},
				fromApi: true,
			});
		}
		if (benefit.deletedAt !== null) {
			events.push({
				at: benefit.deletedAt,
				type: "benefit.deleted",
				objectType: "benefit",
				objectId: benefit.id,
				data: {
					benefit: {
						id: `ben_${benefit.id}`,
						object: "benefit",
						deleted: true,
					},
				},
				fromApi: true,
			});
		}
	}
	for (const grant of grants) {
		if (grant.grantedAt !== null) {
			events.push({
				at: grant.grantedAt,
				type: "benefit_grant.granted",
				objectType: "benefit_grant",
				objectId: grant.id,
				data: {
					benefit_grant: grantPayload(grant, "GRANTED", grant.grantedAt),
				},
				fromApi: false,
			});
		}
		if (grant.status === "REVOKED" && grant.revokedAt !== null) {
			events.push({
				at: grant.revokedAt,
				type: "benefit_grant.revoked",
				objectType: "benefit_grant",
				objectId: grant.id,
				data: {
					benefit_grant: grantPayload(grant, "REVOKED", grant.revokedAt),
				},
				fromApi: false,
			});
		}
		if (grant.status === "FAILED") {
			events.push({
				at: grant.updatedAt,
				type: "benefit_grant.failed",
				objectType: "benefit_grant",
				objectId: grant.id,
				data: {
					benefit_grant: grantPayload(grant, "FAILED", grant.updatedAt),
					error: { message: grant.error ?? "" },
				},
				fromApi: false,
			});
		}
	}
	for (const fulfillment of fulfillments) {
		for (const { type, state } of fulfillment.history) {
			const payload = fulfillmentPayload(fulfillment, state);
			events.push({
				at: state.updatedAt,
				type:
					type === "manual_revocation_required"
						? "benefit_grant.manual_revocation_required"
						: `benefit_fulfillment.${type}`,
				objectType: "benefit_fulfillment",
				objectId: fulfillment.id,
				data:
					type === "failed"
						? {
								benefit_fulfillment: payload,
								error: { message: state.lastError ?? "" },
							}
						: type === "manual_revocation_required"
							? {
									benefit_fulfillment: payload,
									benefit_grant: grantPayload(
										fulfillment.grant,
										"REVOKED",
										state.updatedAt,
									),
								}
							: { benefit_fulfillment: payload },
				fromApi: false,
			});
		}
	}
	events.sort((a, b) => a.at - b.at);

	const rows = events.map((event, e) => [
		ctx.mintId(BENEFIT_EVENT, e, event.at),
		event.type,
		JSON.stringify(event.data),
		event.objectType,
		event.objectId,
		API_VERSION,
		`${event.type}:${event.objectId}:${sha256(`${event.type}:${event.objectId}:${event.at}`).slice(0, 16)}`,
		0,
		0,
		0,
		event.fromApi ? `req_${(1_400_000 + e * 13).toString(36)}` : null,
		iso(event.at),
	]);
	await ctx.insertRows(
		"events",
		[
			"id",
			"type",
			"data",
			"object_type",
			"object_id",
			"api_version",
			"idempotency_key",
			"delivery_count",
			"successful_deliveries",
			"failed_deliveries",
			"request_id",
			"created_at",
		],
		rows,
	);
};

const AGENT_SPECS = [
	{
		name: "Procurement assistant",
		externalId: "agent-procurement-01",
		status: "ACTIVE",
		metadata: {
			owner: "operations@acme.test",
			runtime: "openai-agents",
			region: "nairobi",
		},
	},
	{
		name: "Training coordinator",
		externalId: "agent-training-02",
		status: "ACTIVE",
		metadata: {
			owner: "people@acme.test",
			runtime: "langgraph",
			region: "nairobi",
		},
	},
	{
		name: "Branch supplies agent",
		externalId: "agent-branch-supplies-03",
		status: "ACTIVE",
		metadata: {
			owner: "branches@acme.test",
			runtime: "openai-agents",
			region: "mombasa",
		},
	},
	{
		name: "Pilot quoting agent",
		externalId: "agent-pilot-00",
		status: "REVOKED",
		metadata: {
			owner: "operations@acme.test",
			runtime: "custom",
			revoked_reason: "Pilot ended",
		},
	},
];

const POLICY_SPECS = [
	{
		agent: 0,
		name: "Reader restocks up to KES 50,000",
		active: true,
		maxAmount: 5_000_000,
		requiredApprovals: 1,
		windowMinutes: 1440,
		metadata: { cost_center: "OPS-114", approver_group: "branch-managers" },
	},
	{
		agent: 0,
		name: "Bulk hardware orders",
		active: true,
		maxAmount: 25_000_000,
		requiredApprovals: 2,
		windowMinutes: 2880,
		metadata: { cost_center: "OPS-114", approver_group: "finance-leads" },
	},
	{
		agent: 1,
		name: "Workshop bookings",
		active: true,
		maxAmount: 7_500_000,
		requiredApprovals: 1,
		windowMinutes: 720,
		metadata: { cost_center: "PPL-020", approver_group: "people-ops" },
	},
	{
		agent: 2,
		name: "Single reader replacements",
		active: true,
		maxAmount: 1_000_000,
		requiredApprovals: 1,
		windowMinutes: 60,
		metadata: { cost_center: "BR-310", approver_group: "branch-managers" },
	},
	{
		agent: 3,
		name: "Pilot spend cap",
		active: false,
		maxAmount: 1_000_000,
		requiredApprovals: 1,
		windowMinutes: 240,
		metadata: { cost_center: "OPS-114", approver_group: "operations" },
	},
];

type Product = "reader" | "workshop";

interface QuoteSpec {
	agent: number;
	policy: number;
	items: [Product, number][];
	status: string;
	order?: string;
	purpose: string;
	branch: string;
}

const QUOTE_SPECS: QuoteSpec[] = [
	{
		agent: 3,
		policy: 4,
		items: [["reader", 1]],
		status: "EXPIRED",
		purpose: "Pilot: one spare reader for the CBD branch",
		branch: "Nairobi CBD",
	},
	{
		agent: 0,
		policy: 0,
		items: [["reader", 4]],
		status: "CANCELED",
		purpose: "Readers for the Karen branch opening",
		branch: "Karen",
	},
	{
		agent: 0,
		policy: 0,
		items: [["reader", 3]],
		status: "ACCEPTED",
		order: "CANCELED",
		purpose: "Replace three readers at Westlands",
		branch: "Westlands",
	},
	{
		agent: 2,
		policy: 3,
		items: [["reader", 1]],
		status: "ACCEPTED",
		order: "EXPIRED",
		purpose: "Spare reader for the Nyali branch",
		branch: "Nyali",
	},
	{
		agent: 1,
		policy: 2,
		items: [["workshop", 2]],
		status: "ACCEPTED",
		order: "REJECTED",
		purpose: "Two onboarding workshops for new cashiers",
		branch: "Head office",
	},
	{
		agent: 1,
		policy: 2,
		items: [["workshop", 1]],
		status: "ACCEPTED",
		order: "APPROVED",
		purpose: "Onboarding workshop for the finance team",
		branch: "Head office",
	},
	{
		agent: 0,
		policy: 1,
		items: [["reader", 20]],
		status: "ACCEPTED",
		order: "REQUIRES_APPROVAL",
		purpose: "Readers for the Q1 branch rollout",
		branch: "Head office",
	},
	{
		agent: 0,
		policy: 1,
		items: [["reader", 12]],
		status: "ACCEPTED",
		order: "CHECKOUT_CREATED",
		purpose: "Readers for the Kisumu and Nakuru branches",
		branch: "Kisumu",
	},
	{
		agent: 0,
		policy: 0,
		items: [["reader", 2]],
		status: "ACCEPTED",
		order: "COMPLETED",
		purpose: "Replacement readers for Westlands",
		branch: "Westlands",
	},
	{
		agent: 2,
		policy: 3,
		items: [["reader", 1]],
		status: "ACCEPTED",
		order: "COMPLETED",
		purpose: "Replacement reader for the Nyali branch",
		branch: "Nyali",
	},
	{
		agent: 2,
		policy: 3,
		items: [["reader", 1]],
		status: "OPEN",
		purpose: "Spare reader for the Malindi branch",
		branch: "Malindi",
	},
	{
		agent: 1,
		policy: 2,
		items: [["workshop", 1]],
		status: "OPEN",
		purpose: "Refresher workshop for branch supervisors",
		branch: "Head office",
	},
];

const APPROVERS = ["wanjiru.kamau@acme.test", "otieno.mark@acme.test"];

interface LineItem {
	price_id: string;
	product_id: string;
	quantity: number;
	currency: "KES";
	unit_amount: number;
	amount: number;
	product_name: string;
	product_type: string;
	price_type: string;
}

const lineItem = (core: Core, price: PriceRow, quantity: number): LineItem => {
	const product = core.productById.get(price.product_id);
	return {
		price_id: price.id,
		product_id: price.product_id,
		quantity,
		currency: "KES",
		unit_amount: price.unit_amount,
		amount: price.unit_amount * quantity,
		product_name: product?.name ?? "Product",
		product_type: product?.type ?? "service",
		price_type: price.type,
	};
};

const oneTimePrice = (core: Core, pattern: RegExp) =>
	core.prices.find((price) => {
		const product = core.productById.get(price.product_id);
		return (
			price.active &&
			price.type === "ONE_TIME" &&
			product !== undefined &&
			pattern.test(product.name)
		);
	});

const seedAgents = async (core: Core) => {
	const agentIds: string[] = [];
	const agentRows: unknown[][] = [];
	for (let i = 0; i < AGENT_SPECS.length; i += 1) {
		const spec = AGENT_SPECS[i];
		const createdAt = EPOCH - (96 - i * 11) * DAY_MS;
		const id = ctx.mintId(AGENT_IDENTITY, i, createdAt);
		agentIds.push(id);
		auditTrail.push({
			at: createdAt,
			action: "CREATE",
			actor: "API",
			objectType: "agent_identity",
			objectId: `agi_${id}`,
			changes: { after: { name: spec.name, external_id: spec.externalId } },
		});
		agentRows.push([
			id,
			spec.name,
			spec.externalId,
			spec.status,
			JSON.stringify(spec.metadata),
			iso(createdAt),
			iso(spec.status === "REVOKED" ? EPOCH - 30 * DAY_MS : createdAt),
		]);
	}
	await ctx.insertRows(
		"agent_identities",
		[
			"id",
			"name",
			"external_id",
			"status",
			"metadata",
			"created_at",
			"updated_at",
		],
		agentRows,
	);

	const policyIds: string[] = [];
	const policyRows: unknown[][] = [];
	const limitRows: unknown[][] = [];
	for (let i = 0; i < POLICY_SPECS.length; i += 1) {
		const spec = POLICY_SPECS[i];
		const createdAt =
			EPOCH - (96 - spec.agent * 11) * DAY_MS + (i + 1) * HOUR_MS;
		const id = ctx.mintId(AGENT_POLICY, i, createdAt);
		policyIds.push(id);
		auditTrail.push({
			at: createdAt,
			action: "CREATE",
			actor: "API",
			objectType: "agent_authorization_policy",
			objectId: `agp_${id}`,
			changes: {
				after: {
					name: spec.name,
					limits: [{ currency: "KES", max_amount: spec.maxAmount }],
					required_approvals: spec.requiredApprovals,
				},
			},
		});
		policyRows.push([
			id,
			agentIds[spec.agent],
			spec.name,
			spec.active,
			JSON.stringify(["DARAJA"]),
			spec.requiredApprovals,
			spec.windowMinutes,
			JSON.stringify(spec.metadata),
			iso(createdAt),
			iso(spec.active ? createdAt : EPOCH - 30 * DAY_MS),
		]);
		limitRows.push([id, spec.maxAmount, iso(createdAt), iso(createdAt)]);
	}
	await ctx.insertRows(
		"agent_authorization_policies",
		[
			"id",
			"agent_identity_id",
			"name",
			"active",
			"allowed_providers",
			"required_approvals",
			"approval_window_minutes",
			"metadata",
			"created_at",
			"updated_at",
		],
		policyRows,
	);
	await ctx.insertRows(
		"agent_authorization_policy_limits",
		["policy_id", "max_amount", "created_at", "updated_at"],
		limitRows,
	);

	const reader = oneTimePrice(core, /Reader/);
	const workshop = oneTimePrice(core, /Workshop/);
	if (reader === undefined || workshop === undefined) {
		return;
	}
	const priceFor = (product: Product) =>
		product === "reader" ? reader : workshop;

	const oneTimeSession = (session: CheckoutSessionRow) => {
		const lines = core.sessionLines.filter(
			(line) => line.session_id === session.id,
		);
		return (
			session.mode === "PAYMENT" &&
			session.agent_order_id === null &&
			lines.length > 0 &&
			lines.every(
				(line) => core.priceById.get(line.price_id)?.type === "ONE_TIME",
			)
		);
	};
	const completedSessions = core.sessions.filter(
		(session) =>
			session.status === "COMPLETE" &&
			session.payment_intent_id !== null &&
			oneTimeSession(session),
	);
	const openSessions = core.sessions.filter(
		(session) => session.status === "OPEN" && oneTimeSession(session),
	);

	const quoteRows: unknown[][] = [];
	const orderRows: unknown[][] = [];
	const approvalRows: unknown[][] = [];
	const sessionLinks: {
		sessionId: string;
		orderId: string;
		agentId: string;
		quoteId: string;
	}[] = [];
	let customerCursor = 3;
	for (let q = 0; q < QUOTE_SPECS.length; q += 1) {
		const spec = QUOTE_SPECS[q];
		let items = spec.items.map(([product, quantity]) =>
			lineItem(core, priceFor(product), quantity),
		);
		let customer: CustomerRow | undefined;
		let session: CheckoutSessionRow | undefined;
		if (spec.order === "COMPLETED") {
			session = completedSessions.shift();
		} else if (spec.order === "CHECKOUT_CREATED") {
			session = openSessions.shift();
		}
		if (session !== undefined) {
			customer = core.customerById.get(session.customer_id);
			items = [];
			for (const line of core.sessionLines) {
				const price = core.priceById.get(line.price_id);
				if (line.session_id === session.id && price !== undefined) {
					items.push(lineItem(core, price, line.quantity));
				}
			}
		}
		if (customer === undefined) {
			customer = core.liveCustomers[customerCursor % core.liveCustomers.length];
			customerCursor += 4;
		}
		const total = items.reduce((sum, item) => sum + item.amount, 0);
		let policy = spec.policy;
		if (total > POLICY_SPECS[policy].maxAmount) {
			policy = POLICY_SPECS.findIndex(
				(candidate) =>
					candidate.agent === spec.agent &&
					candidate.active &&
					candidate.maxAmount >= total,
			);
			if (policy === -1) {
				policy = 1;
			}
		}
		const policySpec = POLICY_SPECS[policy];
		const agentId = agentIds[policySpec.agent];
		const orderAt =
			session === undefined
				? EPOCH - (34 - q * 3) * DAY_MS + 10 * HOUR_MS
				: toMs(session.created_at) - 10 * MINUTE_MS;
		const quoteAt = orderAt - 6 * MINUTE_MS;
		const quoteId = ctx.mintId(AGENT_QUOTE, q, quoteAt);
		const accepted = spec.status === "ACCEPTED";
		const quoteExpiresAt =
			spec.status === "OPEN" ? LIVE_EXPIRES_AT : quoteAt + 30 * MINUTE_MS;
		const quoteUpdatedAt = accepted
			? orderAt
			: spec.status === "CANCELED"
				? quoteAt + 12 * MINUTE_MS
				: spec.status === "EXPIRED"
					? quoteExpiresAt
					: quoteAt;
		auditTrail.push({
			at: quoteAt,
			action: "CREATE",
			actor: "API",
			objectType: "agent_quote",
			objectId: `agq_${quoteId}`,
			changes: { after: { status: "OPEN", total_amount: total } },
		});
		quoteRows.push([
			quoteId,
			agentId,
			policyIds[policy],
			customer.id,
			"PAYMENT",
			"KES",
			"DARAJA",
			spec.status,
			total,
			true,
			JSON.stringify(items),
			iso(quoteExpiresAt),
			accepted ? iso(orderAt) : null,
			JSON.stringify({ purpose: spec.purpose, requested_via: "agent" }),
			iso(quoteAt),
			iso(quoteUpdatedAt),
		]);

		if (spec.order === undefined) {
			continue;
		}
		const status = spec.order;
		const o = orderRows.length;
		const orderId = ctx.mintId(AGENT_ORDER, o, orderAt);
		const approvalExpiresAt = orderAt + policySpec.windowMinutes * MINUTE_MS;
		const approved =
			status === "APPROVED" ||
			status === "CHECKOUT_CREATED" ||
			status === "COMPLETED";
		const approvalCount = approved
			? policySpec.requiredApprovals
			: status === "REQUIRES_APPROVAL"
				? policySpec.requiredApprovals - 1
				: 0;
		const approvedAt =
			session === undefined
				? orderAt + 25 * MINUTE_MS
				: toMs(session.created_at) - 2 * MINUTE_MS;
		for (let a = 0; a < approvalCount; a += 1) {
			const at = approvedAt - (approvalCount - 1 - a) * 4 * MINUTE_MS;
			approvalRows.push([
				ctx.mintId(AGENT_APPROVAL, approvalRows.length, at),
				orderId,
				"human",
				APPROVERS[a % APPROVERS.length],
				JSON.stringify({
					channel: a === 0 ? "slack" : "email",
					note: `Approved for ${spec.purpose.toLowerCase()}`,
				}),
				iso(at),
			]);
		}
		const rejected = status === "REJECTED";
		const rejectedAt = orderAt + 40 * MINUTE_MS;
		const intent =
			status === "COMPLETED" && session?.payment_intent_id
				? core.intentById.get(session.payment_intent_id)
				: undefined;
		const invoice =
			intent === undefined
				? undefined
				: core.invoices.find(
						(row) =>
							row.payment_intent_id === intent.id ||
							row.id === intent.invoice_id,
					);
		const updatedAt =
			status === "COMPLETED"
				? toMs(session?.completed_at ?? session?.created_at ?? approvedAt)
				: status === "CHECKOUT_CREATED"
					? toMs(session?.created_at ?? approvedAt)
					: approved
						? approvedAt
						: rejected
							? rejectedAt
							: status === "EXPIRED"
								? approvalExpiresAt
								: status === "CANCELED"
									? orderAt + 18 * MINUTE_MS
									: orderAt + 4 * MINUTE_MS;
		auditTrail.push({
			at: orderAt,
			action: "CREATE",
			actor: "API",
			objectType: "agent_order",
			objectId: `ago_${orderId}`,
			changes: { after: { status: "REQUIRES_APPROVAL", total_amount: total } },
		});
		if (status !== "REQUIRES_APPROVAL") {
			auditTrail.push({
				at: updatedAt,
				action: status === "CANCELED" ? "CANCEL" : "UPDATE",
				actor: status === "EXPIRED" ? "SYSTEM" : "API",
				objectType: "agent_order",
				objectId: `ago_${orderId}`,
				changes: { before: { status: "REQUIRES_APPROVAL" }, after: { status } },
			});
		}
		orderRows.push([
			orderId,
			quoteId,
			agentId,
			policyIds[policy],
			customer.id,
			"PAYMENT",
			"KES",
			"DARAJA",
			status,
			total,
			true,
			policySpec.requiredApprovals,
			approvalCount,
			iso(approvalExpiresAt),
			JSON.stringify(items),
			approved ? iso(approvedAt) : null,
			approved ? "human" : null,
			approved ? APPROVERS[(approvalCount - 1) % APPROVERS.length] : null,
			rejected ? iso(rejectedAt) : null,
			rejected ? "human" : null,
			rejected ? APPROVERS[1] : null,
			rejected
				? "Two workshops exceed this quarter's training budget; book one now and one in April."
				: null,
			session?.id ?? null,
			intent?.id ?? null,
			invoice?.id ?? null,
			JSON.stringify({
				purpose: spec.purpose,
				branch: spec.branch,
			}),
			iso(orderAt),
			iso(updatedAt),
		]);
		if (session !== undefined) {
			sessionLinks.push({ sessionId: session.id, orderId, agentId, quoteId });
		}
	}

	await ctx.insertRows(
		"agent_quotes",
		[
			"id",
			"agent_identity_id",
			"authorization_policy_id",
			"customer_id",
			"mode",
			"currency",
			"provider",
			"status",
			"total_amount",
			"approval_required",
			"line_items",
			"expires_at",
			"accepted_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		quoteRows,
	);
	await ctx.insertRows(
		"agent_orders",
		[
			"id",
			"quote_id",
			"agent_identity_id",
			"authorization_policy_id",
			"customer_id",
			"mode",
			"currency",
			"provider",
			"status",
			"total_amount",
			"approval_required",
			"required_approvals",
			"approval_count",
			"approval_expires_at",
			"line_items",
			"approved_at",
			"approved_by_type",
			"approved_by_id",
			"rejected_at",
			"rejected_by_type",
			"rejected_by_id",
			"rejection_reason",
			"checkout_session_id",
			"payment_intent_id",
			"invoice_id",
			"metadata",
			"created_at",
			"updated_at",
		],
		orderRows,
	);
	await ctx.insertRows(
		"agent_order_approvals",
		[
			"id",
			"agent_order_id",
			"approved_by_type",
			"approved_by_id",
			"metadata",
			"created_at",
		],
		approvalRows,
	);
	for (const link of sessionLinks) {
		await ctx.pool.query(
			`update "checkout_sessions"
			set "agent_order_id" = $1, "metadata" = coalesce("metadata", '{}'::jsonb) || $2::jsonb
			where "id" = $3`,
			[
				link.orderId,
				JSON.stringify({
					agent_order_id: `ago_${link.orderId}`,
					agent_identity_id: `agi_${link.agentId}`,
				}),
				link.sessionId,
			],
		);
	}
};

const seedDiscountRestrictions = async (core: Core) => {
	const planPrices = core.prices.filter(
		(price) =>
			price.active &&
			price.type === "RECURRING" &&
			isPlanProduct(core.productById.get(price.product_id)),
	);
	const priceRows: unknown[][] = [];
	const customerRows: unknown[][] = [];
	for (const discount of core.discounts) {
		const created = toMs(discount.created_at);
		if (!discount.applies_to_all_prices) {
			const products = new Set<string>();
			for (const row of core.discountProducts) {
				if (row.discount_id === discount.id) {
					products.add(row.product_id);
				}
			}
			const targets =
				products.size === 0
					? planPrices
					: core.prices.filter(
							(price) => price.active && products.has(price.product_id),
						);
			for (const price of targets) {
				priceRows.push([
					serialFor(DISCOUNT_PRICE, priceRows.length + 1),
					discount.id,
					price.id,
					iso(Math.max(created, toMs(price.created_at)) + MINUTE_MS),
				]);
			}
		}
		if (!discount.applies_to_all_customers) {
			const seen = new Set<string>();
			for (const redemption of core.redemptions) {
				if (
					redemption.discount_id !== discount.id ||
					seen.has(redemption.customer_id)
				) {
					continue;
				}
				seen.add(redemption.customer_id);
				const customer = core.customerById.get(redemption.customer_id);
				const allowedAt = Math.max(
					created,
					customer === undefined ? created : toMs(customer.created_at),
				);
				customerRows.push([
					serialFor(DISCOUNT_CUSTOMER, customerRows.length + 1),
					discount.id,
					redemption.customer_id,
					iso(Math.min(allowedAt + HOUR_MS, toMs(redemption.created_at))),
				]);
			}
		}
	}
	await ctx.insertRows(
		"discount_prices",
		["id", "discount_id", "price_id", "created_at"],
		priceRows,
	);
	await ctx.insertRows(
		"discount_customers",
		["id", "discount_id", "customer_id", "created_at"],
		customerRows,
	);
};

const USAGE_RECORDS_PER_ITEM = 8;

const seedUsageRecords = async (core: Core) => {
	const rows: unknown[][] = [];
	for (const item of core.items) {
		const price = core.priceById.get(item.price_id);
		if (
			price === undefined ||
			price.type === "METERED" ||
			(price.model !== "TIERED" && price.model !== "VOLUME") ||
			price.usage_aggregation === null
		) {
			continue;
		}
		const from = Math.max(toMs(item.created_at), EPOCH - 28 * DAY_MS);
		for (let k = 0; k < USAGE_RECORDS_PER_ITEM; k += 1) {
			const recordedAt = from + (k + 1) * 3 * DAY_MS + k * 37 * MINUTE_MS;
			if (recordedAt > EPOCH - HOUR_MS) {
				break;
			}
			const n = rows.length;
			rows.push([
				ctx.mintId(USAGE_RECORD, n, recordedAt + 2 * SECOND_MS),
				item.subscription_id,
				item.id,
				item.price_id,
				randomInt(150, 2400),
				iso(recordedAt),
				ctx.mintId(USAGE_RECORD_KEY, n, recordedAt),
				JSON.stringify({
					source: "nightly-usage-sync",
					batch: `usage-${iso(recordedAt).slice(0, 10)}`,
				}),
				iso(recordedAt + 2 * SECOND_MS),
			]);
		}
	}
	await ctx.insertRows(
		"usage_records",
		[
			"id",
			"subscription_id",
			"subscription_item_id",
			"price_id",
			"quantity",
			"recorded_at",
			"idempotency_key",
			"metadata",
			"created_at",
		],
		rows,
	);
};

const seedSubscriptionSchedules = async (core: Core) => {
	const planPrices = core.prices
		.filter(
			(price) =>
				price.active &&
				price.type === "RECURRING" &&
				isPlanProduct(core.productById.get(price.product_id)),
		)
		.sort((a, b) => a.unit_amount - b.unit_amount);
	const upgradeFrom = (priceId: string) => {
		const current = core.priceById.get(priceId);
		return planPrices.find(
			(price) =>
				current !== undefined &&
				price.product_id !== current.product_id &&
				price.billing_interval === current.billing_interval &&
				price.unit_amount > current.unit_amount,
		);
	};

	const rows: unknown[][] = [];
	let active = 0;
	for (const subscription of core.subscriptions) {
		const item = core.items.find(
			(row) => row.subscription_id === subscription.id && row.meter_id === null,
		);
		if (item === undefined) {
			continue;
		}
		const periodEnd = toMs(subscription.current_period_end);
		const upgrade = upgradeFrom(item.price_id);
		let status: string;
		let startAt = periodEnd;
		let reason: string;
		let lastError: { code: string; message: string } | null = null;
		switch (subscription.status) {
			case "ACTIVE": {
				const kind = active % 3;
				active += 1;
				if (kind === 2) {
					continue;
				}
				status = kind === 0 ? "PENDING" : "COMPLETED";
				if (kind === 1) {
					startAt = toMs(subscription.current_period_start);
				}
				reason = kind === 0 ? "Upgrade at renewal" : "Seat increase at renewal";
				break;
			}
			case "TRIALING":
				status = "PENDING";
				reason = "Seat increase when the trial ends";
				break;
			case "PAST_DUE":
				status = "FAILED";
				startAt = Math.min(periodEnd, EPOCH - 2 * DAY_MS);
				reason = "Upgrade at renewal";
				lastError = {
					code: "PRICE_NOT_ACTIVE",
					message: `Price '${upgrade?.id ?? item.price_id}' is not active`,
				};
				break;
			case "PAUSED":
				status = "CANCELED";
				reason = "Upgrade at renewal, withdrawn when the customer paused";
				break;
			default:
				continue;
		}
		const createdAt = Math.max(
			toMs(subscription.created_at) + HOUR_MS,
			Math.min(startAt, EPOCH) - 9 * DAY_MS,
		);
		const appliedAt = status === "COMPLETED" ? startAt : null;
		const failedAt = status === "FAILED" ? startAt + MINUTE_MS : null;
		const canceledAt = status === "CANCELED" ? createdAt + 3 * DAY_MS : null;
		const updatedAt = appliedAt ?? failedAt ?? canceledAt ?? createdAt;
		const phases = [
			{
				start_at: Math.floor(startAt / 1000),
				iterations: null,
				items: [
					{
						price_id: upgrade?.id ?? item.price_id,
						quantity: upgrade ? item.quantity : item.quantity + 1,
					},
				],
				applied_at: appliedAt === null ? null : Math.floor(appliedAt / 1000),
			},
		];
		rows.push([
			ctx.mintId(SUBSCRIPTION_SCHEDULE, rows.length, createdAt),
			subscription.id,
			subscription.customer_id,
			status,
			JSON.stringify(phases),
			appliedAt === null ? 0 : 1,
			status === "PENDING" ? iso(startAt) : null,
			appliedAt === null ? null : iso(appliedAt),
			canceledAt === null ? null : iso(canceledAt),
			failedAt === null ? null : iso(failedAt),
			lastError === null ? null : JSON.stringify(lastError),
			JSON.stringify({ reason, requested_via: "api" }),
			iso(createdAt),
			iso(updatedAt),
		]);
	}
	await ctx.insertRows(
		"subscription_schedules",
		[
			"id",
			"subscription_id",
			"customer_id",
			"status",
			"phases",
			"applied_phases",
			"next_phase_at",
			"completed_at",
			"canceled_at",
			"failed_at",
			"last_error",
			"metadata",
			"created_at",
			"updated_at",
		],
		rows,
	);
};

const MIDDLE_NAMES = [
	"Wanjiku",
	"Atieno",
	"Kiprono",
	"Nafula",
	"Mutua",
	"Chepkoech",
];

const PAYMENT_RECEIPT_COLUMNS = [
	"id",
	"provider",
	"provider_transaction_id",
	"payment_reference",
	"amount",
	"currency",
	"provider_transaction_time",
	"provider_recorded_at",
	"receiver_account_id",
	"receiver_reference",
	"account_balance_snapshot",
	"external_reference",
	"payer_phone_number",
	"normalized_payer_phone_number",
	"payer_is_masked",
	"payer_first_name",
	"payer_middle_name",
	"payer_last_name",
	"matched_invoice_id",
	"payment_intent_id",
	"transaction_record_id",
	"raw_payload",
	"created_at",
	"updated_at",
	"status",
	"status_changes",
	"network",
	"asset_id",
	"asset_amount",
	"account",
	"occurred_at",
];

const seedPaymentReceipts = async (core: Core) => {
	interface Receipt {
		at: number;
		transId: string;
		transTime: string;
		amount: number;
		billRef: string;
		customer: CustomerRow;
		phone: string;
		invoice: InvoiceRow | null;
		intentId: string | null;
		transactionId: string | null;
	}
	const receipts: Receipt[] = [];
	for (const invoice of core.invoices) {
		if (invoice.status !== "PAID" || invoice.payment_intent_id === null) {
			continue;
		}
		const intent = core.intentById.get(invoice.payment_intent_id);
		const customer = core.customerById.get(invoice.customer_id);
		if (
			intent === undefined ||
			intent.status !== "SUCCEEDED" ||
			customer === undefined
		) {
			continue;
		}
		const transaction = core.transactions.find(
			(row) => row.payment_intent_id === intent.id && row.type === "PAYMENT",
		);
		const transTime =
			transaction?.provider_metadata?.transactionDate ??
			darajaTime(toMs(intent.completed_at ?? intent.updated_at));
		receipts.push({
			at: fromDarajaTime(transTime),
			transId:
				transaction?.provider_metadata?.receiptNumber ??
				`SLK${base64url(intent.id, 7)
					.toUpperCase()
					.replace(/[^A-Z0-9]/g, "7")}`,
			transTime,
			amount: invoice.amount_paid > 0 ? invoice.amount_paid : intent.amount,
			billRef: invoice.number,
			customer,
			phone: intent.phone_number ?? customer.phone_number ?? "+254700000000",
			invoice,
			intentId: intent.id,
			transactionId: transaction?.id ?? null,
		});
	}
	const strays = [
		{ billRef: "INV 1O17", amount: 450_000, daysAgo: 6 },
		{ billRef: "ACME", amount: 120_000, daysAgo: 2 },
	];
	for (let i = 0; i < strays.length && core.liveCustomers.length > 0; i += 1) {
		const stray = strays[i];
		const customer =
			core.liveCustomers[(i * 7 + 5) % core.liveCustomers.length];
		const at =
			EPOCH - stray.daysAgo * DAY_MS + 3 * HOUR_MS + i * 17 * MINUTE_MS;
		receipts.push({
			at,
			transId: `SLX${base64url(`stray:${i}`, 7)
				.toUpperCase()
				.replace(/[^A-Z0-9]/g, "4")}`,
			transTime: darajaTime(at),
			amount: stray.amount,
			billRef: stray.billRef,
			customer,
			phone: customer.phone_number ?? "+254700000000",
			invoice: null,
			intentId: null,
			transactionId: null,
		});
	}
	receipts.sort((a, b) => a.at - b.at);

	const rows: unknown[][] = [];
	let balance = 1_482_350_00;
	for (let n = 0; n < receipts.length; n += 1) {
		const receipt = receipts[n];
		balance += receipt.amount;
		const msisdn = receipt.phone.replace(/^\+/, "");
		const masked = n % 6 === 4;
		const payer = masked
			? `${msisdn.slice(0, 6)}***${msisdn.slice(-3)}`
			: msisdn;
		const middleName = MIDDLE_NAMES[n % MIDDLE_NAMES.length];
		const lastName = receipt.customer.last_name ?? "";
		const orgBalance = (balance / 100).toFixed(2);
		const thirdParty = `ACME-ERP-${(40_210 + n).toString()}`;
		const payload = {
			TransactionType: "Pay Bill",
			TransID: receipt.transId,
			TransTime: receipt.transTime,
			TransAmount: (receipt.amount / 100).toFixed(2),
			BusinessShortCode: PAYBILL_SHORT_CODE,
			BillRefNumber: receipt.billRef,
			InvoiceNumber: receipt.billRef,
			OrgAccountBalance: orgBalance,
			ThirdPartyTransID: thirdParty,
			MSISDN: payer,
			FirstName: receipt.customer.first_name,
			MiddleName: middleName,
			LastName: lastName,
		};
		const callback = {
			transaction_type: payload.TransactionType,
			trans_id: payload.TransID,
			trans_time: payload.TransTime,
			trans_amount: receipt.amount,
			business_short_code: payload.BusinessShortCode,
			bill_ref_number: payload.BillRefNumber,
			invoice_number: payload.InvoiceNumber,
			org_account_balance: orgBalance,
			third_party_trans_id: thirdParty,
			msisdn: payer,
			first_name: payload.FirstName,
			middle_name: middleName,
			last_name: lastName,
		};
		const createdAt = receipt.at + 2 * SECOND_MS;
		rows.push([
			ctx.mintId(PAYMENT_RECEIPT, n, createdAt),
			"DARAJA",
			receipt.transId,
			receipt.billRef,
			receipt.amount,
			"KES",
			receipt.transTime,
			iso(receipt.at),
			PAYBILL_SHORT_CODE,
			receipt.billRef,
			orgBalance,
			thirdParty,
			payer,
			masked ? null : `+${msisdn}`,
			masked,
			receipt.customer.first_name,
			middleName,
			lastName,
			receipt.invoice?.id ?? null,
			receipt.intentId,
			receipt.transactionId,
			JSON.stringify({ callback, payload }),
			iso(createdAt),
			iso(createdAt + 400),
			"SETTLED",
			"[]",
			"mpesa",
			"KES",
			String(receipt.amount),
			PAYBILL_SHORT_CODE,
			iso(receipt.at),
		]);
	}
	await ctx.insertRows("payment_receipts", PAYMENT_RECEIPT_COLUMNS, rows);
};

interface BalanceInvoiceRow {
	id: string;
	customer_id: string;
	amount_due: number;
	created_at: Date;
}

const UNVERIFIED_MARKER = {
	status: "unverified",
	code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
	reason: "no_transaction_status_result",
};

const seedCustomerBalance = async (core: Core) => {
	const live = (customerId: string) =>
		core.customerById.get(customerId)?.deleted === false;
	const openInvoices = await query<BalanceInvoiceRow>(
		`select id, customer_id, amount_due, created_at
		from invoices where status = 'OPEN' and amount_due > 1 order by created_at, id`,
	);
	const pair =
		core.subscriptions
			.filter((sub) => sub.status === "CANCELED" && live(sub.customer_id))
			.flatMap((subscription) => {
				const invoice = openInvoices.find(
					(row) => row.customer_id === subscription.customer_id,
				);
				return invoice === undefined ? [] : [{ subscription, invoice }];
			})[0] ??
		openInvoices.flatMap((invoice) => {
			const subscription = core.subscriptions.find(
				(sub) => sub.customer_id === invoice.customer_id,
			);
			return subscription === undefined || !live(invoice.customer_id)
				? []
				: [{ subscription, invoice }];
		})[0];
	const customer =
		pair === undefined
			? undefined
			: core.customerById.get(pair.invoice.customer_id);
	if (pair === undefined || customer === undefined) {
		throw new Error(
			"studio fixture: no live customer has both a subscription and an open invoice for the balance history",
		);
	}
	const { subscription, invoice } = pair;

	const appliedAt = toMs(invoice.created_at) + HOUR_MS;
	const fundedAt = appliedAt - 30 * MINUTE_MS;
	const canceledAt =
		subscription.canceled_at === null ? null : toMs(subscription.canceled_at);
	const creditedAt =
		canceledAt !== null && canceledAt < fundedAt - HOUR_MS
			? canceledAt + MINUTE_MS
			: fundedAt - 5 * DAY_MS;
	const grantedAt = Math.max(
		appliedAt + 10 * MINUTE_MS,
		Math.min(appliedAt + 2 * DAY_MS, EPOCH - HOUR_MS),
	);
	const debitedAt = grantedAt + 10 * MINUTE_MS;

	const prorationCredit = 125_000;
	const receiptAmount = 300_000;
	const applied = Math.min(
		prorationCredit + receiptAmount,
		Math.floor(invoice.amount_due / 2),
	);
	const granted = 50_000;
	const debited = 20_000;

	const phone = customer.phone_number ?? "+254700000000";
	const transId = `SLB${base64url(`balance:${customer.id}`, 7)
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "5")}`;
	const intentId = ctx.mintId(BALANCE_INTENT, 0, fundedAt);
	const paymentId = ctx.mintId(BALANCE_PAYMENT, 0, fundedAt + SECOND_MS);
	const creditedReceiptId = ctx.mintId(
		PAYMENT_RECEIPT,
		CREDITED_RECEIPT_INDEX,
		fundedAt - MINUTE_MS,
	);

	const receiptRow = (receipt: {
		id: string;
		at: number;
		transId: string;
		amount: number;
		billRef: string;
		payer: CustomerRow;
		intentId: string | null;
		transactionId: string | null;
		verification: typeof UNVERIFIED_MARKER | null;
	}): unknown[] => {
		const payerMsisdn = (receipt.payer.phone_number ?? "+254700000000").replace(
			/^\+/,
			"",
		);
		const middleName = MIDDLE_NAMES[receipt.amount % MIDDLE_NAMES.length];
		const lastName = receipt.payer.last_name ?? "";
		const transTime = darajaTime(receipt.at);
		const payload = {
			TransactionType: "Pay Bill",
			TransID: receipt.transId,
			TransTime: transTime,
			TransAmount: (receipt.amount / 100).toFixed(2),
			BusinessShortCode: PAYBILL_SHORT_CODE,
			BillRefNumber: receipt.billRef,
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: payerMsisdn,
			FirstName: receipt.payer.first_name,
			MiddleName: middleName,
			LastName: lastName,
		};
		const callback = {
			transaction_type: payload.TransactionType,
			trans_id: payload.TransID,
			trans_time: payload.TransTime,
			trans_amount: receipt.amount,
			business_short_code: payload.BusinessShortCode,
			bill_ref_number: payload.BillRefNumber,
			msisdn: payerMsisdn,
			first_name: payload.FirstName,
			middle_name: middleName,
			last_name: lastName,
		};
		const createdAt = receipt.at + 2 * SECOND_MS;
		return [
			receipt.id,
			"DARAJA",
			receipt.transId,
			receipt.billRef,
			receipt.amount,
			"KES",
			transTime,
			iso(receipt.at),
			PAYBILL_SHORT_CODE,
			receipt.billRef,
			null,
			null,
			payerMsisdn,
			`+${payerMsisdn}`,
			false,
			receipt.payer.first_name,
			middleName,
			lastName,
			null,
			receipt.intentId,
			receipt.transactionId,
			JSON.stringify(
				receipt.verification === null
					? { callback, payload }
					: { callback, payload, verification: receipt.verification },
			),
			iso(createdAt),
			iso(receipt.intentId === null ? createdAt + 400 : fundedAt),
			receipt.verification === null || receipt.intentId !== null
				? "SETTLED"
				: "DETECTED",
			"[]",
			"mpesa",
			"KES",
			String(receipt.amount),
			PAYBILL_SHORT_CODE,
			iso(receipt.at),
		];
	};

	await ctx.insertRows(
		"payment_intents",
		[
			"id",
			"customer_id",
			"amount",
			"currency",
			"status",
			"description",
			"metadata",
			"completed_at",
			"created_at",
			"updated_at",
		],
		[
			[
				intentId,
				customer.id,
				receiptAmount,
				"KES",
				"SUCCEEDED",
				"Paybill payment credited to the customer balance",
				JSON.stringify({
					kind: "balance_funding",
					payment_receipt_id: creditedReceiptId,
				}),
				iso(fundedAt),
				iso(fundedAt),
				iso(fundedAt),
			],
		],
	);
	const balanceAttemptId = ctx.mintId(BALANCE_ATTEMPT, 0, fundedAt);
	await ctx.insertRows(
		"payment_attempts",
		[
			"id",
			"payment_intent_id",
			"provider",
			"network",
			"account",
			"flow",
			"status",
			"provider_reference",
			"payer_type",
			"payer_identifier",
			"amount",
			"currency",
			"asset_id",
			"asset_symbol",
			"asset_decimals",
			"asset_unit",
			"asset_amount",
			"asset_offset",
			"asset_amount_received",
			"raw",
			"created_at",
			"updated_at",
		],
		[
			[
				balanceAttemptId,
				intentId,
				"DARAJA",
				"mpesa",
				PAYBILL_SHORT_CODE,
				"UNSOLICITED",
				"SUCCEEDED",
				transId,
				"phone",
				phone,
				receiptAmount,
				"KES",
				"KES",
				"KES",
				2,
				"KES",
				String(receiptAmount),
				"0",
				String(receiptAmount),
				JSON.stringify({ provider_receipt_number: transId }),
				iso(fundedAt),
				iso(fundedAt),
			],
		],
	);
	await ctx.pool.query(
		`update payment_intents set latest_attempt_id = $2 where id = $1`,
		[intentId, balanceAttemptId],
	);

	const unverifiedPayer =
		core.liveCustomers.find((row) => row.id !== customer.id) ?? customer;
	const unverifiedAt = EPOCH - 3 * HOUR_MS;
	const reversal = core.intents
		.filter(
			(intent) =>
				intent.status === "SUCCEEDED" &&
				intent.invoice_id !== null &&
				intent.completed_at !== null &&
				!core.refunds.some(
					(refund) => refund.payment_intent_id === intent.id,
				) &&
				core.transactions.some(
					(row) =>
						row.payment_intent_id === intent.id &&
						row.type === "PAYMENT" &&
						row.status === "COMPLETED",
				),
		)
		.at(-1);
	if (reversal === undefined || reversal.completed_at === null) {
		throw new Error(
			"studio fixture: no succeeded invoice payment is left to reverse",
		);
	}
	const reversedPayment = core.transactions.find(
		(row) =>
			row.payment_intent_id === reversal.id &&
			row.type === "PAYMENT" &&
			row.status === "COMPLETED",
	);
	const reversedAt = Math.min(
		toMs(reversal.completed_at) + 3 * DAY_MS,
		EPOCH - 2 * HOUR_MS,
	);
	const reversalReference = `OEI${base64url(`reversal:${reversal.id}`, 7)
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "3")}`;
	const reversalRefundId = ctx.mintId(REVERSAL_REFUND, 0, reversedAt);
	const reversalTransactionId = ctx.mintId(REVERSAL_TRANSACTION, 0, reversedAt);

	await ctx.insertRows(
		"transactions",
		[
			"id",
			"customer_id",
			"payment_intent_id",
			"amount",
			"currency",
			"type",
			"status",
			"provider",
			"provider_reference",
			"provider_metadata",
			"description",
			"metadata",
			"created_at",
			"updated_at",
		],
		[
			[
				paymentId,
				customer.id,
				intentId,
				receiptAmount,
				"KES",
				"PAYMENT",
				"COMPLETED",
				"DARAJA",
				transId,
				JSON.stringify({
					receiptNumber: transId,
					transactionDate: darajaTime(fundedAt),
				}),
				"Paybill payment credited to the customer balance",
				JSON.stringify({}),
				iso(fundedAt + SECOND_MS),
				iso(fundedAt + SECOND_MS),
			],
			[
				reversalTransactionId,
				reversal.customer_id,
				reversal.id,
				reversal.amount,
				"KES",
				"REFUND",
				"COMPLETED",
				"DARAJA",
				reversalReference,
				JSON.stringify({
					receiptNumber: reversalReference,
					originalReceipt: reversal.provider_transaction_id,
					transactionDate: darajaTime(reversedAt),
				}),
				"M-PESA reversed the payment",
				JSON.stringify({ reason: "EXTERNAL_REVERSAL" }),
				iso(reversedAt),
				iso(reversedAt),
			],
		],
	);
	if (reversedPayment !== undefined) {
		await ctx.pool.query(
			`update "transactions" set "status" = 'REVERSED', "updated_at" = $2 where "id" = $1`,
			[reversedPayment.id, iso(reversedAt)],
		);
	}

	await ctx.insertRows("payment_receipts", PAYMENT_RECEIPT_COLUMNS, [
		receiptRow({
			id: creditedReceiptId,
			at: fundedAt - MINUTE_MS,
			transId,
			amount: receiptAmount,
			billRef: `ACC ${customer.first_name.toUpperCase()}`,
			payer: customer,
			intentId,
			transactionId: paymentId,
			verification: null,
		}),
		receiptRow({
			id: ctx.mintId(PAYMENT_RECEIPT, UNVERIFIED_RECEIPT_INDEX, unverifiedAt),
			at: unverifiedAt,
			transId: `SLV${base64url("unverified:0", 7)
				.toUpperCase()
				.replace(/[^A-Z0-9]/g, "8")}`,
			amount: 75_000,
			billRef: "INV-9999",
			payer: unverifiedPayer,
			intentId: null,
			transactionId: null,
			verification: UNVERIFIED_MARKER,
		}),
	]);

	await ctx.insertRows(
		"refunds",
		[
			"id",
			"payment_intent_id",
			"transaction_id",
			"customer_id",
			"amount",
			"currency",
			"reason",
			"status",
			"provider",
			"provider_reference",
			"provider_metadata",
			"idempotency_key",
			"description",
			"metadata",
			"succeeded_at",
			"created_at",
			"updated_at",
		],
		[
			[
				reversalRefundId,
				reversal.id,
				reversalTransactionId,
				reversal.customer_id,
				reversal.amount,
				"KES",
				"EXTERNAL_REVERSAL",
				"SUCCEEDED",
				"DARAJA",
				reversalReference,
				JSON.stringify({
					reversal_receipt: reversalReference,
					original_receipt: reversal.provider_transaction_id,
				}),
				`ext_rev_${reversalReference}`,
				"M-PESA reversed the payment",
				JSON.stringify({ source: "transaction_status" }),
				iso(reversedAt),
				iso(reversedAt),
				iso(reversedAt),
			],
		],
	);

	const history: Array<{
		at: number;
		amount: number;
		type: string;
		description: string;
		idempotencyKey: string | null;
		invoiceId: string | null;
		subscriptionId: string | null;
		receiptId: string | null;
		intentId: string | null;
	}> = [
		{
			at: creditedAt,
			amount: prorationCredit,
			type: "PRORATION_CREDIT",
			description: "Unused time on the canceled subscription",
			idempotencyKey: null,
			invoiceId: null,
			subscriptionId: subscription.id,
			receiptId: null,
			intentId: null,
		},
		{
			at: fundedAt,
			amount: receiptAmount,
			type: "PAYMENT_RECEIPT",
			description: `Paybill receipt ${transId}`,
			idempotencyKey: null,
			invoiceId: null,
			subscriptionId: null,
			receiptId: creditedReceiptId,
			intentId,
		},
		{
			at: appliedAt,
			amount: -applied,
			type: "INVOICE_APPLIED",
			description: "Applied to an open invoice",
			idempotencyKey: null,
			invoiceId: invoice.id,
			subscriptionId: null,
			receiptId: null,
			intentId: null,
		},
		{
			at: grantedAt,
			amount: granted,
			type: "ADJUSTMENT",
			description: "Goodwill credit for a delayed delivery",
			idempotencyKey: "studio-fixture-goodwill",
			invoiceId: null,
			subscriptionId: null,
			receiptId: null,
			intentId: null,
		},
		{
			at: debitedAt,
			amount: -debited,
			type: "ADJUSTMENT",
			description: "Correction of a duplicate goodwill credit",
			idempotencyKey: "studio-fixture-correction",
			invoiceId: null,
			subscriptionId: null,
			receiptId: null,
			intentId: null,
		},
	];

	const balanceRows: unknown[][] = [];
	const ledgerRows: unknown[][] = [];
	let groups = 0;
	const post = (
		at: number,
		amount: number,
		sourceType: string,
		sourceId: string,
		transactionId: string | null,
		debit: string,
		credit: string,
	) => {
		const groupId = ctx.mintId(BALANCE_LEDGER_GROUP, groups, at);
		groups += 1;
		for (const [account, direction] of [
			[debit, "DEBIT"],
			[credit, "CREDIT"],
		]) {
			ledgerRows.push([
				ctx.mintId(BALANCE_LEDGER, ledgerRows.length, at),
				groupId,
				account,
				direction,
				amount,
				"KES",
				sourceType,
				sourceId,
				transactionId,
				iso(at),
				account.startsWith("PROVIDER_") ? "DARAJA" : null,
			]);
		}
	};

	let balance = 0;
	for (let i = 0; i < history.length; i += 1) {
		const entry = history[i];
		balance += entry.amount;
		const id = ctx.mintId(BALANCE_TRANSACTION, i, entry.at);
		balanceRows.push([
			id,
			customer.id,
			entry.amount,
			balance,
			entry.type,
			"KES",
			entry.description,
			JSON.stringify({}),
			entry.idempotencyKey,
			entry.invoiceId,
			entry.subscriptionId,
			entry.receiptId,
			entry.intentId,
			null,
			iso(entry.at),
		]);
		if (entry.type === "PAYMENT_RECEIPT" && entry.intentId !== null) {
			post(
				entry.at,
				entry.amount,
				"payment_intent",
				entry.intentId,
				paymentId,
				"PROVIDER_CLEARING",
				"CUSTOMER_BALANCE",
			);
		} else if (entry.amount > 0) {
			post(
				entry.at,
				entry.amount,
				"customer_balance_transaction",
				id,
				null,
				"REVENUE",
				"CUSTOMER_BALANCE",
			);
		} else {
			post(
				entry.at,
				-entry.amount,
				"customer_balance_transaction",
				id,
				null,
				"CUSTOMER_BALANCE",
				"REVENUE",
			);
		}
	}
	post(
		reversedAt,
		reversal.amount,
		"refund",
		reversalRefundId,
		reversalTransactionId,
		"REFUNDS_PAYABLE",
		"PROVIDER_CLEARING",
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
			"invoice_id",
			"subscription_id",
			"payment_receipt_id",
			"payment_intent_id",
			"refund_id",
			"created_at",
		],
		balanceRows,
	);
	await ctx.insertRows(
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
			"created_at",
			"provider",
		],
		ledgerRows,
	);
	await ctx.pool.query(
		`update "customers" set "balance" = $2 where "id" = $1`,
		[customer.id, balance],
	);
	const usdBalance = 775;
	const usdBalanceAt = debitedAt + MINUTE_MS;
	const usdBalanceTxId = ctx.mintId(USD_BALANCE_TX, 0, usdBalanceAt);
	const usdBalanceGroupId = ctx.mintId(USD_LEDGER_GROUP, 0, usdBalanceAt);
	await ctx.insertRows(
		"customer_balances",
		["customer_id", "currency", "balance", "updated_at"],
		[
			[customer.id, "KES", balance, iso(debitedAt)],
			[customer.id, "USD", usdBalance, iso(usdBalanceAt)],
		],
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
			"invoice_id",
			"subscription_id",
			"payment_receipt_id",
			"payment_intent_id",
			"refund_id",
			"created_at",
		],
		[
			[
				usdBalanceTxId,
				customer.id,
				usdBalance,
				usdBalance,
				"ADJUSTMENT",
				"USD",
				"USD goodwill credit",
				JSON.stringify({}),
				"studio-fixture-usd-goodwill",
				null,
				null,
				null,
				null,
				null,
				iso(usdBalanceAt),
			],
		],
	);
	await ctx.insertRows(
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
			"created_at",
			"provider",
		],
		[
			[
				ctx.mintId(USD_LEDGER, 0, usdBalanceAt),
				usdBalanceGroupId,
				"REVENUE",
				"DEBIT",
				usdBalance,
				"USD",
				"customer_balance_transaction",
				usdBalanceTxId,
				null,
				iso(usdBalanceAt),
				null,
			],
			[
				ctx.mintId(USD_LEDGER, 1, usdBalanceAt),
				usdBalanceGroupId,
				"CUSTOMER_BALANCE",
				"CREDIT",
				usdBalance,
				"USD",
				"customer_balance_transaction",
				usdBalanceTxId,
				null,
				iso(usdBalanceAt),
				null,
			],
		],
	);
	await ctx.pool.query(
		`update "invoices" set "amount_paid" = "amount_paid" + $2, "amount_due" = "amount_due" - $2,
			"balance_applied" = $2, "updated_at" = $3
		where "id" = $1`,
		[invoice.id, applied, iso(appliedAt)],
	);
};

const seedUsdRows = async (core: Core) => {
	const customer = core.liveCustomers[0];
	const product = core.products[0];
	if (customer === undefined || product === undefined) return;
	const createdAt = EPOCH - 4 * DAY_MS;

	await ctx.insertRows(
		"prices",
		[
			"id",
			"product_id",
			"meter_id",
			"unit_amount",
			"currency",
			"type",
			"model",
			"billing_interval",
			"billing_interval_count",
			"trial_period_days",
			"usage_aggregation",
			"transform_quantity_divide_by",
			"transform_quantity_round",
			"active",
			"archived_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		[
			[
				ctx.mintId(USD_PRICE, 0, createdAt),
				product.id,
				null,
				2_500,
				"USD",
				"RECURRING",
				"FLAT",
				"MONTH",
				1,
				null,
				null,
				null,
				null,
				true,
				null,
				JSON.stringify({ tier: "usd" }),
				iso(createdAt),
				iso(createdAt),
			],
		],
	);

	const fixedDiscount = await query<{ id: string }>(
		`select id from discounts where type = 'FIXED_AMOUNT' order by created_at, id limit 1`,
	);
	if (fixedDiscount[0] !== undefined) {
		await ctx.insertRows(
			"discount_currency_options",
			[
				"id",
				"discount_id",
				"currency",
				"amount_off",
				"minimum_amount",
				"maximum_discount_amount",
				"created_at",
				"updated_at",
			],
			[
				[
					ctx.mintId(USD_DISCOUNT_OPTION, 0, createdAt),
					fixedDiscount[0].id,
					"USD",
					500,
					1_000,
					0,
					iso(createdAt),
					iso(createdAt),
				],
			],
		);
	}

	const intentId = ctx.mintId(USD_INTENT, 0, createdAt);
	const attemptId = ctx.mintId(USD_ATTEMPT, 0, createdAt);
	const receiptId = ctx.mintId(USD_RECEIPT, 0, createdAt + MINUTE_MS);
	const txId = ctx.mintId(USD_TRANSACTION, 0, createdAt + MINUTE_MS);
	const groupId = ctx.mintId(USD_LEDGER_GROUP, 1, createdAt + MINUTE_MS);
	const txHash =
		"0x7f1a9c2b4e6d80123456789abcdef0123456789abcdef0123456789abcdef012";
	const payerAddress = "0x1111111111111111111111111111111111111111";
	const recipientAddress = "0x2222222222222222222222222222222222222222";

	await ctx.insertRows(
		"payment_intents",
		[
			"id",
			"customer_id",
			"amount",
			"currency",
			"status",
			"description",
			"metadata",
			"completed_at",
			"created_at",
			"updated_at",
		],
		[
			[
				intentId,
				customer.id,
				1_500,
				"USD",
				"SUCCEEDED",
				"USD stablecoin payment",
				JSON.stringify({ source: "usd_fixture" }),
				iso(createdAt + MINUTE_MS),
				iso(createdAt),
				iso(createdAt + MINUTE_MS),
			],
		],
	);
	await ctx.insertRows(
		"payment_attempts",
		[
			"id",
			"payment_intent_id",
			"provider",
			"network",
			"account",
			"flow",
			"status",
			"provider_reference",
			"payer_type",
			"payer_identifier",
			"claimed_payer",
			"amount",
			"currency",
			"asset_id",
			"asset_symbol",
			"asset_decimals",
			"asset_unit",
			"asset_amount",
			"asset_offset",
			"asset_amount_received",
			"raw",
			"created_at",
			"updated_at",
		],
		[
			[
				attemptId,
				intentId,
				"STABLECOIN",
				"base",
				recipientAddress,
				"PAYER_TRANSFER",
				"SUCCEEDED",
				txHash,
				"address",
				payerAddress,
				payerAddress,
				1_500,
				"USD",
				"USDC",
				"USDC",
				6,
				"USD",
				"15000000",
				"0",
				"15000000",
				JSON.stringify({
					sender: payerAddress,
					block_time: iso(createdAt + 45 * SECOND_MS),
					exact_amount: "15000000",
					tx_hash: txHash,
				}),
				iso(createdAt),
				iso(createdAt + MINUTE_MS),
			],
		],
	);
	await ctx.pool.query(
		`update payment_intents set latest_attempt_id = $2 where id = $1`,
		[intentId, attemptId],
	);
	await ctx.insertRows(
		"transactions",
		[
			"id",
			"customer_id",
			"payment_intent_id",
			"amount",
			"currency",
			"type",
			"status",
			"provider",
			"provider_reference",
			"provider_metadata",
			"description",
			"metadata",
			"created_at",
			"updated_at",
		],
		[
			[
				txId,
				customer.id,
				intentId,
				1_500,
				"USD",
				"PAYMENT",
				"COMPLETED",
				"STABLECOIN",
				txHash,
				JSON.stringify({ network: "base", asset: "USDC" }),
				"USD stablecoin payment",
				JSON.stringify({}),
				iso(createdAt + MINUTE_MS),
				iso(createdAt + MINUTE_MS),
			],
		],
	);
	await ctx.insertRows("payment_receipts", PAYMENT_RECEIPT_COLUMNS, [
		[
			receiptId,
			"STABLECOIN",
			txHash,
			"USD-1001",
			1_500,
			"USD",
			darajaTime(createdAt + 45 * SECOND_MS),
			iso(createdAt + 45 * SECOND_MS),
			recipientAddress,
			"USD-1001",
			null,
			null,
			payerAddress,
			null,
			false,
			customer.first_name,
			null,
			customer.last_name,
			null,
			intentId,
			txId,
			JSON.stringify({ network: "base", asset: "USDC", tx_hash: txHash }),
			iso(createdAt + MINUTE_MS),
			iso(createdAt + MINUTE_MS),
			"SETTLED",
			"[]",
			"base",
			"USDC",
			"15000000",
			recipientAddress,
			iso(createdAt + 45 * SECOND_MS),
		],
	]);
	await ctx.insertRows(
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
			"created_at",
			"provider",
		],
		[
			[
				ctx.mintId(USD_LEDGER, 2, createdAt + MINUTE_MS),
				groupId,
				"PROVIDER_CLEARING",
				"DEBIT",
				1_500,
				"USD",
				"payment_intent",
				intentId,
				txId,
				iso(createdAt + MINUTE_MS),
				"STABLECOIN",
			],
			[
				ctx.mintId(USD_LEDGER, 3, createdAt + MINUTE_MS),
				groupId,
				"REVENUE",
				"CREDIT",
				1_500,
				"USD",
				"payment_intent",
				intentId,
				txId,
				iso(createdAt + MINUTE_MS),
				null,
			],
		],
	);

	const reviewIntentId = ctx.mintId(USD_INTENT, 1, createdAt + 2 * MINUTE_MS);
	const reviewAttemptId = ctx.mintId(USD_ATTEMPT, 1, createdAt + 2 * MINUTE_MS);
	const reviewReceiptId = ctx.mintId(USD_RECEIPT, 1, createdAt + 3 * MINUTE_MS);
	const reviewTxHash =
		"0x8a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809";
	const reviewPayerAddress = "0x3333333333333333333333333333333333333333";

	await ctx.insertRows(
		"payment_intents",
		[
			"id",
			"customer_id",
			"amount",
			"currency",
			"status",
			"description",
			"metadata",
			"completed_at",
			"created_at",
			"updated_at",
		],
		[
			[
				reviewIntentId,
				customer.id,
				775,
				"USD",
				"PROCESSING",
				"Pro plan USD transfer",
				JSON.stringify({ source: "usd_review_fixture" }),
				null,
				iso(createdAt + 2 * MINUTE_MS),
				iso(createdAt + 2 * MINUTE_MS),
			],
		],
	);
	await ctx.insertRows(
		"payment_attempts",
		[
			"id",
			"payment_intent_id",
			"provider",
			"network",
			"account",
			"flow",
			"status",
			"hint_reference",
			"payer_type",
			"payer_identifier",
			"claimed_payer",
			"amount",
			"currency",
			"asset_id",
			"asset_symbol",
			"asset_decimals",
			"asset_unit",
			"asset_amount",
			"asset_offset",
			"asset_amount_received",
			"raw",
			"created_at",
			"updated_at",
		],
		[
			[
				reviewAttemptId,
				reviewIntentId,
				"STABLECOIN",
				"base",
				recipientAddress,
				"PAYER_TRANSFER",
				"PENDING",
				reviewTxHash,
				"address",
				"0x4444444444444444444444444444444444444444",
				reviewPayerAddress,
				775,
				"USD",
				"USDC",
				"USDC",
				6,
				"USD",
				"7754213",
				"4213",
				"0",
				JSON.stringify({
					sender: reviewPayerAddress,
					tx_hash: reviewTxHash,
				}),
				iso(createdAt + 2 * MINUTE_MS),
				iso(createdAt + 2 * MINUTE_MS),
			],
		],
	);
	await ctx.pool.query(
		`update payment_intents set latest_attempt_id = $2 where id = $1`,
		[reviewIntentId, reviewAttemptId],
	);
	await ctx.insertRows(
		"payment_receipts",
		[
			...PAYMENT_RECEIPT_COLUMNS,
			"review_reason",
			"payer_type",
			"payer_identifier",
			"raw",
		],
		[
			[
				reviewReceiptId,
				"STABLECOIN",
				reviewTxHash,
				"USD-REVIEW-770",
				770,
				"USD",
				darajaTime(createdAt + 3 * MINUTE_MS),
				iso(createdAt + 3 * MINUTE_MS),
				recipientAddress,
				"USD-REVIEW-770",
				null,
				reviewTxHash,
				"",
				null,
				false,
				customer.first_name,
				null,
				customer.last_name,
				null,
				null,
				null,
				JSON.stringify({
					network: "base",
					asset: "USDC",
					tx_hash: reviewTxHash,
				}),
				iso(createdAt + 3 * MINUTE_MS),
				iso(createdAt + 3 * MINUTE_MS),
				"NEEDS_REVIEW",
				"[]",
				"base",
				"USDC",
				"7700000",
				recipientAddress,
				iso(createdAt + 3 * MINUTE_MS),
				"short_transfer",
				"address",
				reviewPayerAddress,
				JSON.stringify({
					screening: { status: "clear" },
					tx_hash: reviewTxHash,
				}),
			],
		],
	);
};

const seedProviderEvents = async (core: Core) => {
	interface ProviderRecord {
		at: number;
		eventType: string;
		fingerprint: JsonObject;
		payload: JsonValue;
		intentId: string | null;
		status: string;
	}
	const sessionByIntent = new Map<string, string>();
	for (const session of core.sessions) {
		if (session.payment_intent_id !== null) {
			sessionByIntent.set(session.payment_intent_id, session.id);
		}
	}
	const records: ProviderRecord[] = [];
	let succeeded = 0;
	for (const intent of core.intents) {
		const callback = intent.provider_metadata?.callback;
		const stk = callback?.Body?.stkCallback;
		if (callback === undefined || stk === undefined) {
			continue;
		}
		const values = new Map<string, string | number>();
		for (const item of stk.CallbackMetadata?.Item ?? []) {
			if (item.Value !== undefined) {
				values.set(item.Name, item.Value);
			}
		}
		const receiptNumber = values.get("MpesaReceiptNumber");
		const transactionDate = values.get("TransactionDate");
		const payerPhone = values.get("PhoneNumber");
		const parsed = {
			merchant_request_id: stk.MerchantRequestID,
			checkout_request_id: stk.CheckoutRequestID,
			result_code: stk.ResultCode,
			result_desc: stk.ResultDesc,
			success: stk.ResultCode === 0,
			amount: values.has("Amount") ? intent.amount : undefined,
			provider_receipt_number:
				receiptNumber === undefined ? undefined : String(receiptNumber),
			transaction_date:
				transactionDate === undefined ? undefined : String(transactionDate),
			phone_number: payerPhone === undefined ? undefined : String(payerPhone),
		};
		const at =
			toMs(intent.completed_at ?? intent.canceled_at ?? intent.updated_at) -
			SECOND_MS;
		records.push({
			at,
			eventType: "stk.callback",
			fingerprint: {
				provider: "DARAJA",
				checkout_request_id: parsed.checkout_request_id,
				result_code: parsed.result_code,
				provider_receipt_number: parsed.provider_receipt_number,
				amount: parsed.amount,
				phone_number: parsed.phone_number,
				transaction_date: parsed.transaction_date,
			},
			payload: { ...parsed, callback },
			intentId: intent.id,
			status: "processed",
		});
		if (intent.status !== "SUCCEEDED" || succeeded++ % 4 !== 1) {
			continue;
		}
		const transactionId = String(
			receiptNumber ?? intent.provider_transaction_id,
		);
		const result = {
			Result: {
				ResultType: 0,
				ResultCode: 0,
				ResultDesc: "The service request has been accepted successfully.",
				OriginatorConversationID: `AG_${darajaTime(at)}_${transactionId}`,
				ConversationID: `AG_${darajaTime(at)}_${base64url(intent.id, 18)}`,
				TransactionID: transactionId,
				ResultParameters: {
					ResultParameter: [
						{ Key: "ReceiptNo", Value: transactionId },
						{ Key: "TransactionStatus", Value: "Completed" },
						{ Key: "Amount", Value: intent.amount / 100 },
						{
							Key: "DebitPartyName",
							Value: `${parsed.phone_number ?? ""} - Customer`,
						},
					],
				},
			},
		};
		records.push({
			at: at + 15 * MINUTE_MS,
			eventType: "transaction.status.result",
			fingerprint: {
				provider: "DARAJA",
				kind: "transaction_status",
				provider_reference: intent.provider_transaction_id,
				transaction_id: transactionId,
				transaction_status: "Completed",
				result_code: 0,
			},
			payload: result,
			intentId: intent.id,
			status: "processed",
		});
	}
	for (const refund of core.refunds) {
		if (refund.status !== "SUCCEEDED" && refund.status !== "FAILED") {
			continue;
		}
		const ok = refund.status === "SUCCEEDED";
		const originator = `${refund.provider_reference ?? base64url(refund.id, 10)}-rev`;
		const callback = {
			Result: {
				ResultType: 0,
				ResultCode: ok ? 0 : 2001,
				ResultDesc: ok
					? "The service request is processed successfully."
					: "The initiator information is invalid.",
				OriginatorConversationID: originator,
				ConversationID: `AG_${base64url(`${refund.id}:conv`, 18)}`,
				TransactionID: refund.provider_reference ?? "",
			},
		};
		records.push({
			at: toMs(refund.succeeded_at ?? refund.created_at) - SECOND_MS,
			eventType: "reversal.result",
			fingerprint: {
				provider: "DARAJA",
				kind: "reversal",
				originator_conversation_id: originator,
				result_code: callback.Result.ResultCode,
			},
			payload: {
				originator_conversation_id: originator,
				result_code: callback.Result.ResultCode,
				result_desc: callback.Result.ResultDesc,
				success: ok,
				callback,
			},
			intentId: refund.payment_intent_id,
			status: ok ? "processed" : "ignored",
		});
	}
	records.sort((a, b) => a.at - b.at);

	const rows: unknown[][] = [];
	for (let n = 0; n < records.length; n += 1) {
		const record = records[n];
		const raw = stableStringify(record.payload);
		rows.push([
			ctx.mintId(PROVIDER_EVENT, n, record.at),
			"DARAJA",
			"default",
			sha256(stableStringify(record.fingerprint)),
			record.eventType,
			record.intentId,
			record.intentId === null
				? null
				: (sessionByIntent.get(record.intentId) ?? null),
			raw,
			sha256(raw),
			record.status,
			iso(record.at + 400),
			iso(record.at),
			iso(record.at + 400),
		]);
	}
	await ctx.insertRows(
		"provider_event_records",
		[
			"id",
			"provider",
			"provider_account_id",
			"event_id",
			"event_type",
			"payment_intent_id",
			"checkout_session_id",
			"raw_payload",
			"payload_hash",
			"status",
			"processed_at",
			"created_at",
			"updated_at",
		],
		rows,
	);
};

const IDEMPOTENCY_TTL_MS = 24 * HOUR_MS;
const IDEMPOTENCY_LOCK_MS = 5 * MINUTE_MS;

const seedIdempotencyRecords = async (core: Core) => {
	interface Entry {
		at: number;
		scope: string;
		key: string;
		params: JsonObject;
		status: "completed" | "failed" | "pending";
		responseStatus: number | null;
		body: JsonValue;
	}
	const entries: Entry[] = [];
	const unix = (ms: number) => Math.floor(ms / 1000);
	for (const intent of core.intents) {
		if (intent.idempotency_key === null) {
			continue;
		}
		const at = toMs(intent.created_at);
		entries.push({
			at,
			scope: `payment_intent.create:cus_${intent.customer_id}`,
			key: intent.idempotency_key,
			params: {
				amount: intent.amount,
				currency: "KES",
				customer: `cus_${intent.customer_id}`,
				phone_number: intent.phone_number,
				description: intent.description,
			},
			status: "completed",
			responseStatus: 201,
			body: {
				id: `pi_${intent.id}`,
				object: "payment_intent",
				amount: intent.amount,
				currency: "KES",
				customer: `cus_${intent.customer_id}`,
				status: "REQUIRES_CONFIRMATION",
				created: unix(at),
			},
		});
		if (intent.status === "SUCCEEDED" || intent.status === "FAILED") {
			const confirmedAt = at + 40 * SECOND_MS;
			entries.push({
				at: confirmedAt,
				scope: `payment_intent.confirm:pi_${intent.id}`,
				key: `confirm-${intent.idempotency_key}`,
				params: { phone_number: intent.phone_number },
				status: "completed",
				responseStatus: 200,
				body: {
					id: `pi_${intent.id}`,
					object: "payment_intent",
					status: "PROCESSING",
					provider_transaction_id: intent.provider_transaction_id,
				},
			});
		}
	}
	for (const refund of core.refunds) {
		if (refund.idempotency_key === null) {
			continue;
		}
		const at = toMs(refund.created_at);
		entries.push({
			at,
			scope: `refund.create:pi_${refund.payment_intent_id}`,
			key: refund.idempotency_key,
			params: {
				payment_intent: `pi_${refund.payment_intent_id}`,
				amount: refund.amount,
				reason: refund.reason,
			},
			status: "completed",
			responseStatus: 201,
			body: {
				id: `ref_${refund.id}`,
				object: "refund",
				amount: refund.amount,
				status: "PENDING",
				created: unix(at),
			},
		});
	}
	for (let i = 0; i < core.sessions.length; i += 1) {
		const session = core.sessions[i];
		const orderRef = session.metadata?.orderRef;
		const at = toMs(session.created_at);
		entries.push({
			at,
			scope: `checkout_session.create:cus_${session.customer_id}`,
			key: `checkout-${orderRef ?? `CO-${2000 + i}`}`,
			params: {
				customer: `cus_${session.customer_id}`,
				mode: session.mode,
				success_url: "/checkout/success",
				cancel_url: "/checkout/cancel",
			},
			status: "completed",
			responseStatus: 201,
			body: {
				id: `cs_${session.id}`,
				object: "checkout_session",
				mode: session.mode,
				status: "OPEN",
				created: unix(at),
			},
		});
	}
	const deleted = core.customers.find((customer) => customer.deleted);
	if (deleted !== undefined) {
		const at = toMs(deleted.deleted_at ?? deleted.created_at) + 2 * DAY_MS;
		entries.push({
			at,
			scope: `payment_intent.create:cus_${deleted.id}`,
			key: "order-ACME-2207",
			params: {
				amount: 350_000,
				currency: "KES",
				customer: `cus_${deleted.id}`,
				phone_number: deleted.phone_number,
				description: "Payment for order ACME-2207",
			},
			status: "failed",
			responseStatus: 404,
			body: {
				error: {
					type: "invalid_request_error",
					code: "resource_missing",
					message: `No such customer: cus_${deleted.id}`,
				},
			},
		});
	}
	const pendingCustomer = core.liveCustomers.at(-1);
	if (pendingCustomer !== undefined) {
		entries.push({
			at: EPOCH - 3 * MINUTE_MS,
			scope: `payment_intent.create:cus_${pendingCustomer.id}`,
			key: "order-ACME-2311",
			params: {
				amount: 275_000,
				currency: "KES",
				customer: `cus_${pendingCustomer.id}`,
				phone_number: pendingCustomer.phone_number,
				description: "Payment for order ACME-2311",
			},
			status: "pending",
			responseStatus: null,
			body: null,
		});
	}
	entries.sort((a, b) => a.at - b.at);

	const rows: unknown[][] = [];
	for (let n = 0; n < entries.length; n += 1) {
		const entry = entries[n];
		const settledAt = entry.at + 180 + (n % 7) * 45;
		rows.push([
			ctx.mintId(IDEMPOTENCY_RECORD, n, entry.at),
			entry.scope,
			entry.key,
			sha256(stableStringify(entry.params)),
			entry.status,
			entry.status === "completed" ? stableStringify(entry.body) : null,
			entry.responseStatus,
			entry.status === "failed" ? stableStringify(entry.body) : null,
			entry.status === "pending" ? iso(entry.at + IDEMPOTENCY_LOCK_MS) : null,
			entry.status === "completed" ? iso(settledAt) : null,
			entry.status === "failed" ? iso(settledAt) : null,
			iso(entry.at + IDEMPOTENCY_TTL_MS),
			iso(entry.at),
			iso(entry.status === "pending" ? entry.at : settledAt),
		]);
	}
	await ctx.insertRows(
		"idempotency_records",
		[
			"id",
			"scope",
			"key",
			"request_hash",
			"status",
			"response_body",
			"response_status",
			"error_body",
			"locked_until",
			"completed_at",
			"failed_at",
			"expires_at",
			"created_at",
			"updated_at",
		],
		rows,
	);
};

const seedSessionEvents = async (core: Core) => {
	const rows: unknown[][] = [];
	for (const session of core.sessions) {
		for (const event of core.events) {
			if (
				event.object_id !== session.id &&
				(session.payment_intent_id === null ||
					event.object_id !== session.payment_intent_id)
			) {
				continue;
			}
			const createdAt = toMs(event.created_at);
			rows.push([
				ctx.mintId(SESSION_EVENT, rows.length, createdAt),
				session.id,
				event.id,
				iso(createdAt),
			]);
		}
	}
	await ctx.insertRows(
		"session_events",
		["id", "session_id", "event_id", "created_at"],
		rows,
	);
};

interface AuditEntry {
	at: number;
	action: "CREATE" | "UPDATE" | "DELETE" | "CANCEL";
	actor: "API" | "SYSTEM";
	objectType: string;
	objectId: string;
	changes: JsonObject;
	requestId?: string;
}

const API_CLIENTS = [
	{
		id: "apikey_backend_production",
		ip: "102.135.168.24",
		userAgent: "acme-backend/2.14.0 senly-node/1.4.2",
	},
	{
		id: "apikey_studio",
		ip: "41.90.64.18",
		userAgent:
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
	},
];

const SYSTEM_CLIENT = {
	id: "worker:billing",
	ip: "10.0.4.12",
	userAgent: "senly-worker/1.4.2",
};

let auditTrail: AuditEntry[];

const collectCoreAudit = (core: Core) => {
	for (const product of core.products) {
		auditTrail.push({
			at: toMs(product.created_at),
			action: "CREATE",
			actor: "API",
			objectType: "product",
			objectId: `prod_${product.id}`,
			changes: { after: { name: product.name, type: product.type } },
		});
	}
	for (const price of core.prices) {
		auditTrail.push({
			at: toMs(price.created_at),
			action: "CREATE",
			actor: "API",
			objectType: "price",
			objectId: `price_${price.id}`,
			changes: {
				after: {
					product: `prod_${price.product_id}`,
					type: price.type,
					unit_amount: price.unit_amount,
				},
			},
		});
		if (!price.active) {
			auditTrail.push({
				at: toMs(price.archived_at ?? price.updated_at),
				action: "UPDATE",
				actor: "API",
				objectType: "price",
				objectId: `price_${price.id}`,
				changes: { before: { active: true }, after: { active: false } },
			});
		}
	}
	for (const discount of core.discounts) {
		auditTrail.push({
			at: toMs(discount.created_at),
			action: "CREATE",
			actor: "API",
			objectType: "discount",
			objectId: `di_${discount.id}`,
			changes: { after: { code: discount.code } },
		});
	}
	for (const customer of core.customers) {
		auditTrail.push({
			at: toMs(customer.created_at),
			action: "CREATE",
			actor: "API",
			objectType: "customer",
			objectId: `cus_${customer.id}`,
			changes: {
				after: { email: customer.email, first_name: customer.first_name },
			},
		});
		if (customer.deleted) {
			auditTrail.push({
				at: toMs(customer.deleted_at ?? customer.created_at),
				action: "DELETE",
				actor: "API",
				objectType: "customer",
				objectId: `cus_${customer.id}`,
				changes: { before: { email: customer.email, deleted: false } },
			});
		}
	}
	for (const subscription of core.subscriptions) {
		auditTrail.push({
			at: toMs(subscription.created_at),
			action: "CREATE",
			actor: "API",
			objectType: "subscription",
			objectId: `sub_${subscription.id}`,
			changes: {
				after: {
					customer: `cus_${subscription.customer_id}`,
					status: "INCOMPLETE",
				},
			},
		});
		if (subscription.canceled_at !== null) {
			auditTrail.push({
				at: toMs(subscription.canceled_at),
				action: "CANCEL",
				actor: "API",
				objectType: "subscription",
				objectId: `sub_${subscription.id}`,
				changes: {
					before: { status: "ACTIVE" },
					after: { status: "CANCELED" },
				},
			});
		}
	}
	for (const invoice of core.invoices) {
		if (invoice.status !== "PAID" || invoice.paid_at === null) {
			continue;
		}
		const intent =
			invoice.payment_intent_id === null
				? undefined
				: core.intentById.get(invoice.payment_intent_id);
		auditTrail.push({
			at: toMs(invoice.paid_at),
			action: "UPDATE",
			actor: "SYSTEM",
			objectType: "invoice",
			objectId: `in_${invoice.id}`,
			changes: {
				before: { status: "OPEN" },
				after: { status: "PAID", amount_paid: invoice.amount_paid },
			},
			requestId: `cb:${intent?.provider_transaction_id ?? invoice.number}`,
		});
	}
	for (const refund of core.refunds) {
		auditTrail.push({
			at: toMs(refund.created_at),
			action: "CREATE",
			actor: "API",
			objectType: "refund",
			objectId: `ref_${refund.id}`,
			changes: {
				after: {
					payment_intent: `pi_${refund.payment_intent_id}`,
					amount: refund.amount,
					reason: refund.reason,
				},
			},
		});
	}
};

const seedAuditLogs = async () => {
	auditTrail.sort((a, b) => a.at - b.at);
	const rows: unknown[][] = [];
	for (let n = 0; n < auditTrail.length; n += 1) {
		const entry = auditTrail[n];
		const client =
			entry.actor === "SYSTEM"
				? SYSTEM_CLIENT
				: API_CLIENTS[n % API_CLIENTS.length];
		const at = entry.at + 150;
		rows.push([
			ctx.mintId(AUDIT_LOG, n, at),
			entry.action,
			entry.actor,
			client.id,
			entry.objectType,
			entry.objectId,
			JSON.stringify(entry.changes),
			client.ip,
			client.userAgent,
			API_VERSION,
			JSON.stringify({
				request_id: entry.requestId ?? `req_${base64url(`audit:${n}`, 14)}`,
			}),
			iso(at),
		]);
	}
	await ctx.insertRows(
		"audit_logs",
		[
			"id",
			"action",
			"actor_type",
			"actor_id",
			"object_type",
			"object_id",
			"changes",
			"ip_address",
			"user_agent",
			"api_version",
			"metadata",
			"created_at",
		],
		rows,
	);
};

export const seedExtra = async (context: ExtraSeedContext): Promise<void> => {
	ctx = context;
	random = createRandom(RANDOM_SEED);
	auditTrail = [];

	const core = await loadCore();
	collectCoreAudit(core);
	await seedAgents(core);
	await seedDiscountRestrictions(core);
	await seedUsageRecords(core);
	await seedSubscriptionSchedules(core);
	const benefits = await seedBenefits(core);
	const productBenefits = await seedProductBenefits(core, benefits);
	await seedBenefitFiles(benefits);
	const grants = await seedBenefitGrants(core, productBenefits);
	await seedLicenseKeys(grants);
	await seedMeterCredits(core, grants);
	const fulfillments = await seedBenefitDelivery(grants);
	await seedBenefitEvents(benefits, grants, fulfillments);
	await seedPaymentReceipts(core);
	await seedCustomerBalance(core);
	await seedUsdRows(core);
	await seedProviderEvents(core);
	await seedIdempotencyRecords(core);
	await seedSessionEvents(core);
	await seedAuditLogs();

	for (const table of [
		"discount_prices",
		"discount_customers",
		"product_benefits",
	]) {
		await ctx.pool.query(
			`select setval(pg_get_serial_sequence('"${table}"', 'id'), max("id")) from "${table}"`,
		);
	}
};
