import { applySchema, pool as fixturePool, type Queryable } from "./database";
import { SEEDED_EXTRA_TABLES, seedExtra } from "./seed-extra";
import { SEEDED_OPS_TABLES, seedOps } from "./seed-ops";
import { payerHashWithInstanceSecret, resolveSigningSecret } from "./signing";

const EPOCH = Date.UTC(2026, 0, 5, 9, 0, 0);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const API_VERSION = "2026-11-26";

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

const RANDOM_SEED = 0x5e_41_79;

// Bound per `seed()` call so the row builders below need not thread the client and PRNG through.
let random: () => number;
let pool: Queryable;
let mintedIds: Map<string, string>;

const hash32 = (key: number) => {
	let t = (key + 0x6d2b79f5) >>> 0;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return (t ^ (t >>> 14)) >>> 0;
};

const hex = (value: number, width: number) =>
	value.toString(16).padStart(width, "0");

const mintId = (family: number, index: number, createdAt: number) => {
	if (index > 0xfff || !Number.isInteger(createdAt) || createdAt < 0) {
		throw new Error(`fixture id ${family}:${index} cannot encode ${createdAt}`);
	}
	const key = `${family}:${index}`;
	if (mintedIds.has(key)) {
		throw new Error(`fixture id ${key} minted twice`);
	}
	const time = hex(createdAt, 12);
	const seed = family * 0x1000 + index;
	const high = hash32(seed);
	const low = hash32(seed ^ 0x5bd1e995);
	const id = `${time.slice(0, 8)}-${time.slice(8)}-7${hex(index, 3)}-${hex(0x8000 | (high >>> 18), 4)}-${hex(high & 0xffff, 4)}${hex(low, 8)}`;
	mintedIds.set(key, id);
	return id;
};

/** A foreign key is recomputed from the row's family and index instead of threaded through. */
const uuidFor = (family: number, index: number) => {
	const id = mintedIds.get(`${family}:${index}`);
	if (id === undefined) {
		throw new Error(
			`fixture id ${family}:${index} referenced before it was minted`,
		);
	}
	return id;
};

const serialFor = (family: number, index: number) => family * 1_000_000 + index;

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
const METER = 13;
const PRICE_TIER = 14;
const DISCOUNT = 15;
const DISCOUNT_REDEMPTION = 16;
const DISCOUNT_PRODUCT = 17;
const INVOICE_LINE = 18;
const SUBSCRIPTION_ITEM = 19;
const SUBSCRIPTION_SEAT = 20;
const CHECKOUT_SESSION = 21;
const CHECKOUT_LINE = 22;
const USAGE_EVENT = 23;
const PAYMENT_METHOD = 24;
const LEDGER_GROUP = 25;
const PAYMENT_ATTEMPT = 26;

const iso = (ms: number) => new Date(ms).toISOString();

export const SEEDED_TABLES = [
	"customers",
	"payment_methods",
	"products",
	"meters",
	"prices",
	"price_tiers",
	"discounts",
	"discount_products",
	"subscriptions",
	"subscription_items",
	"subscription_seats",
	"usage_events",
	"payment_intents",
	"payment_attempts",
	"checkout_sessions",
	"checkout_session_line_items",
	"invoices",
	"invoice_line_items",
	"discount_redemptions",
	"transactions",
	"refunds",
	"events",
	"webhook_endpoints",
	"webhook_deliveries",
	"ledger_entries",
	...SEEDED_EXTRA_TABLES,
	...SEEDED_OPS_TABLES,
];

const CURRENCY_TABLES = new Set([
	"customer_balance_transactions",
	"prices",
	"price_tiers",
	"discount_redemptions",
	"subscriptions",
	"invoices",
	"invoice_line_items",
	"payment_links",
	"checkout_sessions",
	"payment_intents",
	"transactions",
	"payment_receipts",
	"agent_quotes",
	"agent_orders",
	"refunds",
	"payouts",
	"ledger_entries",
	"revenue_recognition_slices",
	"provider_callbacks",
	"credit_notes",
	"payment_attempts",
	"reporting_values",
	"customer_balances",
	"agent_authorization_policy_limits",
	"payout_limit_locks",
	"discount_currency_options",
	"price_currency_options",
	"price_tier_currency_options",
]);

const insertRows = async (
	table: string,
	columns: string[],
	rows: unknown[][],
): Promise<void> => {
	if (rows.length === 0) {
		return;
	}
	const addCurrency =
		CURRENCY_TABLES.has(table) && !columns.includes("currency");
	const effectiveColumns = addCurrency ? [...columns, "currency"] : columns;
	const width = effectiveColumns.length;
	const tuples: string[] = [];
	const params: unknown[] = [];
	for (let r = 0; r < rows.length; r += 1) {
		const slots: string[] = [];
		for (let c = 0; c < width; c += 1) {
			slots.push(`$${r * width + c + 1}`);
		}
		tuples.push(`(${slots.join(", ")})`);
		params.push(...rows[r]);
		if (addCurrency) {
			params.push("KES");
		}
	}
	const names: string[] = [];
	for (const column of effectiveColumns) {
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

const customerLastName = (index: number) =>
	LAST_NAMES[
		(index * 7 + Math.floor(index / LAST_NAMES.length)) % LAST_NAMES.length
	];

const customerEmail = (index: number) =>
	`${FIRST_NAMES[index % FIRST_NAMES.length].toLowerCase()}.${customerLastName(index).toLowerCase()}${index}@${EMAIL_DOMAINS[index % EMAIL_DOMAINS.length]}`;

const customerPhone = (index: number) =>
	`+2547${(10_000_000 + index * 137_021).toString()}`;

const customerExternalId = (index: number) =>
	`crm_${(4_000 + index).toString().padStart(6, "0")}`;

const customerCreatedAt = (index: number) =>
	EPOCH - (39 - index) * 3 * DAY_MS - index * 7 * HOUR_MS;

const isDeletedCustomer = (i: number) => i % 13 === 12;

const CUSTOMER_COUNT = 40;

const LIVE_CUSTOMERS: number[] = [];
for (let i = 0; i < CUSTOMER_COUNT; i += 1) {
	if (!isDeletedCustomer(i)) {
		LIVE_CUSTOMERS.push(i);
	}
}

const customerName = (index: number) =>
	`${FIRST_NAMES[index % FIRST_NAMES.length]} ${customerLastName(index)}`;

const seedCustomers = async () => {
	const columns = [
		"id",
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
	for (let i = 0; i < CUSTOMER_COUNT; i += 1) {
		const createdAt = customerCreatedAt(i);
		const deleted = isDeletedCustomer(i);
		rows.push([
			mintId(CUSTOMER, i, createdAt),
			customerPhone(i),
			FIRST_NAMES[i % FIRST_NAMES.length],
			customerLastName(i),
			customerEmail(i),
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
			customerExternalId(i),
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

const productTax = (index: number) =>
	PRODUCT_NAMES[index] === "Hardware Reader" ? 16 : 0;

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
			mintId(PRODUCT, i, createdAt),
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
				? JSON.stringify({ height: 4.5, length: 14, weight: 220, width: 8 })
				: null,
			physical,
			`https://acme.test/products/${slug}`,
			i !== 6,
			JSON.stringify({
				segment: i < 3 ? "smb" : "enterprise",
				sku: `SKU-${i + 1}`,
			}),
			false,
			productTax(i),
			iso(createdAt),
			iso(createdAt + 30 * DAY_MS),
		]);
	}
	await insertRows("products", columns, rows);
};

type Aggregation = "SUM" | "COUNT" | "MAX" | "LAST_DURING_PERIOD";

type MeterSpec = {
	name: string;
	slug: string;
	eventName: string;
	aggregation: Aggregation;
	property: string | null;
	active: boolean;
	team: string;
	createdAt: number;
	updatedAt: number;
};

const METER_SPECS: MeterSpec[] = [
	{
		name: "API calls",
		slug: "api-calls",
		eventName: "api.call",
		aggregation: "SUM",
		property: "quantity",
		active: true,
		team: "platform",
		createdAt: EPOCH - 290 * DAY_MS,
		updatedAt: EPOCH - 288 * DAY_MS,
	},
	{
		name: "SMS sent",
		slug: "sms-sent",
		eventName: "sms.sent",
		aggregation: "COUNT",
		property: null,
		active: false,
		team: "messaging",
		createdAt: EPOCH - 200 * DAY_MS,
		updatedAt: EPOCH - 12 * DAY_MS,
	},
	{
		name: "AI tokens",
		slug: "ai-tokens",
		eventName: "ai.tokens",
		aggregation: "SUM",
		property: "tokens",
		active: true,
		team: "assistant",
		createdAt: EPOCH - 160 * DAY_MS,
		updatedAt: EPOCH - 158 * DAY_MS,
	},
	{
		name: "Storage",
		slug: "storage",
		eventName: "storage.usage",
		aggregation: "MAX",
		property: "gb",
		active: true,
		team: "platform",
		createdAt: EPOCH - 155 * DAY_MS,
		updatedAt: EPOCH - 153 * DAY_MS,
	},
	{
		name: "Voice minutes",
		slug: "voice-minutes",
		eventName: "voice.call",
		aggregation: "SUM",
		property: "seconds",
		active: true,
		team: "messaging",
		createdAt: EPOCH - 150 * DAY_MS,
		updatedAt: EPOCH - 148 * DAY_MS,
	},
	{
		name: "Report exports",
		slug: "report-exports",
		eventName: "report.exported",
		aggregation: "COUNT",
		property: null,
		active: true,
		team: "analytics",
		createdAt: EPOCH - 145 * DAY_MS,
		updatedAt: EPOCH - 143 * DAY_MS,
	},
	{
		name: "POS terminals",
		slug: "pos-terminals",
		eventName: "terminal.snapshot",
		aggregation: "LAST_DURING_PERIOD",
		property: "terminals",
		active: true,
		team: "hardware",
		createdAt: EPOCH - 140 * DAY_MS,
		updatedAt: EPOCH - 138 * DAY_MS,
	},
	{
		name: "Payout requests",
		slug: "payout-requests",
		eventName: "payout.requested",
		aggregation: "COUNT",
		property: null,
		active: true,
		team: "treasury",
		createdAt: EPOCH - 40 * DAY_MS,
		updatedAt: EPOCH - 40 * DAY_MS + HOUR_MS,
	},
];

const API_CALLS_METER = 0;
const SMS_METER = 1;
const AI_TOKENS_METER = 2;
const STORAGE_METER = 3;
const VOICE_METER = 4;
const REPORTS_METER = 5;
const TERMINALS_METER = 6;
const PAYOUTS_METER = 7;

const seedMeters = async () => {
	const rows: unknown[][] = [];
	for (let i = 0; i < METER_SPECS.length; i += 1) {
		const spec = METER_SPECS[i];
		rows.push([
			mintId(METER, i, spec.createdAt),
			spec.name,
			spec.slug,
			spec.eventName,
			null,
			spec.aggregation,
			spec.property,
			spec.active,
			JSON.stringify({ team: spec.team }),
			iso(spec.createdAt),
			iso(spec.updatedAt),
		]);
	}
	await insertRows(
		"meters",
		[
			"id",
			"name",
			"slug",
			"event_name",
			"filter",
			"aggregation",
			"aggregation_property",
			"active",
			"metadata",
			"created_at",
			"updated_at",
		],
		rows,
	);
};

/** Explicit rows, because spelling out each combination is the only readable way to satisfy the six `prices` check constraints. */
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
	{
		product: 5,
		amount: 0,
		type: "RECURRING",
		model: "TIERED",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "SUM",
	},
	{
		product: 5,
		amount: 0,
		type: "RECURRING",
		model: "VOLUME",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "SUM",
	},
	{
		product: 5,
		amount: 50_000,
		type: "RECURRING",
		model: "PACKAGE",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: null,
		divideBy: 10,
		round: "UP",
	},
	{
		product: 5,
		amount: 50,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "SUM",
		meter: API_CALLS_METER,
	},
	{
		product: 5,
		amount: 1,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "SUM",
		meter: AI_TOKENS_METER,
	},
	{
		product: 5,
		amount: 2_000,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "MAX",
		meter: STORAGE_METER,
	},
	{
		product: 5,
		amount: 5,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "SUM",
		meter: VOICE_METER,
	},
	{
		product: 5,
		amount: 1_000,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "COUNT",
		meter: REPORTS_METER,
	},
	{
		product: 5,
		amount: 30_000,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "LAST_DURING_PERIOD",
		meter: TERMINALS_METER,
	},
	{
		product: 5,
		amount: 2_500,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "COUNT",
		meter: PAYOUTS_METER,
		createdAt: EPOCH - 39 * DAY_MS,
	},
	{
		product: 5,
		amount: 150,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "COUNT",
		meter: SMS_METER,
		createdAt: EPOCH - 198 * DAY_MS,
	},
];

const ARCHIVED_PRICE = 8;
const SMS_PRICE = PRICE_SPECS.findIndex((spec) => spec.meter === SMS_METER);
const GRADUATED_PRICE = PRICE_SPECS.findIndex(
	(spec) => spec.model === "TIERED",
);
const VOLUME_PRICE = PRICE_SPECS.findIndex((spec) => spec.model === "VOLUME");

const PRICE_TIER_SPECS = [
	{ price: GRADUATED_PRICE, upTo: 100, unit: 500 },
	{ price: GRADUATED_PRICE, upTo: 1_000, unit: 300 },
	{ price: GRADUATED_PRICE, upTo: null, unit: 100 },
	{ price: VOLUME_PRICE, upTo: 50, unit: 1_000 },
	{ price: VOLUME_PRICE, upTo: null, unit: 700 },
];

const priceCreatedAt = (index: number) =>
	PRICE_SPECS[index].createdAt ?? EPOCH - (280 - index * 9) * DAY_MS;

const PRICE_ARCHIVED_AT = new Map([
	[ARCHIVED_PRICE, priceCreatedAt(ARCHIVED_PRICE) + 60 * DAY_MS],
	[SMS_PRICE, METER_SPECS[SMS_METER].updatedAt],
]);

const seedPrices = async () => {
	const columns = [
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
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < PRICE_SPECS.length; i += 1) {
		const spec = PRICE_SPECS[i];
		const createdAt = priceCreatedAt(i);
		const archivedAt = PRICE_ARCHIVED_AT.get(i);
		rows.push([
			mintId(PRICE, i, createdAt),
			uuidFor(PRODUCT, spec.product),
			spec.meter === undefined ? null : uuidFor(METER, spec.meter),
			spec.amount,
			"KES",
			spec.type,
			spec.model,
			spec.interval,
			spec.count,
			spec.trial,
			spec.aggregation,
			spec.divideBy ?? null,
			spec.round ?? null,
			archivedAt === undefined,
			archivedAt === undefined ? null : iso(archivedAt),
			JSON.stringify({
				ledgerCode: `REV-${200 + i}`,
				taxInclusive: i % 2 === 0,
			}),
			iso(createdAt),
			iso(Math.min(createdAt + 5 * DAY_MS, EPOCH - HOUR_MS)),
		]);
	}
	await insertRows("prices", columns, rows);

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

const seedPriceTiers = async () => {
	const rows: unknown[][] = [];
	for (let i = 0; i < PRICE_TIER_SPECS.length; i += 1) {
		const tier = PRICE_TIER_SPECS[i];
		rows.push([
			serialFor(PRICE_TIER, i),
			uuidFor(PRICE, tier.price),
			tier.upTo,
			tier.unit,
			0,
			"KES",
			iso(priceCreatedAt(tier.price)),
		]);
	}
	await insertRows(
		"price_tiers",
		[
			"id",
			"price_id",
			"up_to",
			"unit_amount",
			"flat_amount",
			"currency",
			"created_at",
		],
		rows,
	);
};

type DiscountSpec = {
	code: string;
	name: string;
	type: "PERCENTAGE" | "FIXED_AMOUNT";
	value: number;
	minimum: number;
	duration: "ONCE" | "FOREVER" | "REPEATING";
	months: number | null;
	allProducts: boolean;
	allPrices: boolean;
	allCustomers: boolean;
	maxUses: number | null;
	perCustomer: number;
	startsAt: number | null;
	expiresAt: number | null;
	deleted: boolean;
};

const DISCOUNT_SPECS: DiscountSpec[] = [
	{
		code: "WELCOME20",
		name: "Welcome offer",
		type: "PERCENTAGE",
		value: 20,
		minimum: 0,
		duration: "ONCE",
		months: null,
		allProducts: true,
		allPrices: true,
		allCustomers: true,
		maxUses: 1_000,
		perCustomer: 1,
		startsAt: null,
		expiresAt: null,
		deleted: false,
	},
	{
		code: "KES500OFF",
		name: "KES 500 off",
		type: "FIXED_AMOUNT",
		value: 50_000,
		minimum: 200_000,
		duration: "FOREVER",
		months: null,
		allProducts: true,
		allPrices: true,
		allCustomers: true,
		maxUses: 250,
		perCustomer: 1,
		startsAt: null,
		expiresAt: null,
		deleted: false,
	},
	{
		code: "WORKSHOP10",
		name: "Workshop bundle",
		type: "PERCENTAGE",
		value: 10,
		minimum: 0,
		duration: "REPEATING",
		months: 3,
		allProducts: false,
		allPrices: false,
		allCustomers: true,
		maxUses: 50,
		perCustomer: 1,
		startsAt: null,
		expiresAt: null,
		deleted: false,
	},
	{
		code: "SUMMER",
		name: "Summer sale",
		type: "PERCENTAGE",
		value: 15,
		minimum: 0,
		duration: "ONCE",
		months: null,
		allProducts: true,
		allPrices: true,
		allCustomers: true,
		maxUses: 200,
		perCustomer: 1,
		startsAt: EPOCH - 60 * DAY_MS,
		expiresAt: EPOCH - 30 * DAY_MS,
		deleted: false,
	},
	{
		code: "LAUNCH100",
		name: "First hundred customers",
		type: "FIXED_AMOUNT",
		value: 10_000,
		minimum: 0,
		duration: "ONCE",
		months: null,
		allProducts: true,
		allPrices: true,
		allCustomers: true,
		maxUses: 100,
		perCustomer: 3,
		startsAt: null,
		expiresAt: null,
		deleted: false,
	},
	{
		code: "RETIRED",
		name: "Retired promotion",
		type: "PERCENTAGE",
		value: 5,
		minimum: 0,
		duration: "ONCE",
		months: null,
		allProducts: true,
		allPrices: true,
		allCustomers: true,
		maxUses: null,
		perCustomer: 1,
		startsAt: null,
		expiresAt: null,
		deleted: true,
	},
	{
		code: "PARTNER15",
		name: "Partner rate",
		type: "PERCENTAGE",
		value: 15,
		minimum: 0,
		duration: "FOREVER",
		months: null,
		allProducts: true,
		allPrices: false,
		allCustomers: false,
		maxUses: null,
		perCustomer: 1,
		startsAt: null,
		expiresAt: null,
		deleted: false,
	},
];

const WELCOME_DISCOUNT = 0;
const KES500_DISCOUNT = 1;
const WORKSHOP_DISCOUNT = 2;
const SUMMER_DISCOUNT = 3;
const LAUNCH_DISCOUNT = 4;
const PARTNER_DISCOUNT = 6;

const WORKSHOP_PRODUCTS = [0, 3];

const discountCreatedAt = (index: number) =>
	EPOCH - (120 - index * 10) * DAY_MS;

const seedDiscounts = async () => {
	const rows: unknown[][] = [];
	for (let i = 0; i < DISCOUNT_SPECS.length; i += 1) {
		const spec = DISCOUNT_SPECS[i];
		const createdAt = discountCreatedAt(i);
		const percentOff = spec.type === "PERCENTAGE" ? spec.value : null;
		const amountOff = spec.type === "FIXED_AMOUNT" ? spec.value : null;
		const currency =
			spec.type === "FIXED_AMOUNT" || spec.minimum > 0 ? "KES" : null;
		rows.push([
			mintId(DISCOUNT, i, createdAt),
			spec.code,
			spec.code.trim().toUpperCase(),
			spec.name,
			`${spec.name} for Acme merchants.`,
			spec.type,
			spec.value,
			percentOff,
			amountOff,
			currency,
			spec.minimum,
			0,
			spec.maxUses,
			spec.perCustomer,
			spec.duration,
			spec.months,
			spec.startsAt === null ? null : iso(spec.startsAt),
			spec.expiresAt === null ? null : iso(spec.expiresAt),
			spec.allProducts,
			spec.allPrices,
			spec.allCustomers,
			false,
			true,
			JSON.stringify({ campaign: spec.code.toLowerCase() }),
			spec.deleted,
			spec.deleted ? iso(createdAt + 20 * DAY_MS) : null,
			iso(createdAt),
			iso(createdAt + (spec.deleted ? 20 : 1) * DAY_MS),
		]);
	}
	await insertRows(
		"discounts",
		[
			"id",
			"code",
			"normalized_code",
			"name",
			"description",
			"type",
			"value",
			"percent_off",
			"amount_off",
			"currency",
			"minimum_amount",
			"maximum_discount_amount",
			"max_uses",
			"max_uses_per_customer",
			"duration",
			"duration_in_months",
			"starts_at",
			"expires_at",
			"applies_to_all_products",
			"applies_to_all_prices",
			"applies_to_all_customers",
			"first_time_customer_only",
			"active",
			"metadata",
			"deleted",
			"deleted_at",
			"created_at",
			"updated_at",
		],
		rows,
	);

	const scoped: unknown[][] = [];
	for (let i = 0; i < WORKSHOP_PRODUCTS.length; i += 1) {
		scoped.push([
			serialFor(DISCOUNT_PRODUCT, i),
			uuidFor(DISCOUNT, WORKSHOP_DISCOUNT),
			uuidFor(PRODUCT, WORKSHOP_PRODUCTS[i]),
			iso(discountCreatedAt(WORKSHOP_DISCOUNT)),
		]);
	}
	await insertRows(
		"discount_products",
		["id", "discount_id", "product_id", "created_at"],
		scoped,
	);
};

const STARTER_MONTHLY = 0;
const GROWTH_MONTHLY = 2;
const SCALE_MONTHLY = 4;
const READER_PRICE = 5;
const SUPPORT_MONTHLY = 6;
const USAGE_CREDITS = 7;
const WORKSHOP_PRICE = 9;
const ENTERPRISE_MONTHLY = 11;

type SubscriptionStatus =
	| "ACTIVE"
	| "TRIALING"
	| "PAST_DUE"
	| "CANCELED"
	| "PAUSED"
	| "INCOMPLETE"
	| "UNPAID";

const EARLY_SUBSCRIPTIONS: Array<{
	status: SubscriptionStatus;
	price: number;
}> = [
	{ status: "ACTIVE", price: STARTER_MONTHLY },
	{ status: "ACTIVE", price: GROWTH_MONTHLY },
	{ status: "TRIALING", price: SCALE_MONTHLY },
	{ status: "PAST_DUE", price: SUPPORT_MONTHLY },
	{ status: "ACTIVE", price: SUPPORT_MONTHLY },
	{ status: "CANCELED", price: GROWTH_MONTHLY },
	{ status: "ACTIVE", price: SCALE_MONTHLY },
	{ status: "PAUSED", price: ENTERPRISE_MONTHLY },
	{ status: "INCOMPLETE", price: STARTER_MONTHLY },
	{ status: "UNPAID", price: GROWTH_MONTHLY },
];

const LATER_STATUSES: SubscriptionStatus[] = [
	"ACTIVE",
	"ACTIVE",
	"TRIALING",
	"ACTIVE",
	"PAST_DUE",
	"ACTIVE",
	"ACTIVE",
	"CANCELED",
	"ACTIVE",
];

const LATER_PRICES = [
	STARTER_MONTHLY,
	GROWTH_MONTHLY,
	STARTER_MONTHLY,
	SCALE_MONTHLY,
	GROWTH_MONTHLY,
	ENTERPRISE_MONTHLY,
	STARTER_MONTHLY,
	SUPPORT_MONTHLY,
];

const SUBSCRIPTION_PERIOD_MS = 30 * DAY_MS;
const TRIAL_MS = 14 * DAY_MS;

const PARTNER_CUSTOMERS = [3, 7, 15, 22];

const CANCELING_SUBSCRIPTION = 20;

const SEATED_SUBSCRIPTIONS = 3;

type SubscriptionPlan = {
	customer: number;
	status: SubscriptionStatus;
	price: number;
	seats: number;
	sendInvoice: boolean;
	createdAt: number;
	period: number;
	periodStart: number;
	periodEnd: number;
	partner: boolean;
};

const SUBSCRIPTIONS: SubscriptionPlan[] = LIVE_CUSTOMERS.map((customer, s) => {
	const early = s < EARLY_SUBSCRIPTIONS.length ? EARLY_SUBSCRIPTIONS[s] : null;
	const status =
		early?.status ?? LATER_STATUSES[(s - 10) % LATER_STATUSES.length];
	let createdAt = customerCreatedAt(customer) + DAY_MS + (s % 5) * HOUR_MS;
	if (status === "TRIALING") {
		createdAt = EPOCH - (3 + (s % 8)) * DAY_MS - (s % 5) * HOUR_MS;
	} else if (status === "INCOMPLETE") {
		createdAt = EPOCH - 2 * DAY_MS;
	}
	const period =
		status === "TRIALING"
			? 0
			: Math.floor((EPOCH - createdAt) / SUBSCRIPTION_PERIOD_MS);
	const periodStart = createdAt + period * SUBSCRIPTION_PERIOD_MS;
	return {
		customer,
		status,
		price: early?.price ?? LATER_PRICES[(s - 10) % LATER_PRICES.length],
		seats: 1 + (s % 4),
		sendInvoice: s % 5 === 4,
		createdAt,
		period,
		periodStart,
		periodEnd:
			periodStart + (status === "TRIALING" ? TRIAL_MS : SUBSCRIPTION_PERIOD_MS),
		partner: PARTNER_CUSTOMERS.includes(customer),
	};
});

const subscriptionOf = new Map<number, number>();
for (let s = 0; s < SUBSCRIPTIONS.length; s += 1) {
	subscriptionOf.set(SUBSCRIPTIONS[s].customer, s);
}

const canceledAt = (sub: SubscriptionPlan) =>
	Math.min(sub.periodStart + 4 * DAY_MS, EPOCH - 6 * HOUR_MS);
const pausedAt = (sub: SubscriptionPlan) =>
	Math.min(sub.periodStart + 6 * DAY_MS, EPOCH - 12 * HOUR_MS);
const subscriptionUpdatedAt = (sub: SubscriptionPlan) => {
	if (sub.status === "CANCELED") return canceledAt(sub);
	if (sub.status === "PAUSED") return pausedAt(sub);
	return Math.min(sub.periodStart + 2 * DAY_MS, EPOCH - HOUR_MS);
};

type UsageSample = {
	day: number;
	slot: number;
	noise: number;
	pick: number;
};

type UsageSpec = {
	meter: number;
	subscriptions: number[];
	perDay: number | null;
	properties: (sample: UsageSample) => Record<string, number | string>;
};

const USAGE_ROUTES = ["/v1/payment_intents", "/v1/customers", "/v1/invoices"];
const REPORT_FORMATS = ["csv", "pdf", "xlsx"];
const BRANCHES = ["Westlands", "Mombasa Road", "Kisumu CBD"];
const SMS_TEMPLATES = ["otp", "receipt", "payment-reminder"];

const USAGE_SPECS: UsageSpec[] = [
	{
		meter: API_CALLS_METER,
		subscriptions: [0, 3, 6],
		perDay: 6,
		properties: ({ noise, pick }) => ({
			quantity: 20 + Math.floor(noise * 180),
			route: USAGE_ROUTES[Math.floor(pick * USAGE_ROUTES.length)],
		}),
	},
	{
		meter: AI_TOKENS_METER,
		subscriptions: [1, 10, 13, 18],
		perDay: 4,
		properties: ({ noise, pick }) => ({
			tokens: 400 + Math.floor(noise * 3_600),
			model: pick < 0.7 ? "senly-mini" : "senly-large",
		}),
	},
	{
		meter: STORAGE_METER,
		subscriptions: [4, 11, 15],
		perDay: null,
		properties: ({ day, slot, noise }) => ({
			gb: 40 + slot * 35 + Math.floor(day * 0.6 + noise * 2),
			region: "nairobi-1",
		}),
	},
	{
		meter: VOICE_METER,
		subscriptions: [16, 19, 22],
		perDay: 5,
		properties: ({ noise, pick }) => ({
			seconds: 30 + Math.floor(noise * 570),
			direction: pick < 0.6 ? "outbound" : "inbound",
		}),
	},
	{
		meter: REPORTS_METER,
		subscriptions: [0, 13, 20, 24],
		perDay: 2,
		properties: ({ pick }) => ({
			format: REPORT_FORMATS[Math.floor(pick * REPORT_FORMATS.length)],
		}),
	},
	{
		meter: TERMINALS_METER,
		subscriptions: [1, 4, 15],
		perDay: null,
		properties: ({ day, slot, noise }) => ({
			terminals: 3 + slot * 4 + Math.floor(day / 10) + (noise < 0.15 ? 1 : 0),
			branch: BRANCHES[slot],
		}),
	},
	{
		meter: SMS_METER,
		subscriptions: [0, 11, 18],
		perDay: 8,
		properties: ({ pick }) => ({
			template: SMS_TEMPLATES[Math.floor(pick * SMS_TEMPLATES.length)],
		}),
	},
	{
		meter: PAYOUTS_METER,
		subscriptions: [6, 13],
		perDay: 3,
		properties: ({ pick }) => ({
			channel: pick < 0.75 ? "mpesa" : "bank",
		}),
	},
];

const LICENSED_USAGE_ITEMS = [
	{ subscription: 4, price: GRADUATED_PRICE },
	{ subscription: 10, price: VOLUME_PRICE },
	{ subscription: 14, price: GRADUATED_PRICE },
	{ subscription: 16, price: VOLUME_PRICE },
];

const seedSubscriptions = async () => {
	const columns = [
		"id",
		"customer_id",
		"discount_id",
		"status",
		"current_period_start",
		"current_period_end",
		"trial_start",
		"trial_end",
		"cancel_at_period_end",
		"canceled_at",
		"cancel_at",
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
	const itemRows: unknown[][] = [];
	const seatRows: unknown[][] = [];
	for (let s = 0; s < SUBSCRIPTIONS.length; s += 1) {
		const sub = SUBSCRIPTIONS[s];
		const canceled = sub.status === "CANCELED";
		const paused = sub.status === "PAUSED";
		const trialing = sub.status === "TRIALING";
		const canceling = s === CANCELING_SUBSCRIPTION;
		const updatedAt = subscriptionUpdatedAt(sub);
		rows.push([
			mintId(SUBSCRIPTION, s, sub.createdAt),
			uuidFor(CUSTOMER, sub.customer),
			sub.partner ? uuidFor(DISCOUNT, PARTNER_DISCOUNT) : null,
			sub.status,
			iso(sub.periodStart),
			iso(sub.periodEnd),
			trialing ? iso(sub.periodStart) : null,
			trialing ? iso(sub.periodEnd) : null,
			canceling,
			canceled ? iso(canceledAt(sub)) : canceling ? iso(updatedAt) : null,
			canceling ? iso(sub.periodEnd) : null,
			sub.sendInvoice ? "SEND_INVOICE" : "CHARGE_AUTOMATICALLY",
			sub.sendInvoice ? 7 : null,
			canceled ? iso(canceledAt(sub)) : null,
			s === 3 ? 45_000 : 0,
			JSON.stringify({
				plan: PRODUCT_NAMES[PRICE_SPECS[sub.price].product],
				seats: sub.seats,
				dunning: {
					attempts: sub.status === "PAST_DUE" ? 2 : 0,
					nextStep: sub.status === "PAST_DUE" ? "retry" : null,
				},
			}),
			iso(sub.createdAt),
			iso(updatedAt),
			paused ? iso(pausedAt(sub)) : null,
			paused ? iso(sub.periodEnd + 10 * DAY_MS) : null,
		]);
		itemRows.push([
			mintId(SUBSCRIPTION_ITEM, s, sub.createdAt),
			uuidFor(SUBSCRIPTION, s),
			uuidFor(PRICE, sub.price),
			sub.seats,
			JSON.stringify({}),
			null,
			iso(sub.createdAt),
			iso(updatedAt),
		]);
		if (s < SEATED_SUBSCRIPTIONS) {
			for (let n = 0; n < sub.seats; n += 1) {
				const assignedMs = sub.createdAt + (n + 1) * HOUR_MS;
				const assignedAt = iso(assignedMs);
				seatRows.push([
					mintId(SUBSCRIPTION_SEAT, seatRows.length, assignedMs),
					uuidFor(SUBSCRIPTION_ITEM, s),
					`user_${s}_${n}`,
					"ASSIGNED",
					assignedAt,
					JSON.stringify({}),
					assignedAt,
					assignedAt,
				]);
			}
		}
	}
	await insertRows("subscriptions", columns, rows);

	let addOn = SUBSCRIPTIONS.length;
	for (const spec of USAGE_SPECS) {
		const price = PRICE_SPECS.findIndex(
			(candidate) => candidate.meter === spec.meter,
		);
		for (const s of spec.subscriptions) {
			const addedAt =
				Math.max(SUBSCRIPTIONS[s].createdAt, priceCreatedAt(price)) + DAY_MS;
			itemRows.push([
				mintId(SUBSCRIPTION_ITEM, addOn, addedAt),
				uuidFor(SUBSCRIPTION, s),
				uuidFor(PRICE, price),
				1,
				JSON.stringify({}),
				uuidFor(METER, spec.meter),
				iso(addedAt),
				iso(addedAt),
			]);
			addOn += 1;
		}
	}
	for (const usage of LICENSED_USAGE_ITEMS) {
		const addedAt =
			Math.max(
				SUBSCRIPTIONS[usage.subscription].createdAt,
				priceCreatedAt(usage.price),
			) + DAY_MS;
		itemRows.push([
			mintId(SUBSCRIPTION_ITEM, addOn, addedAt),
			uuidFor(SUBSCRIPTION, usage.subscription),
			uuidFor(PRICE, usage.price),
			1,
			JSON.stringify({}),
			null,
			iso(addedAt),
			iso(addedAt),
		]);
		addOn += 1;
	}
	await insertRows(
		"subscription_items",
		[
			"id",
			"subscription_id",
			"price_id",
			"quantity",
			"metadata",
			"meter_id",
			"created_at",
			"updated_at",
		],
		itemRows,
	);
	await insertRows(
		"subscription_seats",
		[
			"id",
			"subscription_item_id",
			"external_seat_id",
			"status",
			"assigned_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		seatRows,
	);
};

const unit = (key: number) => hash32(key) / 4_294_967_296;

const USAGE_DAYS = 30;
const USAGE_FROM = Date.UTC(2026, 0, 5) - USAGE_DAYS * DAY_MS;
const USAGE_BUSINESS_START_MS = 4 * HOUR_MS;
const USAGE_BUSINESS_SPAN_MS = 13 * HOUR_MS;

const seedUsageEvents = async () => {
	const events: Array<{
		customer: number;
		name: string;
		at: number;
		properties: Record<string, number | string>;
	}> = [];
	for (const spec of USAGE_SPECS) {
		const meter = METER_SPECS[spec.meter];
		for (let slot = 0; slot < spec.subscriptions.length; slot += 1) {
			const customer = SUBSCRIPTIONS[spec.subscriptions[slot]].customer;
			const offset = (spec.meter * 7 + slot) * 1_000;
			for (let day = 0; day < USAGE_DAYS; day += 1) {
				const dayStart = USAGE_FROM + day * DAY_MS;
				if (!meter.active && dayStart + DAY_MS > meter.updatedAt) break;
				const weekday = new Date(dayStart).getUTCDay();
				const weekend = weekday === 0 || weekday === 6;
				const key = spec.meter * 1_000_000 + slot * 10_000 + day * 100;
				const count =
					spec.perDay === null
						? 1
						: Math.round(
								spec.perDay *
									(weekend ? 0.35 : 1) *
									(0.85 + (0.3 * day) / (USAGE_DAYS - 1)) *
									(0.6 + 0.8 * unit(key)),
							);
				for (let k = 0; k < count; k += 1) {
					const at =
						spec.perDay === null
							? dayStart + 20 * HOUR_MS + offset
							: Math.round(
									(dayStart +
										USAGE_BUSINESS_START_MS +
										((k + 0.5) / count) * USAGE_BUSINESS_SPAN_MS +
										(unit(key + k + 50) - 0.5) * 40 * 60_000) /
										60_000,
								) *
									60_000 +
								offset;
					events.push({
						customer,
						name: meter.eventName,
						at,
						properties: spec.properties({
							day,
							slot,
							noise: unit(key + k * 3 + 1),
							pick: unit(key + k * 3 + 2),
						}),
					});
				}
			}
		}
	}
	const rows = events
		.toSorted((a, b) => a.at - b.at)
		.map((event, rank) => [
			mintId(USAGE_EVENT, rank, event.at + 2_000),
			customerExternalId(event.customer),
			uuidFor(CUSTOMER, event.customer),
			event.name,
			JSON.stringify(event.properties),
			`usage_${rank.toString().padStart(5, "0")}`,
			iso(event.at),
			iso(event.at + 2_000),
		]);
	await insertRows(
		"usage_events",
		[
			"id",
			"external_customer_id",
			"customer_id",
			"name",
			"properties",
			"idempotency_key",
			"timestamp",
			"created_at",
		],
		rows,
	);
};

type InvoiceLineSpec =
	| { price: number; quantity: number; discount?: number | null }
	| { description: string; quantity: number; unitAmount: number };

type SeededInvoiceLine = {
	price: number | null;
	description: string;
	quantity: number;
	unitAmount: number;
	amount: number;
	discountAmount: number;
	taxAmount: number;
	recurring: boolean;
	discount: number | null;
	item: number | null;
};

const invoiceLine = (spec: InvoiceLineSpec): SeededInvoiceLine => {
	if ("description" in spec) {
		return {
			price: null,
			description: spec.description,
			quantity: spec.quantity,
			unitAmount: spec.unitAmount,
			amount: spec.quantity * spec.unitAmount,
			discountAmount: 0,
			taxAmount: 0,
			recurring: false,
			discount: null,
			item: null,
		};
	}
	const price = PRICE_SPECS[spec.price];
	const name = PRODUCT_NAMES[price.product];
	const amount = spec.quantity * price.amount;
	const discount = spec.discount ?? null;
	const discountAmount =
		discount === null
			? 0
			: Math.floor((amount * DISCOUNT_SPECS[discount].value) / 100);
	return {
		price: spec.price,
		description:
			price.interval === null
				? name
				: `${name} (${price.interval.toLowerCase()}ly)`,
		quantity: spec.quantity,
		unitAmount: price.amount,
		amount,
		discountAmount,
		taxAmount: Math.floor(
			((amount - discountAmount) * productTax(price.product)) / 100,
		),
		recurring: price.type === "RECURRING",
		discount,
		item: null,
	};
};

type InvoiceStatus = "DRAFT" | "OPEN" | "PAID" | "VOID" | "UNCOLLECTIBLE";

type InvoicePlan = {
	customer: number;
	subscription: number | null;
	status: InvoiceStatus;
	createdAt: number;
	periodStart: number;
	periodEnd: number;
	sendInvoice: boolean;
	lines: SeededInvoiceLine[];
	total: number;
	failedAttempts: number[];
	awaitingAction: boolean;
	finalizedAt: number | null;
	paidAt: number | null;
	dueAt: number;
	voidedAt: number | null;
	uncollectibleAt: number | null;
};

const MANUAL_INVOICES: Array<{
	customer: number;
	status: InvoiceStatus;
	lines: InvoiceLineSpec[];
}> = [
	{
		customer: 30,
		status: "PAID",
		lines: [
			{ price: READER_PRICE, quantity: 2 },
			{
				description: "Courier delivery, Mombasa",
				quantity: 1,
				unitAmount: 60_000,
			},
		],
	},
	{
		customer: 33,
		status: "DRAFT",
		lines: [
			{ price: READER_PRICE, quantity: 1 },
			{ description: "On-site installation", quantity: 1, unitAmount: 75_000 },
		],
	},
	{
		customer: 36,
		status: "PAID",
		lines: [{ price: READER_PRICE, quantity: 1 }],
	},
	{
		customer: 39,
		status: "OPEN",
		lines: [
			{
				description: "Integration support (hours)",
				quantity: 6,
				unitAmount: 45_000,
			},
		],
	},
	{
		customer: 2,
		status: "VOID",
		lines: [{ price: READER_PRICE, quantity: 3 }],
	},
	{
		customer: 5,
		status: "PAID",
		lines: [{ price: WORKSHOP_PRICE, quantity: 1 }],
	},
	{
		customer: 8,
		status: "PAID",
		lines: [
			{ price: READER_PRICE, quantity: 1 },
			{
				description: "Courier delivery, Kisumu",
				quantity: 1,
				unitAmount: 45_000,
			},
		],
	},
	{
		customer: 11,
		status: "OPEN",
		lines: [
			{ price: USAGE_CREDITS, quantity: 2_500 },
			{ price: READER_PRICE, quantity: 1 },
		],
	},
	{
		customer: 14,
		status: "UNCOLLECTIBLE",
		lines: [{ price: READER_PRICE, quantity: 2 }],
	},
	{
		customer: 17,
		status: "PAID",
		lines: [
			{ description: "Card reader repair", quantity: 1, unitAmount: 120_000 },
		],
	},
];

const RETRY_OFFSETS_MS = [
	HOUR_MS,
	3 * DAY_MS + HOUR_MS,
	5 * DAY_MS + HOUR_MS,
	7 * DAY_MS + HOUR_MS,
];

const retriesBefore = (createdAt: number, count: number) => {
	const attempts: number[] = [];
	for (const offset of RETRY_OFFSETS_MS.slice(0, count)) {
		if (createdAt + offset <= EPOCH - 10 * 60_000) {
			attempts.push(createdAt + offset);
		}
	}
	return attempts;
};

const cycleStatus = (sub: SubscriptionPlan, period: number): InvoiceStatus => {
	const current = period === sub.period;
	if (sub.status === "INCOMPLETE") return "OPEN";
	if (sub.status === "UNPAID") {
		if (current) return "OPEN";
		return period === sub.period - 1 ? "UNCOLLECTIBLE" : "PAID";
	}
	if (!current) return "PAID";
	if (sub.status === "PAST_DUE") return "OPEN";
	if (sub.status === "ACTIVE" && sub.sendInvoice) return "OPEN";
	return "PAID";
};

const sumTotal = (lines: SeededInvoiceLine[]) => {
	let total = 0;
	for (const line of lines) {
		total += line.amount + line.taxAmount - line.discountAmount;
	}
	return total;
};

const INVOICES: InvoicePlan[] = (() => {
	const plans: InvoicePlan[] = [];
	for (let s = 0; s < SUBSCRIPTIONS.length; s += 1) {
		const sub = SUBSCRIPTIONS[s];
		const cycles: Array<{
			start: number;
			createdAt: number;
			status: InvoiceStatus;
		}> = [];
		if (sub.status === "TRIALING") {
			cycles.push({
				start: sub.periodEnd,
				createdAt: EPOCH - HOUR_MS - s * 60_000,
				status: "DRAFT",
			});
		} else {
			for (let p = Math.max(0, sub.period - 2); p <= sub.period; p += 1) {
				const start = sub.createdAt + p * SUBSCRIPTION_PERIOD_MS;
				cycles.push({ start, createdAt: start, status: cycleStatus(sub, p) });
			}
		}
		for (const [n, cycle] of cycles.entries()) {
			const { createdAt } = cycle;
			let discount: number | null = null;
			if (sub.partner && createdAt >= discountCreatedAt(PARTNER_DISCOUNT)) {
				discount = PARTNER_DISCOUNT;
			} else if (
				n === 0 &&
				s % 4 === 1 &&
				createdAt >= discountCreatedAt(WELCOME_DISCOUNT)
			) {
				discount = WELCOME_DISCOUNT;
			}
			const lines = [
				{
					...invoiceLine({ price: sub.price, quantity: sub.seats, discount }),
					item: s,
				},
			];
			let status = cycle.status;
			let paidAt: number | null = null;
			if (status === "PAID") {
				paidAt = sub.sendInvoice
					? createdAt + (1 + ((s + n) % 4)) * DAY_MS + 3 * HOUR_MS
					: createdAt + HOUR_MS + 150_000;
				if (paidAt > EPOCH - 5 * 60_000) {
					status = "OPEN";
					paidAt = null;
				}
			}
			const charged = !sub.sendInvoice && sub.status !== "INCOMPLETE";
			plans.push({
				customer: sub.customer,
				subscription: s,
				status,
				createdAt,
				periodStart: cycle.start,
				periodEnd: cycle.start + SUBSCRIPTION_PERIOD_MS,
				sendInvoice: sub.sendInvoice,
				lines,
				total: sumTotal(lines),
				failedAttempts:
					status === "UNCOLLECTIBLE"
						? retriesBefore(createdAt, 4)
						: status === "OPEN" && charged
							? retriesBefore(createdAt, 2)
							: [],
				awaitingAction: sub.status === "INCOMPLETE",
				finalizedAt: status === "DRAFT" ? null : createdAt + HOUR_MS,
				paidAt,
				dueAt: createdAt + (sub.sendInvoice ? 7 * DAY_MS : HOUR_MS),
				voidedAt: null,
				uncollectibleAt:
					status === "UNCOLLECTIBLE" ? createdAt + 8 * DAY_MS : null,
			});
		}
	}
	for (let j = 0; j < MANUAL_INVOICES.length; j += 1) {
		const spec = MANUAL_INVOICES[j];
		const createdAt = Math.max(
			EPOCH - (20 - j) * DAY_MS,
			customerCreatedAt(spec.customer) + 2 * DAY_MS,
		);
		const lines = spec.lines.map(invoiceLine);
		plans.push({
			customer: spec.customer,
			subscription: null,
			status: spec.status,
			createdAt,
			periodStart: createdAt,
			periodEnd: createdAt + SUBSCRIPTION_PERIOD_MS,
			sendInvoice: true,
			lines,
			total: sumTotal(lines),
			failedAttempts:
				spec.status === "UNCOLLECTIBLE" ? retriesBefore(createdAt, 4) : [],
			awaitingAction: false,
			finalizedAt: spec.status === "DRAFT" ? null : createdAt + 2 * HOUR_MS,
			paidAt:
				spec.status === "PAID"
					? createdAt + (2 + (j % 3)) * DAY_MS + 4 * HOUR_MS
					: null,
			dueAt: createdAt + 14 * DAY_MS,
			voidedAt: spec.status === "VOID" ? createdAt + 3 * DAY_MS : null,
			uncollectibleAt:
				spec.status === "UNCOLLECTIBLE" ? createdAt + 8 * DAY_MS : null,
		});
	}
	return plans.toSorted((a, b) => a.createdAt - b.createdAt);
})();

const invoiceNumber = (rank: number) => `INV-${1_001 + rank}`;

type IntentStatus =
	| "SUCCEEDED"
	| "PROCESSING"
	| "REQUIRES_CONFIRMATION"
	| "REQUIRES_ACTION"
	| "FAILED"
	| "CANCELED";

type CheckoutLine = { price: number; quantity: number };

type SessionPlan = {
	customer: number;
	status: "OPEN" | "EXPIRED" | "COMPLETE";
	mode: "PAYMENT" | "SUBSCRIPTION";
	createdAt: number;
	live: boolean;
	link: boolean;
	lines: CheckoutLine[];
	intent: IntentStatus;
	purchase: number | null;
};

const reader = (quantity: number) => ({ price: READER_PRICE, quantity });
const workshop = (quantity: number) => ({ price: WORKSHOP_PRICE, quantity });

const UNPAID_SESSIONS: Array<
	Omit<SessionPlan, "createdAt" | "purchase"> & { hoursAgo: number }
> = [
	{
		customer: 11,
		status: "OPEN",
		mode: "PAYMENT",
		hoursAgo: 2,
		live: true,
		link: true,
		lines: [reader(1)],
		intent: "PROCESSING",
	},
	{
		customer: 14,
		status: "OPEN",
		mode: "PAYMENT",
		hoursAgo: 5,
		live: true,
		link: true,
		lines: [reader(2)],
		intent: "FAILED",
	},
	{
		customer: 20,
		status: "OPEN",
		mode: "PAYMENT",
		hoursAgo: 9,
		live: true,
		link: true,
		lines: [reader(4)],
		intent: "CANCELED",
	},
	{
		customer: 21,
		status: "OPEN",
		mode: "PAYMENT",
		hoursAgo: 20,
		live: true,
		link: false,
		lines: [reader(2)],
		intent: "REQUIRES_CONFIRMATION",
	},
	{
		customer: 27,
		status: "OPEN",
		mode: "PAYMENT",
		hoursAgo: 30,
		live: true,
		link: false,
		lines: [reader(3)],
		intent: "FAILED",
	},
	{
		customer: 29,
		status: "OPEN",
		mode: "PAYMENT",
		hoursAgo: 300,
		live: false,
		link: true,
		lines: [reader(1), workshop(1)],
		intent: "FAILED",
	},
	{
		customer: 30,
		status: "OPEN",
		mode: "PAYMENT",
		hoursAgo: 360,
		live: false,
		link: false,
		lines: [workshop(1)],
		intent: "CANCELED",
	},
	{
		customer: 33,
		status: "EXPIRED",
		mode: "PAYMENT",
		hoursAgo: 420,
		live: false,
		link: true,
		lines: [reader(1)],
		intent: "CANCELED",
	},
	{
		customer: 35,
		status: "EXPIRED",
		mode: "PAYMENT",
		hoursAgo: 480,
		live: false,
		link: false,
		lines: [reader(1), workshop(2)],
		intent: "FAILED",
	},
	{
		customer: 36,
		status: "OPEN",
		mode: "SUBSCRIPTION",
		hoursAgo: 3,
		live: true,
		link: true,
		lines: [{ price: GROWTH_MONTHLY, quantity: 1 }],
		intent: "REQUIRES_ACTION",
	},
];

const PURCHASE_LINES: CheckoutLine[][] = [
	[reader(1)],
	[reader(2)],
	[reader(1), workshop(1)],
	[workshop(1)],
	[reader(3)],
];

const SESSIONS: SessionPlan[] = (() => {
	const paid = new Set<number>();
	for (const invoice of INVOICES) {
		if (invoice.status === "PAID") {
			paid.add(invoice.customer);
		}
	}
	const buyers = LIVE_CUSTOMERS.filter(
		(customer, s) => !paid.has(customer) || s % 3 === 2,
	);
	const plans: SessionPlan[] = UNPAID_SESSIONS.map(({ hoursAgo, ...spec }) => ({
		...spec,
		createdAt: EPOCH - hoursAgo * HOUR_MS,
		purchase: null,
	}));
	for (let k = 0; k < buyers.length; k += 1) {
		const customer = buyers[k];
		plans.push({
			customer,
			status: "COMPLETE",
			mode: "PAYMENT",
			createdAt: Math.max(
				customerCreatedAt(customer) + 2 * DAY_MS,
				EPOCH -
					(1 + ((k * 5) % 12)) * DAY_MS -
					(customer % 7) * HOUR_MS -
					customer * 60_000,
			),
			live: false,
			link: k % 2 === 0,
			lines: PURCHASE_LINES[k % PURCHASE_LINES.length],
			intent: "SUCCEEDED",
			purchase: k,
		});
	}
	return plans.toSorted((a, b) => a.createdAt - b.createdAt);
})();

const sessionAmount = (session: SessionPlan) => {
	let total = 0;
	for (const line of session.lines) {
		total += PRICE_SPECS[line.price].amount * line.quantity;
	}
	return total;
};

const orderRef = (rank: number) => `CO-${2_001 + rank}`;

const SESSION_PAYMENT_DELAY_MS = 4 * 60_000;
const INTENT_COMPLETION_MS = 90_000;
const INTENT_CANCEL_MS = 600_000;

type IntentPlan = {
	customer: number;
	amount: number;
	status: IntentStatus;
	createdAt: number;
	subscription: number | null;
	invoice: number | null;
	session: number | null;
};

const INTENTS: IntentPlan[] = (() => {
	const plans: IntentPlan[] = [];
	for (let rank = 0; rank < INVOICES.length; rank += 1) {
		const invoice = INVOICES[rank];
		const base = {
			customer: invoice.customer,
			amount: invoice.total,
			subscription: invoice.subscription,
			invoice: rank,
			session: null,
		};
		for (const at of invoice.failedAttempts) {
			plans.push({ ...base, status: "FAILED", createdAt: at });
		}
		if (invoice.awaitingAction) {
			plans.push({
				...base,
				status: "REQUIRES_ACTION",
				createdAt: invoice.createdAt + 2 * 60_000,
			});
		}
		if (invoice.paidAt !== null) {
			plans.push({
				...base,
				status: "SUCCEEDED",
				createdAt: invoice.paidAt - INTENT_COMPLETION_MS,
			});
		}
	}
	for (let rank = 0; rank < SESSIONS.length; rank += 1) {
		const session = SESSIONS[rank];
		plans.push({
			customer: session.customer,
			amount: sessionAmount(session),
			status: session.intent,
			createdAt: session.createdAt + SESSION_PAYMENT_DELAY_MS,
			subscription: null,
			invoice: null,
			session: rank,
		});
	}
	return plans.toSorted((a, b) => a.createdAt - b.createdAt);
})();

const invoicePayment = new Map<number, number>();
const sessionPayment = new Map<number, number>();
for (let i = 0; i < INTENTS.length; i += 1) {
	const intent = INTENTS[i];
	if (intent.invoice !== null && intent.status === "SUCCEEDED") {
		invoicePayment.set(intent.invoice, i);
	}
	if (intent.session !== null) {
		sessionPayment.set(intent.session, i);
	}
}

const receiptFor = (i: number) =>
	`Q${(5_000_000 + i * 37).toString(36).toUpperCase()}`;

const checkoutRequestFor = (i: number) =>
	`ws_CO_${(2_600_000 + i * 811).toString()}`;

type CallbackFacts = { amount: number; phone: string; completedAt: number };

const intentProviderMetadata = (
	i: number,
	status: IntentStatus,
	facts: CallbackFacts,
) => {
	if (status === "REQUIRES_CONFIRMATION") return null;
	const ids = {
		merchant_request_id: `29115-34620561-${i}`,
		checkout_request_id: checkoutRequestFor(i),
	};
	const header = {
		MerchantRequestID: ids.merchant_request_id,
		CheckoutRequestID: ids.checkout_request_id,
	};
	if (status === "FAILED" || status === "CANCELED") {
		const [result_code, result_desc] =
			status === "FAILED"
				? [1, "The balance is insufficient for the transaction."]
				: [1032, "Request cancelled by user."];
		return {
			...ids,
			result_code,
			result_desc,
			success: false,
			callback: {
				Body: {
					stkCallback: {
						...header,
						ResultCode: result_code,
						ResultDesc: result_desc,
					},
				},
			},
		};
	}
	if (status !== "SUCCEEDED") return ids;

	const result_desc = "The service request is processed successfully.";
	const receipt = receiptFor(i);
	const transactionDate = iso(facts.completedAt)
		.slice(0, 19)
		.replace(/[-:T]/g, "");
	const msisdn = facts.phone.slice(1);
	return {
		...ids,
		result_code: 0,
		result_desc,
		success: true,
		amount: facts.amount,
		provider_receipt_number: receipt,
		transaction_date: transactionDate,
		phone_number: msisdn,
		callback: {
			Body: {
				stkCallback: {
					...header,
					ResultCode: 0,
					ResultDesc: result_desc,
					CallbackMetadata: {
						Item: [
							{ Name: "Amount", Value: facts.amount / 100 },
							{ Name: "MpesaReceiptNumber", Value: receipt },
							{ Name: "TransactionDate", Value: Number(transactionDate) },
							{ Name: "PhoneNumber", Value: Number(msisdn) },
						],
					},
				},
			},
		},
	};
};

const intentDescription = (intent: IntentPlan) =>
	intent.invoice !== null
		? `Payment for invoice ${invoiceNumber(intent.invoice)}`
		: `Checkout order ${orderRef(intent.session ?? 0)}`;

const seedPaymentIntents = async () => {
	const columns = [
		"id",
		"customer_id",
		"amount",
		"currency",
		"status",
		"subscription_id",
		"idempotency_key",
		"description",
		"metadata",
		"completed_at",
		"canceled_at",
		"created_at",
		"updated_at",
	];
	const attemptColumns = [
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
		"payer_hash",
		"amount",
		"currency",
		"asset_id",
		"asset_symbol",
		"asset_decimals",
		"asset_unit",
		"asset_amount",
		"asset_offset",
		"asset_amount_received",
		"last_error",
		"raw",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	const attemptRows: unknown[][] = [];
	const signingSecret = resolveSigningSecret();
	for (let i = 0; i < INTENTS.length; i += 1) {
		const intent = INTENTS[i];
		const { status, createdAt } = intent;
		const phone = customerPhone(intent.customer);
		const intentId = mintId(PAYMENT_INTENT, i, createdAt);
		const providerMetadata = intentProviderMetadata(i, status, {
			amount: intent.amount,
			phone,
			completedAt: createdAt + INTENT_COMPLETION_MS,
		});
		const baseMetadata = {
			channel: intent.session === null ? "billing" : "checkout",
			retryOf: null,
		};
		const metadata =
			status === "REQUIRES_CONFIRMATION"
				? {
						...baseMetadata,
						_senly_phone_number: phone,
						_senly_provider: "DARAJA",
					}
				: baseMetadata;
		if (status !== "REQUIRES_CONFIRMATION") {
			attemptRows.push([
				mintId(PAYMENT_ATTEMPT, i, createdAt),
				intentId,
				"DARAJA",
				"mpesa",
				"600984",
				"PUSH_PROMPT",
				status === "SUCCEEDED"
					? "SUCCEEDED"
					: status === "PROCESSING"
						? "PENDING"
						: "FAILED",
				checkoutRequestFor(i),
				"phone",
				phone,
				payerHashWithInstanceSecret(
					{ type: "phone", value: phone },
					signingSecret,
				),
				intent.amount,
				"KES",
				"KES",
				"KES",
				2,
				"KES",
				String(intent.amount),
				"0",
				status === "SUCCEEDED" ? String(intent.amount) : "0",
				status === "FAILED"
					? JSON.stringify({
							code: "provider_declined",
							message: "The subscriber has insufficient funds.",
							provider: { resultCode: 1, resultDesc: "Insufficient balance" },
						})
					: null,
				providerMetadata === null ? null : JSON.stringify(providerMetadata),
				iso(createdAt),
				iso(createdAt + 120_000),
			]);
		}
		rows.push([
			intentId,
			uuidFor(CUSTOMER, intent.customer),
			intent.amount,
			"KES",
			status,
			intent.subscription === null
				? null
				: uuidFor(SUBSCRIPTION, intent.subscription),
			`pi_idem_${i.toString().padStart(4, "0")}`,
			intentDescription(intent),
			JSON.stringify(metadata),
			status === "SUCCEEDED" ? iso(createdAt + INTENT_COMPLETION_MS) : null,
			status === "CANCELED" ? iso(createdAt + INTENT_CANCEL_MS) : null,
			iso(createdAt),
			iso(createdAt + 120_000),
		]);
	}
	await insertRows("payment_intents", columns, rows);
	await insertRows("payment_attempts", attemptColumns, attemptRows);
	await pool.query(
		`update payment_intents pi
		set latest_attempt_id = a.id
		from payment_attempts a
		where a.payment_intent_id = pi.id`,
	);
};

const SECOND_LINE_COUNT = 6;
const DETACHED_METHOD_COUNT = 3;
const DELETED_METHOD_COUNT = 2;
const SECOND_LINE_INDEX = 100;
const DETACHED_METHOD_INDEX = 200;
const DELETED_METHOD_INDEX = 300;

const secondLinePhone = (customer: number) =>
	`+2547${(20_000_000 + customer * 91_009).toString()}`;

const phonePayerColumns = (phone: string): [string, string, string] => [
	"phone",
	phone,
	payerHashWithInstanceSecret(
		{ type: "phone", value: phone },
		resolveSigningSecret(),
	),
];

const looseMethodPhone = (index: number) =>
	`+2547${(30_000_000 + index * 73_331).toString()}`;

const seedPaymentMethods = async () => {
	const lastPaid = new Map<number, number>();
	for (const intent of INTENTS) {
		if (intent.status === "SUCCEEDED") {
			lastPaid.set(intent.customer, intent.createdAt + INTENT_COMPLETION_MS);
		}
	}
	const metadata = JSON.stringify({ carrier: "Safaricom", label: "M-Pesa" });
	const rows: unknown[][] = [];
	for (const customer of LIVE_CUSTOMERS) {
		const createdAt = customerCreatedAt(customer) + 2 * HOUR_MS;
		const lastUsedAt = lastPaid.get(customer) ?? createdAt;
		rows.push([
			mintId(PAYMENT_METHOD, customer, createdAt),
			uuidFor(CUSTOMER, customer),
			"DARAJA",
			...phonePayerColumns(customerPhone(customer)),
			true,
			iso(lastUsedAt),
			metadata,
			false,
			null,
			iso(createdAt),
			iso(lastUsedAt),
		]);
	}

	const payers = LIVE_CUSTOMERS.filter((customer) => lastPaid.has(customer));
	const stride = Math.floor(payers.length / SECOND_LINE_COUNT);
	for (let k = 0; k < SECOND_LINE_COUNT; k += 1) {
		const customer = payers[k * stride + 1]!;
		const createdAt = customerCreatedAt(customer) + 2 * HOUR_MS + 60_000;
		const lastUsedAt = k % 2 === 0 ? createdAt : null;
		rows.push([
			mintId(PAYMENT_METHOD, SECOND_LINE_INDEX + k, createdAt),
			uuidFor(CUSTOMER, customer),
			"DARAJA",
			...phonePayerColumns(secondLinePhone(customer)),
			false,
			lastUsedAt === null ? null : iso(lastUsedAt),
			JSON.stringify({ carrier: "Safaricom", label: "Work line" }),
			false,
			null,
			iso(createdAt),
			iso(createdAt),
		]);
	}

	for (let k = 0; k < DETACHED_METHOD_COUNT; k += 1) {
		const createdAt = EPOCH - (40 - k * 9) * DAY_MS;
		const detachedAt = createdAt + (5 + k) * DAY_MS;
		rows.push([
			mintId(PAYMENT_METHOD, DETACHED_METHOD_INDEX + k, createdAt),
			null,
			"DARAJA",
			...phonePayerColumns(looseMethodPhone(k)),
			false,
			k === 2 ? null : iso(createdAt + DAY_MS),
			metadata,
			false,
			null,
			iso(createdAt),
			iso(detachedAt),
		]);
	}

	for (let k = 0; k < DELETED_METHOD_COUNT; k += 1) {
		const createdAt = EPOCH - (60 - k * 11) * DAY_MS;
		const deletedAt = createdAt + (12 + k) * DAY_MS;
		rows.push([
			mintId(PAYMENT_METHOD, DELETED_METHOD_INDEX + k, createdAt),
			null,
			"DARAJA",
			...phonePayerColumns(looseMethodPhone(DETACHED_METHOD_COUNT + k)),
			false,
			iso(createdAt + 2 * DAY_MS),
			metadata,
			true,
			iso(deletedAt),
			iso(createdAt),
			iso(deletedAt),
		]);
	}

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
			"deleted_at",
			"created_at",
			"updated_at",
		],
		rows,
	);
	await pool.query(
		`update "customers" set "payment_method_id" = "payment_methods"."id"::text
		from "payment_methods"
		where "payment_methods"."customer_id" = "customers"."id" and "payment_methods"."is_default"`,
	);
};

const CHECKOUT_BASE_URL = "https://pay.acme.test";
/** A fixed date would put these OPEN sessions past expiry once the calendar reached it, so they expire a month after the seed runs. */
const LIVE_EXPIRES_AT = Date.now() + 30 * DAY_MS;

const seedCheckoutSessions = async () => {
	const rows: unknown[][] = [];
	const lineRows: unknown[][] = [];
	for (let rank = 0; rank < SESSIONS.length; rank += 1) {
		const session = SESSIONS[rank];
		const { createdAt, customer } = session;
		const id = mintId(CHECKOUT_SESSION, rank, createdAt);
		const intent = sessionPayment.get(rank) ?? null;
		const completedAt =
			session.status === "COMPLETE" && intent !== null
				? INTENTS[intent].createdAt + INTENT_COMPLETION_MS
				: null;
		const expiresAt = session.live
			? LIVE_EXPIRES_AT - (EPOCH - createdAt)
			: createdAt + DAY_MS;
		const token = session.link ? `cs_pub_${id.replaceAll("-", "")}` : null;
		const path = token === null ? null : `/checkout/${token}`;
		rows.push([
			id,
			uuidFor(CUSTOMER, customer),
			customerEmail(customer),
			session.mode,
			session.status,
			"/checkout/success",
			"/checkout/cancel",
			token,
			path,
			path === null ? null : `${CHECKOUT_BASE_URL}${path}`,
			intent === null ? null : uuidFor(PAYMENT_INTENT, intent),
			iso(expiresAt),
			completedAt === null ? null : iso(completedAt),
			JSON.stringify({ orderRef: orderRef(rank) }),
			iso(createdAt),
			iso(
				completedAt ??
					(session.status === "EXPIRED"
						? expiresAt
						: createdAt + SESSION_PAYMENT_DELAY_MS),
			),
		]);
		for (const line of session.lines) {
			lineRows.push([
				serialFor(CHECKOUT_LINE, lineRows.length),
				id,
				uuidFor(PRICE, line.price),
				line.quantity,
				iso(createdAt),
			]);
		}
	}
	await insertRows(
		"checkout_sessions",
		[
			"id",
			"customer_id",
			"customer_email",
			"mode",
			"status",
			"success_url",
			"cancel_url",
			"public_token",
			"checkout_path",
			"checkout_url",
			"payment_intent_id",
			"expires_at",
			"completed_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		rows,
	);
	await insertRows(
		"checkout_session_line_items",
		["id", "session_id", "price_id", "quantity", "created_at"],
		lineRows,
	);
};

const seedInvoices = async () => {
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
	const lineRows: unknown[][] = [];
	for (let rank = 0; rank < INVOICES.length; rank += 1) {
		const invoice = INVOICES[rank];
		const { status, customer, createdAt, total } = invoice;
		const id = mintId(INVOICE, rank, createdAt);
		let subtotal = 0;
		let tax = 0;
		let discount = 0;
		for (const line of invoice.lines) {
			subtotal += line.amount;
			tax += line.taxAmount;
			discount += line.discountAmount;
			lineRows.push([
				serialFor(INVOICE_LINE, lineRows.length),
				id,
				line.item === null ? null : uuidFor(SUBSCRIPTION_ITEM, line.item),
				line.price === null ? null : uuidFor(PRICE, line.price),
				line.discount === null ? null : uuidFor(DISCOUNT, line.discount),
				line.description,
				line.quantity,
				line.unitAmount,
				line.amount,
				line.discountAmount,
				line.taxAmount,
				"KES",
				line.recurring ? iso(invoice.periodStart) : null,
				line.recurring ? iso(invoice.periodEnd) : null,
				JSON.stringify({}),
				iso(createdAt),
			]);
		}
		const paid = status === "PAID";
		const amountPaid = paid ? total : 0;
		const intent = invoicePayment.get(rank) ?? null;
		const lastAttempt = invoice.failedAttempts.at(-1) ?? null;
		const retrying =
			status === "OPEN" && !invoice.sendInvoice && !invoice.awaitingAction;
		const closedAt =
			invoice.paidAt ?? invoice.voidedAt ?? invoice.uncollectibleAt;
		rows.push([
			id,
			invoiceNumber(rank),
			intent === null ? null : uuidFor(PAYMENT_INTENT, intent),
			uuidFor(CUSTOMER, customer),
			invoice.subscription === null
				? null
				: uuidFor(SUBSCRIPTION, invoice.subscription),
			status,
			subtotal,
			tax,
			discount,
			total,
			amountPaid,
			total - amountPaid,
			"KES",
			iso(invoice.periodStart),
			iso(invoice.periodEnd),
			iso(invoice.dueAt),
			invoice.sendInvoice ? "SEND_INVOICE" : "CHARGE_AUTOMATICALLY",
			status !== "DRAFT",
			invoice.failedAttempts.length + (paid ? 1 : 0),
			retrying ? iso((lastAttempt ?? createdAt + HOUR_MS) + 2 * DAY_MS) : null,
			customerName(customer),
			customerEmail(customer),
			customerPhone(customer),
			status === "OPEN" ? `tok_${(500_000 + rank * 97).toString(36)}` : null,
			invoice.subscription === null
				? invoice.lines[0].description
				: `Invoice for billing period starting ${iso(invoice.periodStart).slice(0, 10)}`,
			JSON.stringify({
				billingReason:
					invoice.subscription === null ? "manual" : "subscription_cycle",
				ledger: { code: `AR-${300 + rank}`, currency: "KES" },
			}),
			invoice.finalizedAt === null ? null : iso(invoice.finalizedAt),
			invoice.paidAt === null ? null : iso(invoice.paidAt),
			invoice.voidedAt === null ? null : iso(invoice.voidedAt),
			invoice.uncollectibleAt === null ? null : iso(invoice.uncollectibleAt),
			iso(createdAt),
			iso(closedAt ?? lastAttempt ?? invoice.finalizedAt ?? createdAt),
		]);
	}
	await insertRows("invoices", columns, rows);
	await insertRows(
		"invoice_line_items",
		[
			"id",
			"invoice_id",
			"subscription_item_id",
			"price_id",
			"discount_id",
			"description",
			"quantity",
			"unit_amount",
			"amount",
			"discount_amount",
			"tax_amount",
			"currency",
			"period_start",
			"period_end",
			"metadata",
			"created_at",
		],
		lineRows,
	);

	const links: string[] = [];
	const params: string[] = [];
	for (let i = 0; i < INTENTS.length; i += 1) {
		const invoice = INTENTS[i].invoice;
		if (invoice !== null) {
			links.push(`($${params.length + 1}::uuid, $${params.length + 2}::uuid)`);
			params.push(uuidFor(PAYMENT_INTENT, i), uuidFor(INVOICE, invoice));
		}
	}
	await pool.query(
		`update "payment_intents" set "invoice_id" = "links"."invoice_id"
		from (values ${links.join(", ")}) as "links"("id", "invoice_id")
		where "payment_intents"."id" = "links"."id"`,
		params,
	);
};

const CHECKOUT_REDEMPTIONS = [
	{ discount: KES500_DISCOUNT, count: 6, base: 0 },
	{
		discount: WORKSHOP_DISCOUNT,
		count: 4,
		base: PRICE_SPECS[WORKSHOP_PRICE].amount,
	},
	{
		discount: SUMMER_DISCOUNT,
		count: 9,
		base: PRICE_SPECS[GROWTH_MONTHLY].amount,
	},
	{ discount: LAUNCH_DISCOUNT, count: 100, base: 0 },
];

const seedDiscountRedemptions = async () => {
	const redemptions: Array<{
		discount: number;
		customer: number;
		amount: number;
		at: number;
		invoice: number | null;
	}> = [];
	const partnersSeen = new Set<number>();
	for (let rank = 0; rank < INVOICES.length; rank += 1) {
		const invoice = INVOICES[rank];
		for (const line of invoice.lines) {
			if (line.discount === null) continue;
			if (line.discount === PARTNER_DISCOUNT) {
				if (partnersSeen.has(invoice.customer)) continue;
				partnersSeen.add(invoice.customer);
			}
			redemptions.push({
				discount: line.discount,
				customer: invoice.customer,
				amount: line.discountAmount,
				at: invoice.createdAt,
				invoice: rank,
			});
		}
	}
	for (const { discount, count, base } of CHECKOUT_REDEMPTIONS) {
		const spec = DISCOUNT_SPECS[discount];
		const windowEnd = (spec.expiresAt ?? EPOCH) - HOUR_MS;
		const opensAt = Math.max(discountCreatedAt(discount), spec.startsAt ?? 0);
		const eligible = LIVE_CUSTOMERS.filter(
			(customer) => customerCreatedAt(customer) + 2 * DAY_MS < windowEnd,
		);
		for (let n = 0; n < count; n += 1) {
			const customer = eligible[(discount * 5 + n) % eligible.length];
			const from = Math.max(opensAt, customerCreatedAt(customer) + DAY_MS);
			redemptions.push({
				discount,
				customer,
				amount:
					spec.type === "FIXED_AMOUNT"
						? spec.value
						: Math.floor((base * spec.value) / 100),
				at: Math.round(from + ((n + 1) / (count + 1)) * (windowEnd - from)),
				invoice: null,
			});
		}
	}

	const rows = redemptions.map((redemption, n) => {
		const subscription = subscriptionOf.get(redemption.customer);
		return [
			mintId(DISCOUNT_REDEMPTION, n, redemption.at),
			uuidFor(DISCOUNT, redemption.discount),
			uuidFor(CUSTOMER, redemption.customer),
			redemption.invoice === null ? null : uuidFor(INVOICE, redemption.invoice),
			subscription === undefined ? null : uuidFor(SUBSCRIPTION, subscription),
			redemption.amount,
			"KES",
			iso(redemption.at),
		];
	});
	await insertRows(
		"discount_redemptions",
		[
			"id",
			"discount_id",
			"customer_id",
			"invoice_id",
			"subscription_id",
			"discount_amount",
			"currency",
			"created_at",
		],
		rows,
	);
};

const TRANSACTION_STATUS_BY_INTENT = {
	SUCCEEDED: "COMPLETED",
	PROCESSING: "PENDING",
	REQUIRES_CONFIRMATION: "PENDING",
	REQUIRES_ACTION: "PENDING",
	FAILED: "FAILED",
	CANCELED: "REVERSED",
} satisfies Record<IntentStatus, string>;

const TRANSACTION_DELAY_MS = 150_000;

const REFUND_TRANSACTION_BASE = 3_000;

const REFUND_REASONS = ["REQUESTED_BY_CUSTOMER", "DUPLICATE", "OTHER"];

type RefundPlan = {
	intent: number;
	amount: number;
	reason: string;
	createdAt: number;
};

const REFUNDS: RefundPlan[] = (() => {
	const plans: RefundPlan[] = [];
	for (let rank = 0; rank < SESSIONS.length; rank += 1) {
		const { purchase } = SESSIONS[rank];
		const intent = sessionPayment.get(rank);
		if (purchase === null || purchase % 3 !== 1 || intent === undefined) {
			continue;
		}
		const createdAt =
			INTENTS[intent].createdAt + INTENT_COMPLETION_MS + 2 * DAY_MS;
		if (createdAt > EPOCH - HOUR_MS) continue;
		const amount = INTENTS[intent].amount;
		plans.push({
			intent,
			amount: plans.length % 2 === 0 ? amount : Math.floor(amount / 2),
			reason: REFUND_REASONS[plans.length % REFUND_REASONS.length],
			createdAt,
		});
	}
	return plans;
})();

const seedTransactions = async () => {
	const columns = [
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
	];
	const rows: unknown[][] = [];
	for (let i = 0; i < INTENTS.length; i += 1) {
		const intent = INTENTS[i];
		if (intent.status === "REQUIRES_CONFIRMATION") continue;
		const succeeded = intent.status === "SUCCEEDED";
		const createdAt = intent.createdAt + TRANSACTION_DELAY_MS;
		rows.push([
			mintId(TRANSACTION, i, createdAt),
			uuidFor(CUSTOMER, intent.customer),
			uuidFor(PAYMENT_INTENT, i),
			intent.amount,
			"KES",
			"PAYMENT",
			TRANSACTION_STATUS_BY_INTENT[intent.status],
			"DARAJA",
			succeeded ? receiptFor(i) : checkoutRequestFor(i),
			JSON.stringify({
				receiptNumber: succeeded ? receiptFor(i) : null,
				transactionDate: iso(createdAt).slice(0, 19).replace(/[-:T]/g, ""),
				balance: { available: 0, reserved: 0 },
			}),
			intentDescription(intent),
			JSON.stringify({ settlementBatch: `BATCH-${Math.floor(i / 12) + 1}` }),
			iso(createdAt),
			iso(createdAt + 60_000),
		]);
	}
	for (let r = 0; r < REFUNDS.length; r += 1) {
		const refund = REFUNDS[r];
		const intent = INTENTS[refund.intent];
		const reference = receiptFor(REFUND_TRANSACTION_BASE + r);
		rows.push([
			mintId(TRANSACTION, REFUND_TRANSACTION_BASE + r, refund.createdAt),
			uuidFor(CUSTOMER, intent.customer),
			uuidFor(PAYMENT_INTENT, refund.intent),
			refund.amount,
			"KES",
			"REFUND",
			"COMPLETED",
			"DARAJA",
			reference,
			JSON.stringify({
				receiptNumber: reference,
				originalReceipt: receiptFor(refund.intent),
				transactionDate: iso(refund.createdAt)
					.slice(0, 19)
					.replace(/[-:T]/g, ""),
			}),
			`Refund for checkout order ${orderRef(intent.session ?? 0)}`,
			JSON.stringify({ reason: refund.reason }),
			iso(refund.createdAt),
			iso(refund.createdAt + 60_000),
		]);
	}
	await insertRows("transactions", columns, rows);
};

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
		"provider",
		"provider_reference",
		"provider_metadata",
		"idempotency_key",
		"description",
		"metadata",
		"succeeded_at",
		"created_at",
		"updated_at",
	];
	const rows: unknown[][] = [];
	for (let r = 0; r < REFUNDS.length; r += 1) {
		const refund = REFUNDS[r];
		const intent = INTENTS[refund.intent];
		const reference = receiptFor(REFUND_TRANSACTION_BASE + r);
		rows.push([
			mintId(REFUND, r, refund.createdAt),
			uuidFor(PAYMENT_INTENT, refund.intent),
			uuidFor(TRANSACTION, REFUND_TRANSACTION_BASE + r),
			uuidFor(CUSTOMER, intent.customer),
			refund.amount,
			"KES",
			refund.reason,
			"SUCCEEDED",
			"DARAJA",
			reference,
			JSON.stringify({
				reversal_receipt: reference,
				original_receipt: receiptFor(refund.intent),
			}),
			`re_idem_${r.toString().padStart(4, "0")}`,
			refund.amount === intent.amount
				? "Full refund: order returned"
				: "Partial refund: half the order returned",
			JSON.stringify({ requestedBy: "support" }),
			iso(refund.createdAt + 60_000),
			iso(refund.createdAt),
			iso(refund.createdAt + 60_000),
		]);
	}
	await insertRows("refunds", columns, rows);
};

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
		"provider",
	];
	const groups: Array<{
		transaction: number;
		amount: number;
		sourceType: string;
		sourceId: string;
		legs: Array<[string, string]>;
		createdAt: number;
	}> = [];
	for (let i = 0; i < INTENTS.length; i += 1) {
		if (INTENTS[i].status !== "SUCCEEDED") continue;
		groups.push({
			transaction: i,
			amount: INTENTS[i].amount,
			sourceType: "payment_intent",
			sourceId: uuidFor(PAYMENT_INTENT, i),
			legs: [
				["PROVIDER_CLEARING", "DEBIT"],
				["REVENUE", "CREDIT"],
			],
			createdAt: INTENTS[i].createdAt + 200_000,
		});
	}
	for (let r = 0; r < REFUNDS.length; r += 1) {
		groups.push({
			transaction: REFUND_TRANSACTION_BASE + r,
			amount: REFUNDS[r].amount,
			sourceType: "refund",
			sourceId: uuidFor(REFUND, r),
			legs: [
				["REFUNDS_PAYABLE", "DEBIT"],
				["PROVIDER_CLEARING", "CREDIT"],
			],
			createdAt: REFUNDS[r].createdAt + 50_000,
		});
	}
	const rows: unknown[][] = [];
	for (let g = 0; g < groups.length; g += 1) {
		const group = groups[g];
		const groupId = mintId(LEDGER_GROUP, g, group.createdAt);
		for (const [account, direction] of group.legs) {
			rows.push([
				mintId(LEDGER, rows.length, group.createdAt),
				groupId,
				account,
				direction,
				group.amount,
				"KES",
				group.sourceType,
				group.sourceId,
				uuidFor(TRANSACTION, group.transaction),
				iso(group.createdAt),
				account.startsWith("PROVIDER_") ? "DARAJA" : null,
			]);
		}
	}
	await insertRows("ledger_entries", columns, rows);
};

const EMITTED_EVENT_TYPES = [
	"customer.created",
	"product.created",
	"product.updated",
	"price.created",
	"price.deleted",
	"discount.created",
	"subscription.created",
	"subscription.updated",
	"subscription.canceled",
	"subscription.paused",
	"invoice.created",
	"invoice.paid",
	"invoice.payment_failed",
	"invoice.voided",
	"invoice.marked_uncollectible",
	"payment_intent.succeeded",
	"payment_intent.failed",
	"payment_intent.canceled",
	"transaction.succeeded",
	"checkout_session.created",
	"checkout_session.completed",
	"checkout_session.expired",
	"refund.succeeded",
	"webhook_endpoint.updated",
] as const;

type EventType = (typeof EMITTED_EVENT_TYPES)[number];

const WEBHOOK_ENDPOINTS: Array<{
	path: string;
	description: string;
	events: readonly EventType[];
	eventShape: "snapshot" | "thin";
	active: boolean;
	createdAt: number;
	updatedAt: number;
}> = [
	{
		path: "primary",
		description: "Primary ledger sync",
		events: EMITTED_EVENT_TYPES,
		eventShape: "snapshot",
		active: true,
		createdAt: EPOCH - 320 * DAY_MS,
		updatedAt: EPOCH - 300 * DAY_MS,
	},
	{
		path: "analytics",
		description: "Analytics warehouse ingest",
		events: [
			"customer.created",
			"subscription.created",
			"subscription.updated",
			"invoice.created",
			"invoice.paid",
		],
		eventShape: "thin",
		active: true,
		createdAt: EPOCH - 185 * DAY_MS,
		updatedAt: EPOCH - 165 * DAY_MS,
	},
	{
		path: "ops-alerts",
		description: "Ops paging for failed charges",
		events: [
			"payment_intent.failed",
			"invoice.payment_failed",
			"invoice.marked_uncollectible",
		],
		eventShape: "snapshot",
		active: true,
		createdAt: EPOCH - 170 * DAY_MS,
		updatedAt: EPOCH - 150 * DAY_MS,
	},
	{
		path: "legacy-crm",
		description: "Retired CRM bridge",
		events: ["customer.created"],
		eventShape: "snapshot",
		active: false,
		createdAt: EPOCH - 155 * DAY_MS,
		updatedAt: EPOCH - 60 * DAY_MS,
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
		rows.push([
			mintId(WEBHOOK_ENDPOINT, i, endpoint.createdAt),
			`https://hooks.acme.test/senly/${endpoint.path}`,
			endpoint.description,
			JSON.stringify(endpoint.events),
			endpoint.active,
			endpoint.eventShape,
			API_VERSION,
			JSON.stringify({
				owner: endpoint.active ? "platform-team" : "archived",
				region: "af-east",
			}),
			false,
			iso(endpoint.createdAt),
			iso(endpoint.updatedAt),
		]);
	}
	await insertRows("webhook_endpoints", columns, rows);
};

type EventFields = Record<string, string | number | boolean | null>;

type EventPlan = {
	type: EventType;
	objectType: string;
	objectId: string;
	at: number;
	object: EventFields;
	previous: EventFields | null;
};

const planEvents = (): EventPlan[] => {
	const plans: EventPlan[] = [];
	const emit = (
		type: EventType,
		objectType: string,
		objectId: string,
		at: number,
		object: EventFields,
		previous: EventFields | null = null,
	) => {
		plans.push({ type, objectType, objectId, at, object, previous });
	};

	for (const customer of LIVE_CUSTOMERS) {
		emit(
			"customer.created",
			"customer",
			uuidFor(CUSTOMER, customer),
			customerCreatedAt(customer) + 1,
			{ email: customerEmail(customer), name: customerName(customer) },
		);
	}
	for (let i = 0; i < PRODUCT_NAMES.length; i += 1) {
		const createdAt = EPOCH - (300 - i * 11) * DAY_MS;
		const object = { name: PRODUCT_NAMES[i] };
		emit(
			"product.created",
			"product",
			uuidFor(PRODUCT, i),
			createdAt + 1,
			object,
		);
		if (i % 2 === 1) {
			emit(
				"product.updated",
				"product",
				uuidFor(PRODUCT, i),
				createdAt + 30 * DAY_MS,
				object,
				{ description: null },
			);
		}
	}
	for (let i = 0; i < PRICE_SPECS.length; i += 1) {
		const object = {
			product: uuidFor(PRODUCT, PRICE_SPECS[i].product),
			unitAmount: PRICE_SPECS[i].amount,
			currency: "KES",
		};
		const id = uuidFor(PRICE, i);
		emit("price.created", "price", id, priceCreatedAt(i) + 1, object);
		const archivedAt = PRICE_ARCHIVED_AT.get(i);
		if (archivedAt !== undefined) {
			emit("price.deleted", "price", id, archivedAt, object, {
				active: true,
			});
		}
	}
	for (let i = 0; i < DISCOUNT_SPECS.length; i += 1) {
		if (DISCOUNT_SPECS[i].deleted) continue;
		emit(
			"discount.created",
			"discount",
			uuidFor(DISCOUNT, i),
			discountCreatedAt(i) + 1,
			{ code: DISCOUNT_SPECS[i].code },
		);
	}
	for (let s = 0; s < SUBSCRIPTIONS.length; s += 1) {
		const sub = SUBSCRIPTIONS[s];
		const id = uuidFor(SUBSCRIPTION, s);
		const customer = uuidFor(CUSTOMER, sub.customer);
		const initial =
			sub.status === "TRIALING" || sub.status === "INCOMPLETE"
				? sub.status
				: "ACTIVE";
		emit("subscription.created", "subscription", id, sub.createdAt + 1, {
			status: initial,
			customer,
		});
		const object = { status: sub.status, customer };
		if (sub.status === "CANCELED") {
			emit(
				"subscription.canceled",
				"subscription",
				id,
				canceledAt(sub),
				object,
				{
					status: "ACTIVE",
				},
			);
		} else if (sub.status === "PAUSED") {
			emit("subscription.paused", "subscription", id, pausedAt(sub), object, {
				status: "ACTIVE",
			});
		} else if (sub.status === "PAST_DUE" || sub.status === "UNPAID") {
			emit(
				"subscription.updated",
				"subscription",
				id,
				subscriptionUpdatedAt(sub),
				object,
				{ status: sub.status === "UNPAID" ? "PAST_DUE" : "ACTIVE" },
			);
		} else if (s === CANCELING_SUBSCRIPTION) {
			emit(
				"subscription.updated",
				"subscription",
				id,
				subscriptionUpdatedAt(sub),
				{ ...object, cancelAtPeriodEnd: true },
				{ cancelAtPeriodEnd: false },
			);
		}
	}
	for (let rank = 0; rank < INVOICES.length; rank += 1) {
		const invoice = INVOICES[rank];
		const id = uuidFor(INVOICE, rank);
		const object = {
			number: invoiceNumber(rank),
			amountMinor: invoice.total,
			currency: "KES",
			customer: uuidFor(CUSTOMER, invoice.customer),
		};
		emit("invoice.created", "invoice", id, invoice.createdAt + 1, {
			...object,
			status: "DRAFT",
		});
		for (const at of invoice.failedAttempts) {
			emit("invoice.payment_failed", "invoice", id, at + INTENT_COMPLETION_MS, {
				...object,
				status: "OPEN",
			});
		}
		const closings: Array<[EventType, number | null, InvoiceStatus]> = [
			["invoice.paid", invoice.paidAt, "PAID"],
			["invoice.voided", invoice.voidedAt, "VOID"],
			[
				"invoice.marked_uncollectible",
				invoice.uncollectibleAt,
				"UNCOLLECTIBLE",
			],
		];
		for (const [type, at, status] of closings) {
			if (at !== null) {
				emit(
					type,
					"invoice",
					id,
					at + 1,
					{ ...object, status },
					{ status: "OPEN" },
				);
			}
		}
	}
	for (let i = 0; i < INTENTS.length; i += 1) {
		const intent = INTENTS[i];
		const id = uuidFor(PAYMENT_INTENT, i);
		const object = {
			amountMinor: intent.amount,
			currency: "KES",
			customer: uuidFor(CUSTOMER, intent.customer),
			status: intent.status,
		};
		if (intent.status === "SUCCEEDED") {
			emit(
				"payment_intent.succeeded",
				"payment_intent",
				id,
				intent.createdAt + INTENT_COMPLETION_MS,
				object,
				{ status: "PROCESSING" },
			);
			emit(
				"transaction.succeeded",
				"transaction",
				uuidFor(TRANSACTION, i),
				intent.createdAt + TRANSACTION_DELAY_MS + 1,
				{ ...object, status: "COMPLETED", paymentIntent: id },
			);
		} else if (intent.status === "FAILED") {
			emit(
				"payment_intent.failed",
				"payment_intent",
				id,
				intent.createdAt + 60_000,
				object,
				{ status: "PROCESSING" },
			);
		} else if (intent.status === "CANCELED") {
			emit(
				"payment_intent.canceled",
				"payment_intent",
				id,
				intent.createdAt + INTENT_CANCEL_MS,
				object,
				{ status: "REQUIRES_ACTION" },
			);
		}
	}
	for (let rank = 0; rank < SESSIONS.length; rank += 1) {
		const session = SESSIONS[rank];
		const id = uuidFor(CHECKOUT_SESSION, rank);
		const object = {
			customer: uuidFor(CUSTOMER, session.customer),
			amountMinor: sessionAmount(session),
			currency: "KES",
		};
		emit(
			"checkout_session.created",
			"checkout_session",
			id,
			session.createdAt + 1,
			{
				...object,
				status: "OPEN",
			},
		);
		const intent = sessionPayment.get(rank);
		if (session.status === "COMPLETE" && intent !== undefined) {
			emit(
				"checkout_session.completed",
				"checkout_session",
				id,
				INTENTS[intent].createdAt + INTENT_COMPLETION_MS + 1,
				{
					...object,
					status: "COMPLETE",
					paymentIntent: uuidFor(PAYMENT_INTENT, intent),
				},
				{ status: "OPEN" },
			);
		} else if (session.status === "EXPIRED") {
			emit(
				"checkout_session.expired",
				"checkout_session",
				id,
				session.createdAt + DAY_MS,
				{ ...object, status: "EXPIRED" },
				{ status: "OPEN" },
			);
		}
	}
	for (let r = 0; r < REFUNDS.length; r += 1) {
		emit(
			"refund.succeeded",
			"refund",
			uuidFor(REFUND, r),
			REFUNDS[r].createdAt + 60_000,
			{
				amountMinor: REFUNDS[r].amount,
				currency: "KES",
				paymentIntent: uuidFor(PAYMENT_INTENT, REFUNDS[r].intent),
			},
		);
	}
	for (let i = 0; i < WEBHOOK_ENDPOINTS.length; i += 1) {
		emit(
			"webhook_endpoint.updated",
			"webhook_endpoint",
			uuidFor(WEBHOOK_ENDPOINT, i),
			WEBHOOK_ENDPOINTS[i].updatedAt,
			{ url: `https://hooks.acme.test/senly/${WEBHOOK_ENDPOINTS[i].path}` },
			WEBHOOK_ENDPOINTS[i].active ? { description: null } : { isActive: true },
		);
	}
	return plans.toSorted((a, b) => a.at - b.at);
};

type DeliveryStatus = "SUCCEEDED" | "FAILED" | "RETRYING" | "PENDING";

const deliveryStatus = (rank: number, total: number): DeliveryStatus => {
	if (rank === total - 1) return "PENDING";
	if (rank % 29 === 13) return "FAILED";
	if (rank === total - 3 || rank === total - 8) return "RETRYING";
	return "SUCCEEDED";
};

const DELIVERY_ATTEMPTS: Record<DeliveryStatus, number> = {
	SUCCEEDED: 1,
	FAILED: 5,
	RETRYING: 3,
	PENDING: 0,
};

const LAST_ATTEMPT_AFTER_MS: Record<DeliveryStatus, number> = {
	SUCCEEDED: 1_200,
	FAILED: 8 * HOUR_MS,
	RETRYING: 35 * 60_000,
	PENDING: 0,
};

const DELIVERY_RESPONSES: Record<
	DeliveryStatus,
	{ code: number | null; body: string | null; error: string | null }
> = {
	SUCCEEDED: { code: 200, body: '{"received":true}', error: null },
	FAILED: {
		code: 502,
		body: "Bad Gateway",
		error: "upstream returned 502 after 30s",
	},
	RETRYING: {
		code: 503,
		body: "Service Unavailable",
		error: "upstream returned 503",
	},
	PENDING: { code: null, body: null, error: null },
};

const seedEventsAndDeliveries = async () => {
	const events = planEvents();
	const queued: Array<{ event: number; endpoint: number; createdAt: number }> =
		[];
	for (let e = 0; e < events.length; e += 1) {
		const event = events[e];
		for (let i = 0; i < WEBHOOK_ENDPOINTS.length; i += 1) {
			const endpoint = WEBHOOK_ENDPOINTS[i];
			if (
				(endpoint.active || event.at < endpoint.updatedAt) &&
				endpoint.events.includes(event.type) &&
				event.at >= endpoint.createdAt
			) {
				queued.push({
					event: e,
					endpoint: i,
					createdAt: event.at + 400 + i * 50,
				});
			}
		}
	}
	queued.sort((a, b) => a.createdAt - b.createdAt);

	const counters: Array<{
		attempts: number;
		successes: number;
		lastAt: number | null;
		lastStatus: "SUCCEEDED" | "FAILED" | null;
	}> = events.map(() => ({
		attempts: 0,
		successes: 0,
		lastAt: null,
		lastStatus: null,
	}));
	const deliveries = queued.map((delivery, rank) => {
		const status = deliveryStatus(rank, queued.length);
		const attempts = DELIVERY_ATTEMPTS[status];
		const attemptedAt = delivery.createdAt + LAST_ATTEMPT_AFTER_MS[status];
		const counter = counters[delivery.event];
		counter.attempts += attempts;
		if (status === "SUCCEEDED") counter.successes += 1;
		if (
			attempts > 0 &&
			(counter.lastAt === null || attemptedAt >= counter.lastAt)
		) {
			counter.lastAt = attemptedAt;
			counter.lastStatus = status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED";
		}
		return { ...delivery, status, attempts, attemptedAt };
	});

	const eventRows: unknown[][] = [];
	for (let e = 0; e < events.length; e += 1) {
		const event = events[e];
		const counter = counters[e];
		eventRows.push([
			mintId(EVENT, e, event.at),
			event.type,
			JSON.stringify({
				object: { id: event.objectId, type: event.objectType, ...event.object },
				previousAttributes: event.previous,
				livemode: false,
			}),
			event.objectType,
			event.objectId,
			API_VERSION,
			`evt_idem_${e.toString().padStart(4, "0")}`,
			counter.attempts,
			counter.lastAt === null ? null : iso(counter.lastAt),
			counter.lastStatus,
			counter.successes,
			counter.attempts - counter.successes,
			`req_${(900_000 + e * 17).toString(36)}`,
			iso(event.at),
		]);
	}
	await insertRows(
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
			"last_delivered_at",
			"last_delivery_status",
			"successful_deliveries",
			"failed_deliveries",
			"request_id",
			"created_at",
		],
		eventRows,
	);

	const deliveryRows: unknown[][] = [];
	for (let rank = 0; rank < deliveries.length; rank += 1) {
		const delivery = deliveries[rank];
		const { status, createdAt, attemptedAt } = delivery;
		const event = events[delivery.event];
		const endpoint = WEBHOOK_ENDPOINTS[delivery.endpoint];
		const eventId = uuidFor(EVENT, delivery.event);
		const response = DELIVERY_RESPONSES[status];
		deliveryRows.push([
			mintId(WEBHOOK_DELIVERY, rank, createdAt),
			uuidFor(WEBHOOK_ENDPOINT, delivery.endpoint),
			eventId,
			`https://hooks.acme.test/senly/${endpoint.path}`,
			JSON.stringify({
				id: eventId,
				type: event.type,
				apiVersion: API_VERSION,
				data: {
					object:
						endpoint.eventShape === "thin"
							? { id: event.objectId, type: event.objectType }
							: { id: event.objectId, type: event.objectType, ...event.object },
				},
			}),
			JSON.stringify({
				"content-type": "application/json",
				"senly-signature": `t=${Math.floor(createdAt / 1_000)},v1=${(rank * 7_919).toString(16)}`,
				"idempotency-key": `evt_idem_${delivery.event.toString().padStart(4, "0")}`,
			}),
			response.code,
			response.body,
			status === "SUCCEEDED"
				? 90 + (rank % 60)
				: status === "FAILED"
					? 30_000
					: status === "RETRYING"
						? 10_000
						: null,
			response.error,
			status,
			delivery.attempts,
			status === "RETRYING" ? iso(attemptedAt + 2 * HOUR_MS) : null,
			status === "SUCCEEDED" ? iso(attemptedAt) : null,
			status === "RETRYING" ? "RETRY" : rank % 17 === 0 ? "MANUAL" : "SYSTEM",
			iso(createdAt),
			iso(attemptedAt),
		]);
	}
	await insertRows(
		"webhook_deliveries",
		[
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
		],
		deliveryRows,
	);
};

type GuardTrigger = { table_name: string; trigger_name: string };

const pauseGuardTriggers = async (): Promise<GuardTrigger[]> => {
	const { rows } = await pool.query<GuardTrigger>(
		`select c.relname as table_name, t.tgname as trigger_name
		   from pg_trigger t join pg_class c on c.oid = t.tgrelid
		  where t.tgname like 'senly\\_guard\\_%' and t.tgenabled = 'A' and not t.tgisinternal`,
	);
	for (const row of rows) {
		await pool.query(
			`alter table "${row.table_name}" disable trigger "${row.trigger_name}"`,
		);
	}
	return rows;
};

const resumeGuardTriggers = async (paused: GuardTrigger[]): Promise<void> => {
	for (const row of paused) {
		await pool.query(
			`alter table "${row.table_name}" enable always trigger "${row.trigger_name}"`,
		);
	}
};

export const seed = async (client: Queryable): Promise<void> => {
	pool = client;
	random = createRandom(RANDOM_SEED);
	mintedIds = new Map();

	const paused = await pauseGuardTriggers();
	try {
		await seedAll();
	} finally {
		await resumeGuardTriggers(paused);
	}
	await pool.query("analyze");
};

const seedAll = async (): Promise<void> => {
	const targets: string[] = [];
	for (const table of SEEDED_TABLES) {
		targets.push(`"${table}"`);
	}
	await pool.query(`truncate table ${targets.join(", ")} cascade`);

	await seedCustomers();
	await seedProducts();
	await seedMeters();
	await seedPrices();
	await seedPriceTiers();
	await seedDiscounts();
	await seedSubscriptions();
	await seedUsageEvents();
	await seedPaymentIntents();
	await seedPaymentMethods();
	await seedCheckoutSessions();
	await seedInvoices();
	await seedDiscountRedemptions();
	await seedTransactions();
	await seedRefunds();
	await seedLedgerEntries();
	await seedWebhookEndpoints();
	await seedEventsAndDeliveries();

	for (const table of ["subscriptions", "invoices"]) {
		await pool.query(
			`update "${table}" set "payment_method_id" = "customers"."payment_method_id"::uuid
			from "customers"
			where "customers"."id" = "${table}"."customer_id" and "customers"."payment_method_id" is not null`,
		);
	}

	await seedExtra({ pool, mintId, insertRows });
	await seedOps({ pool, mintId, insertRows });

	for (const table of [
		"price_tiers",
		"discount_products",
		"invoice_line_items",
		"checkout_session_line_items",
	]) {
		await pool.query(
			`select setval(pg_get_serial_sequence('"${table}"', 'id'), max("id")) from "${table}"`,
		);
	}
};

if (import.meta.main) {
	const created = await applySchema(fixturePool);
	console.log(
		created
			? "schema: applied packages/senly/tests/support/schema.pg.sql"
			: "schema: already present, reusing the existing database",
	);

	await seed(fixturePool);

	console.log("\nseeded rows");
	for (const table of SEEDED_TABLES) {
		const counted = await fixturePool.query<{ total: number }>(
			`select count(*)::int as total from "${table}"`,
		);
		const total = counted.rows[0]?.total ?? 0;
		console.log(`  ${table.padEnd(28)}${total.toString().padStart(5)}`);
	}

	await fixturePool.end();
}
