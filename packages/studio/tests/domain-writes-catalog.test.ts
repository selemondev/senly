/**
 * The catalog's product, price and discount writes.
 *
 * The pure half pins the lane's own edges — what it refuses before the
 * callable, what it hands the callable, how it words the callable's verdicts,
 * and the order and failure handling of the tiered-price sequence.
 * The Docker half runs the app's real `$api` against PostgreSQL and Redis,
 * because what it asserts is the SDK behaviour studio's catalog surface is
 * built on: that a studio write is evented and audited like an api write,
 * that archiving cascades to the prices, that delete is refused while a
 * price is live, that a tier table the api refuses leaves no live price, and
 * that a discount's targets land in its junction rows.
 */
import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import { StudioDomainError } from "../src/lanes/domain/errors";
import {
	archivePrice,
	createDiscount,
	createPrice,
	createProduct,
	deleteDiscount,
	deleteProduct,
	setProductActive,
	updateDiscount,
	updatePrice,
	updateProduct,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";

const PRODUCT_ID = "prod_0199a0a0-0000-7000-8000-000000000001";
const PRICE_ID = "price_0199a0a0-0000-7000-8000-000000000002";
const DISCOUNT_ID = "di_0199a0a0-0000-7000-8000-000000000003";

/** A product as the callable answers it: snake_case, unix seconds. */
const sdkProduct = {
	id: PRODUCT_ID,
	object: "product",
	name: "Pro plan",
	description: null,
	type: "service",
	images: [],
	active: true,
	metadata: {},
	marketing_features: null,
	package_dimensions: null,
	shippable: false,
	url: null,
	default_price: null,
	deleted: false,
	deleted_at: null,
	created_at: 1_700_000_000,
	updated_at: null,
};

/** A standard price as the callable answers it. */
const sdkPrice = {
	id: PRICE_ID,
	object: "price",
	product_id: PRODUCT_ID,
	meter_id: null,
	unit_amount: 1_000,
	currency: "KES",
	type: "ONE_TIME",
	pricing_model: "FLAT",
	billing_interval: null,
	billing_interval_count: null,
	trial_period_days: null,
	usage_aggregation: null,
	transform_quantity: { divide_by: null, round: null },
	active: true,
	metadata: {},
	archived_at: null,
	created_at: 1_700_000_000,
	updated_at: null,
};

/** A graduated price as `prices.create` answers it: inactive, no amount. */
const sdkTieredPrice = {
	...sdkPrice,
	unit_amount: null,
	pricing_model: "TIERED",
	usage_aggregation: "SUM",
	active: false,
};

const standardInput = { product_id: PRODUCT_ID, unit_amount: 1_000 };

const graduatedInput = {
	product_id: PRODUCT_ID,
	pricing_model: "TIERED",
	usage_aggregation: "SUM",
	tiers: [
		{ up_to: 10, unit_amount: 100 },
		{ up_to: null, unit_amount: 50 },
	],
};

/** A discount as the callable answers it: snake_case, unix seconds. */
const sdkDiscount = {
	id: DISCOUNT_ID,
	object: "discount",
	code: "LAUNCH20",
	name: "Launch",
	description: null,
	type: "PERCENTAGE",
	value: 20,
	minimum_amount: 0,
	maximum_discount_amount: 0,
	max_uses: null,
	max_uses_per_customer: 1,
	times_redeemed: 0,
	duration: "ONCE",
	duration_in_months: null,
	starts_at: null,
	expires_at: null,
	applies_to_all_products: false,
	applies_to_all_prices: false,
	applies_to_all_customers: true,
	first_time_customer_only: false,
	active: true,
	valid: true,
	metadata: {},
	created_at: 1_700_000_000,
	updated_at: null,
};

const discountInput = {
	code: "LAUNCH20",
	name: "Launch",
	type: "PERCENTAGE",
	value: 20,
	minimum_amount: 0,
	maximum_discount_amount: 0,
	product_ids: [PRODUCT_ID],
};

/** The clock a discount's state is read against in the pure cases. */
const NOW = new Date(1_700_000_100 * 1000);

/** An `ApiError` as the SDK throws it, wrapped one link deep. */
const apiError = (statusCode: number, message: string): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode }),
	});

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

/** A callable tree whose product callables answer `answer` and record. */
const recorder = (answer: DomainWriteCallable) => {
	const calls: Array<{ op: string; context: unknown }> = [];
	const record =
		(op: string): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: {
			create: record("create"),
			update: record("update"),
			delete: record("delete"),
		},
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
	};
	return { api, calls };
};

type PriceStep =
	| "prices.create"
	| "prices.tiers.create"
	| "prices.update"
	| "prices.archive"
	| "products.update";

type PriceCall = {
	op: PriceStep;
	context: Parameters<DomainWriteCallable>[0];
};

/**
 * A callable tree for the price sequence: every step it reaches is recorded
 * in order, and a step with no answer fails the case.
 */
const sequence = (answers: Partial<Record<PriceStep, DomainWriteCallable>>) => {
	const calls: PriceCall[] = [];
	const record =
		(op: PriceStep): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: {
			create: refuse,
			update: record("products.update"),
			delete: refuse,
		},
		prices: {
			create: record("prices.create"),
			update: record("prices.update"),
			archive: record("prices.archive"),
			tiers: { create: record("prices.tiers.create") },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
	};
	return { api, calls, ops: () => calls.map((call) => call.op) };
};

/** A callable tree whose discount callables answer `answer` and record. */
const discountRecorder = (answer: DomainWriteCallable) => {
	const calls: Array<{ op: string; context: unknown }> = [];
	const record =
		(op: string): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: { create: refuse, update: refuse, delete: refuse },
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: {
			create: record("create"),
			update: record("update"),
			delete: record("delete"),
		},
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
	};
	return { api, calls };
};

/** The body the recorded call for `op` carried. */
const bodyOf = (calls: PriceCall[], op: PriceStep): unknown => {
	const call = calls.find((entry) => entry.op === op);
	if (call === undefined) throw new Error(`${op} was never called`);
	return call.context.body;
};

/** The lane error a write rejected with; anything else fails the case. */
const rejection = async (
	pending: Promise<unknown>,
): Promise<StudioDomainError> => {
	const error = await pending.then(
		() => {
			throw new Error("expected the write to reject");
		},
		(cause: unknown) => cause,
	);
	if (!(error instanceof StudioDomainError)) {
		throw new Error(`expected a StudioDomainError, got ${String(error)}`);
	}
	return error;
};

describe("catalog product writes without an instance", () => {
	it("refuses a nameless product before the callable runs", async () => {
		const { api, calls } = recorder(async () => sdkProduct);

		const error = await rejection(createProduct(api, { name: "" }));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toMatch(/^name: /);
		expect(calls).toEqual([]);
	});

	it("hands an update to the callable as params and body, unchanged", async () => {
		const { api, calls } = recorder(async () => sdkProduct);
		const patch = { name: "Pro plan", description: "Everything" };

		const updated = await updateProduct(api, PRODUCT_ID, patch);

		expect(calls).toEqual([
			{ op: "update", context: { params: { id: PRODUCT_ID }, body: patch } },
		]);
		expect(updated).toMatchObject({
			id: PRODUCT_ID,
			name: "Pro plan",
			active: true,
			defaultPrice: null,
			createdAt: new Date(1_700_000_000 * 1000).toISOString(),
		});
	});

	it("archives through the same update callable", async () => {
		const { api, calls } = recorder(async () => ({
			...sdkProduct,
			active: false,
		}));

		const archived = await setProductActive(api, PRODUCT_ID, false);

		expect(calls).toEqual([
			{
				op: "update",
				context: { params: { id: PRODUCT_ID }, body: { active: false } },
			},
		]);
		expect(archived.active).toBe(false);
	});

	it("names the product, not a customer, when the id resolves to nothing", async () => {
		const sentence = `No product found with id: '${PRODUCT_ID}'`;
		const { api } = recorder(async () => {
			throw apiError(404, sentence);
		});

		for (const pending of [
			updateProduct(api, PRODUCT_ID, { name: "Pro plan" }),
			setProductActive(api, PRODUCT_ID, true),
			deleteProduct(api, PRODUCT_ID),
		]) {
			const error = await rejection(pending);
			expect(error.code).toBe("unknown_product");
			expect(error.message).toBe(sentence);
		}
	});

	it("reports a 404 on create as the payload's fault, in the api's words", async () => {
		const sentence = "No meter found with id: 'mtr_x'";
		const { api } = recorder(async () => {
			throw apiError(404, sentence);
		});

		const error = await rejection(createProduct(api, { name: "Pro plan" }));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe(sentence);
	});

	it("reports a missing meter on create as the payload's fault", async () => {
		// The production path: the adapter's meter check throws a plain Error,
		// no status, which the lane's not-found fallback catches.
		const { api } = recorder(async () => {
			throw new Error("Meter mtr_x not found");
		});

		const error = await rejection(createProduct(api, { name: "Pro plan" }));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe("Meter mtr_x not found");
	});

	it("refuses to put an answer that is not a product on the wire", async () => {
		const { api } = recorder(async () => ({ object: "list", data: [] }));

		for (const pending of [
			createProduct(api, { name: "Pro plan" }),
			updateProduct(api, PRODUCT_ID, { name: "Pro plan" }),
			deleteProduct(api, PRODUCT_ID),
		]) {
			expect((await rejection(pending)).code).toBe("write_failed");
		}
	});
});

describe("catalog price writes without an instance", () => {
	it("creates a standard price in one call and leaves `active` alone", async () => {
		const { api, calls, ops } = sequence({
			"prices.create": async () => sdkPrice,
		});

		const result = await createPrice(api, standardInput);

		expect(ops()).toEqual(["prices.create"]);
		expect(bodyOf(calls, "prices.create")).toMatchObject({
			product_id: PRODUCT_ID,
			unit_amount: 1_000,
			active: true,
		});
		expect(result).toEqual({
			price: {
				id: PRICE_ID,
				productId: PRODUCT_ID,
				unitAmount: 1_000,
				currency: "KES",
				type: "ONE_TIME",
				model: "FLAT",
				billingInterval: null,
				billingIntervalCount: null,
				active: true,
				archivedAt: null,
				isDefault: false,
				createdAt: new Date(1_700_000_000 * 1000).toISOString(),
			},
		});
	});

	it("creates a graduated price inactive, adds its tiers, then activates it", async () => {
		const { api, calls, ops } = sequence({
			"prices.create": async () => sdkTieredPrice,
			"prices.tiers.create": async () => ({ object: "list", data: [] }),
			"prices.update": async () => ({ ...sdkTieredPrice, active: true }),
		});

		const result = await createPrice(api, graduatedInput);

		expect(ops()).toEqual([
			"prices.create",
			"prices.tiers.create",
			"prices.update",
		]);
		expect(bodyOf(calls, "prices.create")).toMatchObject({ active: false });
		expect(bodyOf(calls, "prices.create")).not.toHaveProperty("tiers");
		expect(calls[1]?.context).toEqual({
			params: { price_id: PRICE_ID },
			body: {
				tiers: [
					{ up_to: 10, unit_amount: 100, flat_amount: 0 },
					{ up_to: null, unit_amount: 50, flat_amount: 0 },
				],
			},
		});
		expect(calls[2]?.context).toEqual({
			params: { id: PRICE_ID },
			body: { active: true },
		});
		expect(result).toMatchObject({
			price: { id: PRICE_ID, model: "TIERED", unitAmount: null, active: true },
		});
	});

	it("archives the new price when its tiers are refused, and says so with the tier error", async () => {
		const sentence =
			"The last tier must have up_to as null to represent the final/infinity tier";
		const { api, calls, ops } = sequence({
			"prices.create": async () => sdkTieredPrice,
			"prices.tiers.create": async () => {
				throw apiError(400, sentence);
			},
			"prices.archive": async () => ({
				id: PRICE_ID,
				object: "price",
				deleted: true,
			}),
		});

		const error = await rejection(createPrice(api, graduatedInput));

		expect(ops()).toEqual([
			"prices.create",
			"prices.tiers.create",
			"prices.archive",
		]);
		expect(calls[2]?.context).toEqual({ params: { id: PRICE_ID } });
		expect(error.code).toBe("invalid_input");
		// The price exists, archived: "nothing was saved" would be untrue.
		expect(error.message).toBe(
			"The last tier must have up_to as null to represent the final/infinity tier. The new price was archived, so nothing is live.",
		);
	});

	it("names the half-created price when the archive after a tier failure fails too", async () => {
		const { api } = sequence({
			"prices.create": async () => sdkTieredPrice,
			"prices.tiers.create": async () => {
				throw apiError(400, "Tier at index 0 has a negative amount");
			},
			"prices.archive": async () => {
				throw new Error("connection reset");
			},
		});

		const error = await rejection(createPrice(api, graduatedInput));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe(
			`Tier at index 0 has a negative amount. The half-created price ${PRICE_ID} could not be archived; archive it from its page.`,
		);
	});

	it("answers partial when the activation fails, naming the inactive price", async () => {
		const { api } = sequence({
			"prices.create": async () => sdkTieredPrice,
			"prices.tiers.create": async () => ({ object: "list", data: [] }),
			"prices.update": async () => {
				throw apiError(400, `Product '${PRODUCT_ID}' is not active`);
			},
		});

		expect(await createPrice(api, graduatedInput)).toEqual({
			partial: {
				priceId: PRICE_ID,
				failedStep: "activate",
				message: `Price ${PRICE_ID} was created but is still inactive: Product '${PRODUCT_ID}' is not active.`,
			},
		});
	});

	it("answers partial when the price cannot be made the default", async () => {
		const { api, ops } = sequence({
			"prices.create": async () => sdkPrice,
			"products.update": async () => {
				throw apiError(400, "default_price must be an active price.");
			},
		});

		const result = await createPrice(api, {
			...standardInput,
			makeDefault: true,
		});

		expect(ops()).toEqual(["prices.create", "products.update"]);
		expect(result).toEqual({
			partial: {
				priceId: PRICE_ID,
				failedStep: "make_default",
				message: `Price ${PRICE_ID} was created but isn't the default: default_price must be an active price.`,
			},
		});
	});

	it("marks the price default only once the product update succeeded", async () => {
		const { api, calls } = sequence({
			"prices.create": async () => sdkPrice,
			"products.update": async () => sdkProduct,
		});

		const result = await createPrice(api, {
			...standardInput,
			makeDefault: true,
		});

		expect(calls[1]?.context).toEqual({
			params: { id: PRODUCT_ID },
			body: { default_price: PRICE_ID },
		});
		expect(result).toMatchObject({ price: { id: PRICE_ID, isDefault: true } });
	});

	it("leaves a graduated price inactive when the caller asked for that", async () => {
		const { api, ops } = sequence({
			"prices.create": async () => sdkTieredPrice,
			"prices.tiers.create": async () => ({ object: "list", data: [] }),
		});

		const result = await createPrice(api, { ...graduatedInput, active: false });

		expect(ops()).toEqual(["prices.create", "prices.tiers.create"]);
		expect(result).toMatchObject({ price: { id: PRICE_ID, active: false } });
	});

	it("names the price, not a customer, when the id resolves to nothing", async () => {
		const sentence = `No price found with id: '${PRICE_ID}'`;
		const missing = async () => {
			throw apiError(404, sentence);
		};
		const { api } = sequence({
			"prices.update": missing,
			"prices.archive": missing,
		});

		for (const pending of [
			updatePrice(api, PRICE_ID, { active: false }, null),
			archivePrice(api, PRICE_ID),
		]) {
			const error = await rejection(pending);
			expect(error.code).toBe("unknown_price");
			expect(error.message).toBe(sentence);
		}
	});
});

describe("catalog discount writes without an instance", () => {
	it("creates a discount with the SDK's defaults filled in", async () => {
		const { api, calls } = discountRecorder(async () => sdkDiscount);

		const created = await createDiscount(api, discountInput, NOW);

		expect(calls).toEqual([
			{
				op: "create",
				context: {
					body: {
						...discountInput,
						max_uses_per_customer: 1,
						duration: "ONCE",
						applies_to_all_products: false,
						applies_to_all_prices: false,
						applies_to_all_customers: true,
						first_time_customer_only: false,
					},
				},
			},
		]);
		expect(created).toMatchObject({
			id: DISCOUNT_ID,
			code: "LAUNCH20",
			type: "PERCENTAGE",
			value: 20,
			state: "valid",
			createdAt: new Date(1_700_000_000 * 1000).toISOString(),
		});
	});

	it("refuses a percentage over 100 before the callable runs", async () => {
		const { api, calls } = discountRecorder(async () => sdkDiscount);

		const error = await rejection(
			createDiscount(api, { ...discountInput, value: 150 }, NOW),
		);

		expect(error.code).toBe("invalid_input");
		expect(error.message).toMatch(/between 1 and 100/);
		expect(calls).toEqual([]);
	});

	it("reports a taken code as the payload's fault, in the api's words", async () => {
		const sentence = "A discount with code 'LAUNCH20' already exists";
		const { api } = discountRecorder(async () => {
			throw apiError(409, sentence);
		});

		const error = await rejection(createDiscount(api, discountInput, NOW));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe(sentence);
	});

	it("reports a missing target on create as the payload's fault", async () => {
		// Nothing addresses the discount yet: a 404 is a product, price or
		// customer the payload named.
		const sentence = `Product '${PRODUCT_ID}' not found`;
		const { api } = discountRecorder(async () => {
			throw apiError(404, sentence);
		});

		const error = await rejection(createDiscount(api, discountInput, NOW));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe(sentence);
	});

	it("sends an update only the four fields the api lets a discount change", async () => {
		const { api, calls } = discountRecorder(async () => ({
			...sdkDiscount,
			active: false,
		}));

		const updated = await updateDiscount(
			api,
			DISCOUNT_ID,
			{
				name: "Launch week",
				description: null,
				active: false,
				metadata: { channel: "email" },
				code: "LAUNCH50",
				type: "FIXED_AMOUNT",
				value: 50,
				duration: "FOREVER",
			},
			NOW,
		);

		expect(calls).toEqual([
			{
				op: "update",
				context: {
					params: { id: DISCOUNT_ID },
					body: {
						name: "Launch week",
						description: null,
						active: false,
						metadata: { channel: "email" },
					},
				},
			},
		]);
		expect(updated).toMatchObject({ active: false, state: "inactive" });
	});

	it("refuses an update that changes nothing the api lets change", async () => {
		const { api, calls } = discountRecorder(async () => sdkDiscount);

		const error = await rejection(
			updateDiscount(api, DISCOUNT_ID, { code: "LAUNCH50" }, NOW),
		);

		expect(error.code).toBe("invalid_input");
		expect(calls).toEqual([]);
	});

	it("deletes through the callable and answers the trimmed wire shape", async () => {
		const { api, calls } = discountRecorder(async () => ({
			id: DISCOUNT_ID,
			object: "discount",
			deleted: true,
		}));

		expect(await deleteDiscount(api, DISCOUNT_ID)).toEqual({
			id: DISCOUNT_ID,
			deleted: true,
		});
		expect(calls).toEqual([
			{ op: "delete", context: { params: { id: DISCOUNT_ID } } },
		]);
	});

	it("names the discount, not a customer, when the id resolves to nothing", async () => {
		const sentence = `No discount found with id: '${DISCOUNT_ID}'`;
		const { api } = discountRecorder(async () => {
			throw apiError(404, sentence);
		});

		for (const pending of [
			updateDiscount(api, DISCOUNT_ID, { active: false }, NOW),
			deleteDiscount(api, DISCOUNT_ID),
		]) {
			const error = await rejection(pending);
			expect(error.code).toBe("unknown_discount");
			expect(error.message).toBe(sentence);
		}
	});

	it("refuses to put an answer that is not a discount on the wire", async () => {
		const { api } = discountRecorder(async () => ({
			object: "list",
			data: [],
		}));

		for (const pending of [
			createDiscount(api, discountInput, NOW),
			updateDiscount(api, DISCOUNT_ID, { active: false }, NOW),
			deleteDiscount(api, DISCOUNT_ID),
		]) {
			expect((await rejection(pending)).code).toBe("write_failed");
		}
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"catalog product writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		/**
		 * The app's own instance, booted as a user's would be: the cascade and
		 * the delete refusal asserted below are the SDK's, not the lane's.
		 */
		let senly: {
			$context: Promise<unknown>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};

		/** The columns hold the bare uuid, not the prefixed public id. */
		const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// The same two switches launchStudio sets before importing the
			// app module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches the members it needs
			// structurally, as the lane and the connector do.
			senly = createSenly({
				appName: "studio-catalog-writes-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-catalog-writes-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			await senly.$context;
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates a product that is evented and audited like an api write", async () => {
			const created = await createProduct(senly.$api, { name: "Starter" });

			expect(created).toMatchObject({
				id: expect.stringMatching(/^prod_[0-9a-f-]{36}$/i),
				name: "Starter",
				active: true,
				defaultPrice: null,
			});

			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(events.rows.map((row) => row.type)).toEqual(["product.created"]);

			const audit = await kit.pool.query<{ action: string }>(
				`select "action" from "audit_logs" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(audit.rows.map((row) => row.action)).toEqual(["CREATE"]);
		});

		it("archiving a product deactivates every price on it", async () => {
			const created = await createProduct(senly.$api, {
				name: "Growth",
				default_price_data: { unit_amount: 1_000, currency: "KES" },
			});
			await senly.$api.prices.create({
				body: { product_id: created.id, unit_amount: 2_000, currency: "KES" },
			});

			const before = await kit.pool.query<{ active: boolean }>(
				`select "active" from "prices" where "product_id" = $1`,
				[rowId(created.id)],
			);
			expect(before.rows.map((row) => row.active)).toEqual([true, true]);

			const archived = await setProductActive(senly.$api, created.id, false);
			expect(archived.active).toBe(false);

			const after = await kit.pool.query<{ active: boolean }>(
				`select "active" from "prices" where "product_id" = $1`,
				[rowId(created.id)],
			);
			expect(after.rows.map((row) => row.active)).toEqual([false, false]);
		});

		it("refuses to delete a product with a live price, then deletes it", async () => {
			const created = await createProduct(senly.$api, {
				name: "Scale",
				default_price_data: { unit_amount: 5_000, currency: "KES" },
			});
			const priceId = created.defaultPrice?.id;
			if (priceId === undefined) throw new Error("expected a default price");

			const refused = await rejection(deleteProduct(senly.$api, created.id));
			expect(refused.code).toBe("invalid_input");
			expect(refused.message).toBe(
				"Cannot delete a product with active prices. Deactivate all prices first.",
			);

			await senly.$api.prices.archive({ params: { id: priceId } });

			expect(await deleteProduct(senly.$api, created.id)).toEqual({
				id: created.id,
				deleted: true,
			});
		});

		it("runs the graduated sequence to an active price with its three tiers", async () => {
			const product = await createProduct(senly.$api, { name: "Metered" });

			const result = await createPrice(senly.$api, {
				product_id: product.id,
				currency: "KES",
				pricing_model: "TIERED",
				usage_aggregation: "SUM",
				tiers: [
					{ up_to: 100, unit_amount: 50 },
					{ up_to: 1_000, unit_amount: 40 },
					{ up_to: null, unit_amount: 30, flat_amount: 500 },
				],
			});
			if (!("price" in result)) {
				throw new Error(`expected a price, got ${JSON.stringify(result)}`);
			}
			expect(result.price).toMatchObject({
				productId: product.id,
				model: "TIERED",
				active: true,
				isDefault: false,
			});

			const row = await kit.pool.query<{ active: boolean }>(
				`select "active" from "prices" where "id" = $1`,
				[rowId(result.price.id)],
			);
			expect(row.rows).toEqual([{ active: true }]);

			const tiers = await kit.pool.query<{ up_to: number | null }>(
				`select "up_to" from "price_tiers" where "price_id" = $1`,
				[rowId(result.price.id)],
			);
			expect(tiers.rows).toHaveLength(3);

			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1`,
				[rowId(result.price.id)],
			);
			expect(events.rows.map((event) => event.type)).toEqual(
				expect.arrayContaining(["price.created", "price.updated"]),
			);
		});

		it("archives the price when the api refuses its tier table", async () => {
			const product = await createProduct(senly.$api, { name: "Refused" });

			const error = await rejection(
				createPrice(senly.$api, {
					product_id: product.id,
					currency: "KES",
					pricing_model: "TIERED",
					usage_aggregation: "SUM",
					tiers: [
						{ up_to: 100, unit_amount: 50 },
						{ up_to: 1_000, unit_amount: 40 },
					],
				}),
			);
			expect(error.code).toBe("invalid_input");
			expect(error.message).toMatch(/up_to as null/);

			const prices = await kit.pool.query<{
				active: boolean;
				archived_at: Date | null;
			}>(
				`select "active", "archived_at" from "prices" where "product_id" = $1`,
				[rowId(product.id)],
			);
			expect(prices.rows).toEqual([
				{ active: false, archived_at: expect.any(Date) },
			]);
		});

		it("archives a price once, then refuses the second archive", async () => {
			const product = await createProduct(senly.$api, { name: "Retired" });
			const result = await createPrice(senly.$api, {
				product_id: product.id,
				unit_amount: 2_500,
				currency: "KES",
			});
			if (!("price" in result)) {
				throw new Error(`expected a price, got ${JSON.stringify(result)}`);
			}

			expect(await archivePrice(senly.$api, result.price.id)).toEqual({
				id: result.price.id,
				archived: true,
			});

			const row = await kit.pool.query<{ archived_at: Date | null }>(
				`select "archived_at" from "prices" where "id" = $1`,
				[rowId(result.price.id)],
			);
			expect(row.rows).toEqual([{ archived_at: expect.any(Date) }]);

			const again = await rejection(archivePrice(senly.$api, result.price.id));
			expect(again.code).toBe("invalid_input");
			expect(again.message).toBe(
				`Price '${result.price.id}' is already archived`,
			);
		});

		it("creates a discount with its product targets, evented like an api write", async () => {
			const product = await createProduct(senly.$api, { name: "Workshop" });

			const created = await createDiscount(
				senly.$api,
				{
					code: "D3LAUNCH",
					type: "PERCENTAGE",
					value: 20,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					product_ids: [product.id],
				},
				new Date(),
			);
			expect(created).toMatchObject({
				id: expect.stringMatching(/^di_[0-9a-f-]{36}$/i),
				code: "D3LAUNCH",
				type: "PERCENTAGE",
				value: 20,
				state: "valid",
			});

			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(events.rows.map((row) => row.type)).toEqual(["discount.created"]);

			const targets = await kit.pool.query<{ product_id: string }>(
				`select "product_id" from "discount_products" where "discount_id" = $1`,
				[rowId(created.id)],
			);
			expect(targets.rows).toEqual([{ product_id: rowId(product.id) }]);
		});

		it("refuses a taken code and a missing product in the api's words", async () => {
			const draft = {
				code: "D3TAKEN",
				value: 500,
				minimum_amount: 0,
				maximum_discount_amount: 0,
			};
			await createDiscount(senly.$api, draft, new Date());

			const taken = await rejection(
				createDiscount(senly.$api, draft, new Date()),
			);
			expect(taken.code).toBe("invalid_input");
			expect(taken.message).toBe(
				"A discount with code 'D3TAKEN' already exists",
			);

			const missing = await rejection(
				createDiscount(
					senly.$api,
					{ ...draft, code: "D3MISSING", product_ids: [PRODUCT_ID] },
					new Date(),
				),
			);
			expect(missing.code).toBe("invalid_input");
			expect(missing.message).toBe(`Product '${PRODUCT_ID}' not found`);
		});

		it("switches a discount off, deletes it, then names it unknown", async () => {
			const product = await createProduct(senly.$api, { name: "Seasonal" });
			const created = await createDiscount(
				senly.$api,
				{
					code: "D3SEASON",
					value: 1_000,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					product_ids: [product.id],
				},
				new Date(),
			);

			const updated = await updateDiscount(
				senly.$api,
				created.id,
				{ name: "Season sale", active: false },
				new Date(),
			);
			expect(updated).toMatchObject({
				name: "Season sale",
				active: false,
				state: "inactive",
			});

			expect(await deleteDiscount(senly.$api, created.id)).toEqual({
				id: created.id,
				deleted: true,
			});
			const targets = await kit.pool.query(
				`select 1 from "discount_products" where "discount_id" = $1`,
				[rowId(created.id)],
			);
			expect(targets.rows).toEqual([]);

			const again = await rejection(deleteDiscount(senly.$api, created.id));
			expect(again.code).toBe("unknown_discount");
			expect(again.message).toBe(`No discount found with id: '${created.id}'`);
		});
	},
);
