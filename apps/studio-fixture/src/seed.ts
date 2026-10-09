import { applySchema, pool as fixturePool, type Queryable } from "./database";

// Deterministic: a fixed clock, a fixed PRNG seed and UUIDs derived from each row's creation time and position; re-running truncates first, so rows are identical every run.

const EPOCH = Date.UTC(2026, 0, 5, 9, 0, 0);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const API_VERSION = "2026-08-27";

/** mulberry32, reseeded at the start of every `seed()` call. */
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

/** mulberry32's output mix, so a row's id suffix looks random but is fixed by its family and index. */
const hash32 = (key: number) => {
	let t = (key + 0x6d2b79f5) >>> 0;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return (t ^ (t >>> 14)) >>> 0;
};

const hex = (value: number, width: number) =>
	value.toString(16).padStart(width, "0");

/**
 * A UUIDv7 in the layout the core's `uuidv7()` issues: the row's `created_at` as the 48-bit millisecond
 * prefix, so seeded rows sort by creation and every id minted at runtime sorts above them. `rand_a`
 * holds the index, keeping rows created in the same millisecond in position order.
 */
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

/** `family` tags the table and `index` the row, so a foreign key is recomputed from the row's position instead of threaded through; the row must already be minted. */
const uuidFor = (family: number, index: number) => {
	const id = mintedIds.get(`${family}:${index}`);
	if (id === undefined) {
		throw new Error(
			`fixture id ${family}:${index} referenced before it was minted`,
		);
	}
	return id;
};

/** Serial ids for the tables keyed by integers; `family` keeps each table's range apart. */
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

const iso = (ms: number) => new Date(ms).toISOString();

/** Tables this script owns, in dependency order. */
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

/** The offset past index 19 keeps every first and last name pair unique across the 40 customers. */
const customerLastName = (index: number) =>
	LAST_NAMES[
		(index * 7 + Math.floor(index / LAST_NAMES.length)) % LAST_NAMES.length
	];

const customerEmail = (index: number) =>
	`${FIRST_NAMES[index % FIRST_NAMES.length].toLowerCase()}.${customerLastName(index).toLowerCase()}${index}@${EMAIL_DOMAINS[index % EMAIL_DOMAINS.length]}`;

const customerPhone = (index: number) =>
	`+2547${(10_000_000 + index * 137_021).toString()}`;

/** Every third customer carries the CRM id the usage API resolves them by. */
const customerExternalId = (index: number) =>
	index % 3 === 0 ? `crm_${(4_000 + index).toString().padStart(6, "0")}` : null;

/** Shared so a customer's later activity never predates the customer. */
const customerCreatedAt = (index: number) =>
	EPOCH - (39 - index) * 3 * DAY_MS - index * 7 * HOUR_MS;

/** Every thirteenth customer is soft-deleted; nothing live may point at one. */
const isDeletedCustomer = (i: number) => i % 13 === 12;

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
	for (let i = 0; i < 40; i += 1) {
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

/** Hardware Reader is the one physical good and the only product with VAT. */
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
			// Four flat numbers, as PackageDimensionsSchema validates on write and the product response returns.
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

/** `meters_aggregation_property_check`: COUNT takes no `aggregation_property` and every other aggregation needs one. */
const METER_SPECS = [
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
		updatedAt: EPOCH - 45 * DAY_MS,
	},
];

const API_CALLS_METER = 0;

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
	// `unit_amount` is NOT NULL, so tiered prices carry 0, as the SDK's `createPrice` writes for no amount.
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
	// `price_meter_check` needs the meter, and the SDK refuses a usage aggregation other than the meter's own.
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
];

/** The only archived price; a price is deleted by archiving it. */
const ARCHIVED_PRICE = 8;
const GRADUATED_PRICE = PRICE_SPECS.findIndex(
	(spec) => spec.model === "TIERED",
);
const VOLUME_PRICE = PRICE_SPECS.findIndex((spec) => spec.model === "VOLUME");

/** Each price's last tier is open-ended (`up_to` null). */
const PRICE_TIER_SPECS = [
	{ price: GRADUATED_PRICE, upTo: 100, unit: 500 },
	{ price: GRADUATED_PRICE, upTo: 1_000, unit: 300 },
	{ price: GRADUATED_PRICE, upTo: null, unit: 100 },
	{ price: VOLUME_PRICE, upTo: 50, unit: 1_000 },
	{ price: VOLUME_PRICE, upTo: null, unit: 700 },
];

/** Shared so a price's tiers are stamped with the price's own creation. */
const priceCreatedAt = (index: number) => EPOCH - (280 - index * 9) * DAY_MS;

/** When the archived price was archived; its `price.deleted` event says so. */
const PRICE_ARCHIVED_AT = priceCreatedAt(ARCHIVED_PRICE) + 60 * DAY_MS;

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
		const archived = i === ARCHIVED_PRICE;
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
			!archived,
			archived ? iso(PRICE_ARCHIVED_AT) : null,
			JSON.stringify({
				ledgerCode: `REV-${200 + i}`,
				taxInclusive: i % 2 === 0,
			}),
			iso(createdAt),
			iso(createdAt + 5 * DAY_MS),
		]);
	}
	await insertRows("prices", columns, rows);

	// `products.default_price_id` and `prices.product_id` reference each other, so the default is linked once both exist.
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

/**
 * A `0` `maximum_discount_amount` is the SDK's "no cap".
 * `starts_at`/`expires_at` sit on the fixed clock so SUMMER stays expired every run.
 */
const DISCOUNT_SPECS = [
	{
		code: "WELCOME20",
		name: "Welcome offer",
		type: "PERCENTAGE",
		value: 20,
		minimum: 0,
		duration: "ONCE",
		months: null,
		allProducts: true,
		maxUses: null,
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
		maxUses: null,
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
		maxUses: null,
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
		maxUses: null,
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
		maxUses: null,
		perCustomer: 1,
		startsAt: null,
		expiresAt: null,
		deleted: true,
	},
];

/** WORKSHOP10 is scoped to these products instead of the whole catalog. */
const WORKSHOP_PRODUCTS = [0, 3];

const discountCreatedAt = (index: number) =>
	EPOCH - (120 - index * 10) * DAY_MS;

const seedDiscounts = async () => {
	const rows: unknown[][] = [];
	for (let i = 0; i < DISCOUNT_SPECS.length; i += 1) {
		const spec = DISCOUNT_SPECS[i];
		const createdAt = discountCreatedAt(i);
		rows.push([
			mintId(DISCOUNT, i, createdAt),
			spec.code,
			spec.code.trim().toUpperCase(),
			spec.name,
			`${spec.name} for Acme merchants.`,
			spec.type,
			spec.value,
			spec.minimum,
			0,
			spec.maxUses,
			spec.perCustomer,
			spec.duration,
			spec.months,
			spec.startsAt === null ? null : iso(spec.startsAt),
			spec.expiresAt === null ? null : iso(spec.expiresAt),
			spec.allProducts,
			// A product-scoped discount reaches only its products' prices.
			spec.allProducts,
			true,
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

	const workshop = DISCOUNT_SPECS.findIndex(
		(spec) => spec.code === "WORKSHOP10",
	);
	const scoped: unknown[][] = [];
	for (let i = 0; i < WORKSHOP_PRODUCTS.length; i += 1) {
		scoped.push([
			serialFor(DISCOUNT_PRODUCT, i),
			uuidFor(DISCOUNT, workshop),
			uuidFor(PRODUCT, WORKSHOP_PRODUCTS[i]),
			iso(discountCreatedAt(workshop)),
		]);
	}
	await insertRows(
		"discount_products",
		["id", "discount_id", "product_id", "created_at"],
		scoped,
	);
};

/** The SDK counts `discount_redemptions` for `times_redeemed`, so LAUNCH100 reads as used up only with one row per use. */
const seedDiscountRedemptions = async () => {
	const launch = DISCOUNT_SPECS.findIndex((spec) => spec.code === "LAUNCH100");
	const { value, maxUses } = DISCOUNT_SPECS[launch];
	const customers: number[] = [];
	for (let i = 0; i < 40; i += 1) {
		if (!isDeletedCustomer(i)) {
			customers.push(i);
		}
	}
	const discountAt = discountCreatedAt(launch);
	const rows: unknown[][] = [];
	for (let i = 0; i < (maxUses ?? 0); i += 1) {
		const customer = customers[i % customers.length];
		const redeemedAt =
			Math.max(discountAt, customerCreatedAt(customer)) + (i + 1) * HOUR_MS;
		rows.push([
			mintId(DISCOUNT_REDEMPTION, i, redeemedAt),
			uuidFor(DISCOUNT, launch),
			uuidFor(CUSTOMER, customer),
			null,
			null,
			value,
			"KES",
			iso(redeemedAt),
		]);
	}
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

/** `PRICE_SPECS` indexes the subscription items and invoice lines bill. */
const STARTER_MONTHLY = 0;
const GROWTH_MONTHLY = 2;
const SCALE_MONTHLY = 4;
const READER_PRICE = 5;
const SUPPORT_MONTHLY = 6;
const USAGE_CREDITS = 7;
const WORKSHOP_PRICE = 9;
const ENTERPRISE_MONTHLY = 11;
const API_CALLS_PRICE = 15;

/** Indexed like `SUBSCRIPTION_STATUSES`; subs 3 and 6 carry recurring prices because an item can't use their one-time products. */
const SUBSCRIPTION_ITEM_PRICES = [
	STARTER_MONTHLY,
	GROWTH_MONTHLY,
	SCALE_MONTHLY,
	SUPPORT_MONTHLY,
	SUPPORT_MONTHLY,
	USAGE_CREDITS,
	SCALE_MONTHLY,
	ENTERPRISE_MONTHLY,
	STARTER_MONTHLY,
	GROWTH_MONTHLY,
];

/** A subscription's `metadata.seats`, which is also its item's quantity. */
const subscriptionSeats = (subscription: number) => 1 + (subscription % 4);

/** Subscriptions whose every seat is assigned; the rest have none. */
const SEATED_SUBSCRIPTIONS = 3;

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

const METERED_SUBSCRIPTIONS = [0, 3, 6];

/** The add-on joins 35 days before the current period opens, so the whole previous period is metered. */
const METERED_ADDED_AFTER_MS = 25 * DAY_MS;

const SUBSCRIPTION_PERIOD_MS = 30 * DAY_MS;

/** Shared so usage events land in the subscription's own periods. */
const subscriptionPeriodStart = (subscription: number) =>
	EPOCH - (20 - subscription) * DAY_MS;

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
	const itemRows: unknown[][] = [];
	const seatRows: unknown[][] = [];
	for (let i = 0; i < SUBSCRIPTION_STATUSES.length; i += 1) {
		const status = SUBSCRIPTION_STATUSES[i];
		const periodStart = subscriptionPeriodStart(i);
		const periodEnd = periodStart + SUBSCRIPTION_PERIOD_MS;
		const sendInvoice = i % 5 === 4;
		const canceled = status === "CANCELED";
		const paused = status === "PAUSED";
		const seats = subscriptionSeats(i);
		const createdAt = periodStart - 60 * DAY_MS;
		const updatedAt = periodStart + 2 * DAY_MS;
		rows.push([
			mintId(SUBSCRIPTION, i, createdAt),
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
				seats,
				dunning: {
					attempts: i === 3 ? 2 : 0,
					nextStep: i === 3 ? "retry" : null,
				},
			}),
			iso(createdAt),
			iso(updatedAt),
			paused ? iso(periodStart + 6 * DAY_MS) : null,
			paused ? iso(periodEnd + 10 * DAY_MS) : null,
		]);
		itemRows.push([
			mintId(SUBSCRIPTION_ITEM, i, createdAt),
			uuidFor(SUBSCRIPTION, i),
			uuidFor(PRICE, SUBSCRIPTION_ITEM_PRICES[i]),
			seats,
			JSON.stringify({}),
			null,
			iso(createdAt),
			iso(updatedAt),
		]);
		const addOn = METERED_SUBSCRIPTIONS.indexOf(i);
		if (addOn >= 0) {
			const addedAt = createdAt + METERED_ADDED_AFTER_MS;
			// The SDK copies a metered price's meter onto the item.
			itemRows.push([
				mintId(
					SUBSCRIPTION_ITEM,
					SUBSCRIPTION_STATUSES.length + addOn,
					addedAt,
				),
				uuidFor(SUBSCRIPTION, i),
				uuidFor(PRICE, API_CALLS_PRICE),
				1,
				JSON.stringify({}),
				uuidFor(METER, API_CALLS_METER),
				iso(addedAt),
				iso(addedAt),
			]);
		}
		if (i < SEATED_SUBSCRIPTIONS) {
			for (let n = 0; n < seats; n += 1) {
				const assignedMs = createdAt + (n + 1) * DAY_MS;
				const assignedAt = iso(assignedMs);
				seatRows.push([
					mintId(SUBSCRIPTION_SEAT, seatRows.length, assignedMs),
					uuidFor(SUBSCRIPTION_ITEM, i),
					`user_${i}_${n}`,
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

const USAGE_EVENTS_PER_SUBSCRIPTION = 30;
const USAGE_ROUTES = ["/v1/payment_intents", "/v1/customers", "/v1/invoices"];

/** The SDK meters `quantity` only as a non-negative safe integer and throws on anything else. */
const seedUsageEvents = async () => {
	const meter = METER_SPECS[API_CALLS_METER];
	const events: Array<{
		customer: number;
		at: number;
		quantity: number;
		route: string;
	}> = [];
	for (let n = 0; n < METERED_SUBSCRIPTIONS.length; n += 1) {
		const subscription = METERED_SUBSCRIPTIONS[n];
		const from = subscriptionPeriodStart(subscription) - SUBSCRIPTION_PERIOD_MS;
		const step = (EPOCH - from) / USAGE_EVENTS_PER_SUBSCRIPTION;
		for (let k = 0; k < USAGE_EVENTS_PER_SUBSCRIPTION; k += 1) {
			events.push({
				customer: subscription,
				at: from + Math.round(((k + 0.5) * step) / 60_000) * 60_000,
				quantity: 20 + ((k * 37 + n * 53) % 180),
				route: USAGE_ROUTES[(k + n) % USAGE_ROUTES.length],
			});
		}
	}
	// Ranked by time so the `api_call_` idempotency keys count up with the events.
	const rows = events
		.toSorted((a, b) => a.at - b.at)
		.map((event, rank) => [
			mintId(USAGE_EVENT, rank, event.at + 2_000),
			customerExternalId(event.customer),
			uuidFor(CUSTOMER, event.customer),
			meter.eventName,
			JSON.stringify({ quantity: event.quantity, route: event.route }),
			`api_call_${rank.toString().padStart(4, "0")}`,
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

/** One intent's M-Pesa receipt, shared with its transaction's metadata. */
const receiptFor = (i: number) =>
	`Q${(5_000_000 + i * 37).toString(36).toUpperCase()}`;

type CallbackFacts = { amount: number; phone: string; completedAt: number };

/** `provider_metadata` as the worker writes it: the STK push ids once accepted, then the parsed callback with the raw body under `callback`. */
const intentProviderMetadata = (
	i: number,
	status: IntentStatus,
	facts: CallbackFacts,
) => {
	if (status === "REQUIRES_CONFIRMATION") return null;
	const ids = {
		merchant_request_id: `29115-34620561-${i}`,
		checkout_request_id: `ws_CO_${(2_600_000 + i * 811).toString()}`,
	};
	const header = {
		MerchantRequestID: ids.merchant_request_id,
		CheckoutRequestID: ids.checkout_request_id,
	};
	if (status === "FAILED") {
		const result_desc = "The balance is insufficient for the transaction.";
		return {
			...ids,
			result_code: 1,
			result_desc,
			success: false,
			callback: {
				Body: {
					stkCallback: { ...header, ResultCode: 1, ResultDesc: result_desc },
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
	// Daraja sends the MSISDN without the plus and the amount in whole shillings; the parser stores minor units.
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
		const phone = customerPhone(customer);
		const providerMetadata = intentProviderMetadata(i, status, {
			amount,
			phone,
			completedAt: createdAt + 90_000,
		});
		intentStatus.push(status);
		intentAmount.push(amount);
		intentCustomer.push(customer);
		intentCreatedAt.push(createdAt);
		rows.push([
			mintId(PAYMENT_INTENT, i, createdAt),
			uuidFor(CUSTOMER, customer),
			amount,
			"KES",
			phone,
			"DARAJA",
			status,
			subscription === null ? null : uuidFor(SUBSCRIPTION, subscription),
			status === "REQUIRES_CONFIRMATION"
				? null
				: `ws_CO_${(2_600_000 + i * 811).toString()}`,
			// SQL NULL, not JSON null: the worker leaves the column unset until the push is accepted.
			providerMetadata === null ? null : JSON.stringify(providerMetadata),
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

/** Every second live customer saved their M-Pesa line; as `createPaymentMethod` does, the first method is the default and the customer row points at it. */
const seedPaymentMethods = async () => {
	const rows: unknown[][] = [];
	for (let customer = 0; customer < 40; customer += 2) {
		if (isDeletedCustomer(customer)) {
			continue;
		}
		const createdAt = customerCreatedAt(customer) + 2 * HOUR_MS;
		let lastUsedAt: number | null = null;
		for (let i = 0; i < INTENT_COUNT; i += 1) {
			const completedAt = intentCreatedAt[i] + 90_000;
			if (
				intentCustomer[i] === customer &&
				intentStatus[i] === "SUCCEEDED" &&
				completedAt > createdAt
			) {
				lastUsedAt = completedAt;
			}
		}
		rows.push([
			mintId(PAYMENT_METHOD, customer, createdAt),
			uuidFor(CUSTOMER, customer),
			"DARAJA",
			customerPhone(customer),
			true,
			lastUsedAt === null ? null : iso(lastUsedAt),
			JSON.stringify({}),
			false,
			iso(createdAt),
			iso(lastUsedAt ?? createdAt),
		]);
	}
	await insertRows(
		"payment_methods",
		[
			"id",
			"customer_id",
			"payment_provider",
			"phone_number",
			"is_default",
			"last_used_at",
			"metadata",
			"deleted",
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

type CheckoutSessionSpec = {
	lines: Array<{ price: number; quantity: number }>;
	link: boolean;
} & (
	| {
			status: "OPEN" | "EXPIRED";
			customer: number;
			hoursAgo: number;
			live?: true;
			mode?: "SUBSCRIPTION";
	  }
	| { status: "COMPLETE"; intent: number }
);

const CHECKOUT_BASE_URL = "https://pay.acme.test";
/** The seed clock is in the past, so an OPEN session that must still read as open expires decades after it. */
const LIVE_EXPIRES_AT = Date.UTC(2099, 0, 5, 9, 0, 0);
const reader = (quantity: number) => ({ price: READER_PRICE, quantity });
const workshop = (quantity: number) => ({ price: WORKSHOP_PRICE, quantity });

const CHECKOUT_SESSION_SPECS: CheckoutSessionSpec[] = [
	{
		status: "OPEN",
		customer: 11,
		hoursAgo: 2,
		live: true,
		link: true,
		lines: [reader(1)],
	},
	{
		status: "OPEN",
		customer: 14,
		hoursAgo: 5,
		live: true,
		link: true,
		lines: [reader(2)],
	},
	{
		status: "OPEN",
		customer: 20,
		hoursAgo: 9,
		live: true,
		link: true,
		lines: [reader(4)],
	},
	{
		status: "OPEN",
		customer: 21,
		hoursAgo: 20,
		live: true,
		link: false,
		lines: [reader(2)],
	},
	{
		status: "OPEN",
		customer: 27,
		hoursAgo: 30,
		live: true,
		link: false,
		lines: [reader(3)],
	},
	// Nothing sweeps OPEN sessions, so real data keeps some past their expiry.
	{
		status: "OPEN",
		customer: 29,
		hoursAgo: 96,
		link: true,
		lines: [reader(1), workshop(1)],
	},
	{
		status: "OPEN",
		customer: 30,
		hoursAgo: 144,
		link: false,
		lines: [workshop(1)],
	},
	{
		status: "EXPIRED",
		customer: 33,
		hoursAgo: 192,
		link: true,
		lines: [reader(1)],
	},
	{
		status: "EXPIRED",
		customer: 35,
		hoursAgo: 216,
		link: false,
		lines: [reader(1), workshop(2)],
	},
	{ status: "COMPLETE", intent: 57, link: true, lines: [reader(1)] },
	{ status: "COMPLETE", intent: 56, link: false, lines: [reader(1)] },
	{
		status: "OPEN",
		mode: "SUBSCRIPTION",
		customer: 36,
		hoursAgo: 3,
		live: true,
		link: true,
		lines: [{ price: GROWTH_MONTHLY, quantity: 1 }],
	},
];

const seedCheckoutSessions = async () => {
	const rows: unknown[][] = [];
	const lineRows: unknown[][] = [];
	// Walked in creation order so line item serials rise with their sessions.
	const byCreation = CHECKOUT_SESSION_SPECS.map((spec, i) => ({
		i,
		createdAt:
			spec.status === "COMPLETE"
				? intentCreatedAt[spec.intent] - 10 * 60_000
				: EPOCH - spec.hoursAgo * HOUR_MS,
	})).toSorted((a, b) => a.createdAt - b.createdAt);
	for (let rank = 0; rank < byCreation.length; rank += 1) {
		const { i, createdAt } = byCreation[rank];
		const spec = CHECKOUT_SESSION_SPECS[i];
		const id = mintId(CHECKOUT_SESSION, rank, createdAt);
		const complete = spec.status === "COMPLETE";
		const customer = complete ? intentCustomer[spec.intent] : spec.customer;
		const completedAt = complete ? intentCreatedAt[spec.intent] + 90_000 : null;
		// The SDK opens a session for 24 hours.
		const expiresAt =
			!complete && spec.live ? LIVE_EXPIRES_AT : createdAt + DAY_MS;
		const token = spec.link ? `cs_pub_${id.replaceAll("-", "")}` : null;
		const path = token === null ? null : `/checkout/${token}`;
		rows.push([
			id,
			uuidFor(CUSTOMER, customer),
			customerEmail(customer),
			!complete && spec.mode === "SUBSCRIPTION" ? "SUBSCRIPTION" : "PAYMENT",
			spec.status,
			"/checkout/success",
			"/checkout/cancel",
			token,
			path,
			path === null ? null : `${CHECKOUT_BASE_URL}${path}`,
			complete ? uuidFor(PAYMENT_INTENT, spec.intent) : null,
			iso(expiresAt),
			completedAt === null ? null : iso(completedAt),
			JSON.stringify({ orderRef: `CO-${2_001 + i}` }),
			iso(createdAt),
			iso(completedAt ?? (spec.status === "EXPIRED" ? expiresAt : createdAt)),
		]);
		for (const line of spec.lines) {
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

/** A line billed at a seeded price, or a free-text line with its own amount. */
type InvoiceLineSpec =
	| { price: number; quantity: number; discount?: number }
	| { description: string; quantity: number; unitAmount: number };

/**
 * Indexed like `INVOICE_STATUSES`; invoices 0-9 bill their subscription and the rest are manual.
 * Discounts only reach subscription invoices, on untaxed plan lines; Hardware Reader lines carry the VAT.
 */
const INVOICE_LINE_SPECS: InvoiceLineSpec[][] = [
	[{ price: STARTER_MONTHLY, quantity: 1, discount: 20_000 }],
	[{ price: GROWTH_MONTHLY, quantity: 2 }],
	[{ price: SCALE_MONTHLY, quantity: 3 }],
	[
		{ price: READER_PRICE, quantity: 1 },
		{
			description: "Courier delivery, Nairobi",
			quantity: 1,
			unitAmount: 35_000,
		},
	],
	[{ price: SUPPORT_MONTHLY, quantity: 1, discount: 20_000 }],
	[{ price: USAGE_CREDITS, quantity: 1_500 }],
	[{ price: WORKSHOP_PRICE, quantity: 1 }],
	[
		{ price: ENTERPRISE_MONTHLY, quantity: 1 },
		{ price: SUPPORT_MONTHLY, quantity: 1 },
	],
	[
		{ price: STARTER_MONTHLY, quantity: 1, discount: 20_000 },
		{ price: USAGE_CREDITS, quantity: 800 },
	],
	[{ price: GROWTH_MONTHLY, quantity: 2 }],
	[
		{ price: READER_PRICE, quantity: 2 },
		{
			description: "Courier delivery, Mombasa",
			quantity: 1,
			unitAmount: 60_000,
		},
	],
	[
		{ price: READER_PRICE, quantity: 1 },
		{ description: "On-site installation", quantity: 1, unitAmount: 75_000 },
	],
	[{ price: READER_PRICE, quantity: 1 }],
	[
		{
			description: "Integration support (hours)",
			quantity: 6,
			unitAmount: 45_000,
		},
	],
	[{ price: READER_PRICE, quantity: 3 }],
	[{ price: WORKSHOP_PRICE, quantity: 1 }],
	[
		{ price: READER_PRICE, quantity: 1 },
		{
			description: "Courier delivery, Kisumu",
			quantity: 1,
			unitAmount: 45_000,
		},
	],
	[
		{ price: USAGE_CREDITS, quantity: 2_500 },
		{ price: READER_PRICE, quantity: 1 },
	],
	[{ price: READER_PRICE, quantity: 2 }],
	[{ description: "Card reader repair", quantity: 1, unitAmount: 120_000 }],
];

type SeededInvoiceLine = {
	price: number | null;
	description: string;
	quantity: number;
	unitAmount: number;
	amount: number;
	discountAmount: number;
	taxAmount: number;
	recurring: boolean;
};

/** VAT follows the SDK's rule, `floor((amount - discount_amount) * tax / 100)`, as the internal adapter's `lineTaxAmount` computes it. */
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
		};
	}
	const price = PRICE_SPECS[spec.price];
	const name = PRODUCT_NAMES[price.product];
	const amount = spec.quantity * price.amount;
	const discountAmount = spec.discount ?? 0;
	return {
		price: spec.price,
		// The SDK names subscription lines "Starter Plan (monthly)".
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
	};
};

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
	const lineRows: unknown[][] = [];
	for (let i = 0; i < INVOICE_STATUSES.length; i += 1) {
		const status = INVOICE_STATUSES[i];
		const customer = i < 10 ? i : (i * 3) % 40;
		const periodStart = EPOCH - (30 - i) * DAY_MS;
		const periodEnd = periodStart + 30 * DAY_MS;
		const id = mintId(INVOICE, i, periodStart);
		let subtotal = 0;
		let tax = 0;
		let discount = 0;
		for (const spec of INVOICE_LINE_SPECS[i]) {
			const line = invoiceLine(spec);
			subtotal += line.amount;
			tax += line.taxAmount;
			discount += line.discountAmount;
			// The SDK bills an item's line at the item's own price and quantity.
			const itemLine =
				i < SUBSCRIPTION_ITEM_PRICES.length &&
				line.price === SUBSCRIPTION_ITEM_PRICES[i] &&
				line.quantity === subscriptionSeats(i);
			lineRows.push([
				serialFor(INVOICE_LINE, lineRows.length),
				id,
				itemLine ? uuidFor(SUBSCRIPTION_ITEM, i) : null,
				line.price === null ? null : uuidFor(PRICE, line.price),
				line.description,
				line.quantity,
				line.unitAmount,
				line.amount,
				line.discountAmount,
				line.taxAmount,
				"KES",
				line.recurring ? iso(periodStart) : null,
				line.recurring ? iso(periodEnd) : null,
				JSON.stringify({}),
				iso(periodStart),
			]);
		}
		const total = subtotal + tax - discount;
		const paid = status === "PAID";
		const amountPaid = paid ? total : 0;
		const intent = paid ? succeeded[i % succeeded.length] : null;
		rows.push([
			id,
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
			iso(periodEnd),
			iso(periodStart + 37 * DAY_MS),
			i % 5 === 4 ? "SEND_INVOICE" : "CHARGE_AUTOMATICALLY",
			status !== "DRAFT",
			status === "UNCOLLECTIBLE" ? 4 : paid ? 1 : 0,
			status === "OPEN" ? iso(periodStart + 33 * DAY_MS) : null,
			`${FIRST_NAMES[customer % FIRST_NAMES.length]} ${customerLastName(customer)}`,
			customerEmail(customer),
			customerPhone(customer),
			status === "OPEN" ? `tok_${(500_000 + i * 97).toString(36)}` : null,
			`Invoice for billing period starting ${iso(periodStart).slice(0, 10)}`,
			JSON.stringify({
				billingReason: i < 10 ? "subscription_cycle" : "manual",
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
	await insertRows(
		"invoice_line_items",
		[
			"id",
			"invoice_id",
			"subscription_item_id",
			"price_id",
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
};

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
			mintId(TRANSACTION, i, createdAt),
			uuidFor(CUSTOMER, intentCustomer[i]),
			uuidFor(PAYMENT_INTENT, i),
			amount,
			"KES",
			refund ? "REFUND" : "PAYMENT",
			refund ? "COMPLETED" : status,
			"DARAJA",
			`DAR${(700_000 + i * 13).toString()}`,
			JSON.stringify({
				receiptNumber: receiptFor(i),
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

/** One SUCCEEDED refund per `i % 10 === 9` intent, matching the half-amount REFUND transactions, so the Refunds list always has data. */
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
		// Mirrors the REFUND transaction: half the intent (floor 100), same DARAJA reference, five minutes after the intent.
		const createdAt = intentCreatedAt[i] + 300_000;
		rows.push([
			mintId(REFUND, i, createdAt),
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

/** One balanced DEBIT/CREDIT group per COMPLETED transaction, as `checkLedgerConservation` audits. */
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
		// A REFUND transaction settles COMPLETED whatever its intent's status; a charge only does when the intent SUCCEEDED.
		if (!refund && intentStatus[i] !== "SUCCEEDED") {
			continue;
		}
		const amount = refund
			? Math.max(100, Math.floor(intentAmount[i] / 2))
			: intentAmount[i];
		const sourceType = refund ? "refund" : "payment_intent";
		const sourceId = refund ? uuidFor(REFUND, i) : uuidFor(PAYMENT_INTENT, i);
		const legs: Array<[string, string]> = refund
			? [
					["REFUNDS_PAYABLE", "DEBIT"],
					["MPESA_CLEARING", "CREDIT"],
				]
			: [
					["MPESA_CLEARING", "DEBIT"],
					["REVENUE", "CREDIT"],
				];
		const createdAt = intentCreatedAt[i] + 200_000;
		const groupId = mintId(LEDGER_GROUP, i, createdAt);
		for (const [leg, [account, direction]] of legs.entries()) {
			rows.push([
				mintId(LEDGER, i * 2 + leg, createdAt),
				groupId,
				account,
				direction,
				amount,
				"KES",
				sourceType,
				sourceId,
				uuidFor(TRANSACTION, i),
				iso(createdAt),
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
	| "webhook_endpoint.updated"
	| "product.created"
	| "product.updated"
	| "price.created"
	| "price.deleted"
	| "discount.created";

const EVENT_TYPES: EventType[] = [
	"payment_intent.succeeded",
	"payment_intent.failed",
	"invoice.paid",
	"invoice.created",
	"customer.created",
	"subscription.updated",
	"transaction.completed",
	"webhook_endpoint.updated",
	"product.created",
	"product.updated",
	"price.created",
	"price.deleted",
	"discount.created",
];

const EVENT_OBJECTS = {
	"payment_intent.succeeded": "payment_intent",
	"payment_intent.failed": "payment_intent",
	"invoice.paid": "invoice",
	"invoice.created": "invoice",
	"customer.created": "customer",
	"subscription.updated": "subscription",
	"transaction.completed": "transaction",
	"webhook_endpoint.updated": "webhook_endpoint",
	"product.created": "product",
	"product.updated": "product",
	"price.created": "price",
	"price.deleted": "price",
	"discount.created": "discount",
} satisfies Record<EventType, string>;

/** Each event's subject is a seeded row of its own type's resource, so every event links to a page that exists; customer events skip soft-deleted customers. */
const EVENT_SUBJECTS: Record<
	Exclude<EventType, "price.created" | "price.deleted">,
	{ catalog: boolean; id: (i: number, round: number) => string }
> = {
	"payment_intent.succeeded": {
		catalog: false,
		id: (i) => uuidFor(PAYMENT_INTENT, i % INTENT_COUNT),
	},
	"payment_intent.failed": {
		catalog: false,
		id: (i) => uuidFor(PAYMENT_INTENT, i % INTENT_COUNT),
	},
	"invoice.paid": {
		catalog: false,
		id: (i) => uuidFor(INVOICE, i % INVOICE_STATUSES.length),
	},
	"invoice.created": {
		catalog: false,
		id: (i) => uuidFor(INVOICE, i % INVOICE_STATUSES.length),
	},
	"customer.created": {
		catalog: false,
		id: (i) => {
			const customer = i % 40;
			return uuidFor(
				CUSTOMER,
				isDeletedCustomer(customer) ? customer - 1 : customer,
			);
		},
	},
	"subscription.updated": {
		catalog: false,
		id: (i) => uuidFor(SUBSCRIPTION, i % SUBSCRIPTION_STATUSES.length),
	},
	"transaction.completed": {
		catalog: false,
		id: (i) => uuidFor(TRANSACTION, i % INTENT_COUNT),
	},
	"webhook_endpoint.updated": {
		catalog: false,
		id: (i) => uuidFor(WEBHOOK_ENDPOINT, i % WEBHOOK_ENDPOINTS.length),
	},
	"product.created": {
		catalog: true,
		id: (_i, round) => uuidFor(PRODUCT, round % PRODUCT_NAMES.length),
	},
	"product.updated": {
		catalog: true,
		id: (_i, round) => uuidFor(PRODUCT, (round + 3) % PRODUCT_NAMES.length),
	},
	"discount.created": {
		catalog: true,
		id: (_i, round) => uuidFor(DISCOUNT, round % DISCOUNT_SPECS.length),
	},
};

/** Newest first; the archived price is left out because its one event is its deletion. */
const ANNOUNCED_PRICES: number[] = [];
for (let index = PRICE_SPECS.length - 1; index >= 0; index -= 1) {
	if (index !== ARCHIVED_PRICE) {
		ANNOUNCED_PRICES.push(index);
	}
}

type EventSubject = {
	type: EventType;
	objectType: string;
	catalog: boolean;
	objectId: string;
	/** Set when the fixed event cadence would misdate the event. */
	at: number | null;
};

/** Price events share one sequence: only the first `price.deleted` slot records the archive, and every other slot announces a live price. */
const eventSubject = (i: number): EventSubject => {
	const slot = EVENT_TYPES[i % EVENT_TYPES.length];
	const round = Math.floor(i / EVENT_TYPES.length);
	if (slot === "price.created" || slot === "price.deleted") {
		const ordinal = 2 * round + (slot === "price.deleted" ? 1 : 0);
		if (ordinal === 1) {
			return {
				type: "price.deleted",
				objectType: "price",
				catalog: true,
				objectId: uuidFor(PRICE, ARCHIVED_PRICE),
				at: PRICE_ARCHIVED_AT,
			};
		}
		const announced = ordinal === 0 ? 0 : ordinal - 1;
		return {
			type: "price.created",
			objectType: "price",
			catalog: true,
			objectId: uuidFor(
				PRICE,
				ANNOUNCED_PRICES[announced % ANNOUNCED_PRICES.length],
			),
			at: null,
		};
	}
	const subject = EVENT_SUBJECTS[slot];
	return {
		type: slot,
		objectType: EVENT_OBJECTS[slot],
		catalog: subject.catalog,
		objectId: subject.id(i, round),
		at: null,
	};
};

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

/** Event counters derive from the delivery the way the SDK's webhook worker writes them; PENDING and PROCESSING deliveries have no attempt yet. */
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
		const { type, objectType, objectId, catalog, at } = eventSubject(i);
		const createdAt = at ?? EPOCH - (EVENT_COUNT - i) * 6 * HOUR_MS;
		const delivery = i < DELIVERY_COUNT ? deliveryPlan(i) : null;
		const attempts = delivery?.attempts ?? 0;
		const successes = delivery?.succeeded === true ? 1 : 0;
		rows.push([
			mintId(EVENT, i, createdAt),
			type,
			JSON.stringify({
				object: catalog
					? { id: objectId, type: objectType }
					: {
							id: objectId,
							type: objectType,
							amountMinor: 25_000 + ((i * 37_500) % 1_175_000),
							currency: "KES",
							customer: { id: uuidFor(CUSTOMER, i % 40), country: "KE" },
						},
				previousAttributes:
					type === "product.updated"
						? { description: null }
						: !catalog && i % 4 === 0
							? { status: "PROCESSING" }
							: null,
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
			mintId(WEBHOOK_ENDPOINT, i, createdAt),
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
		const subject = eventSubject(i);
		rows.push([
			mintId(WEBHOOK_DELIVERY, i, createdAt),
			uuidFor(WEBHOOK_ENDPOINT, endpoint),
			uuidFor(EVENT, i),
			`https://hooks.acme.test/senly/${WEBHOOK_ENDPOINTS[endpoint].path}`,
			JSON.stringify({
				id: uuidFor(EVENT, i),
				type: subject.type,
				apiVersion: API_VERSION,
				data: {
					object: subject.catalog
						? { id: subject.objectId, type: subject.objectType }
						: {
								id: subject.objectId,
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

/** Truncates the fixture tables and writes the deterministic rows; the schema must already be applied. */
export const seed = async (client: Queryable): Promise<void> => {
	pool = client;
	random = createRandom(RANDOM_SEED);
	mintedIds = new Map();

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
	// Endpoints first: `webhook_endpoint.updated` events name one.
	await seedWebhookEndpoints();
	await seedEvents();
	await seedWebhookDeliveries();
	await seedLedgerEntries();

	// The seed writes fixed ids, so move each sequence past them or Studio's next insert would collide.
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

	// Studio's table list reads `pg_class.reltuples`, which stays -1 until the planner has seen the table.
	await pool.query("analyze");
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
