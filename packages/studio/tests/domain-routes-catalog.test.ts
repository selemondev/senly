import { TaxBehavior } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type {
	DomainContext,
	DomainLane,
	DomainWriteCallables,
} from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import type { PriceCreateResult } from "../src/lanes/domain/contract";
import type {
	SdkDiscount,
	SdkPrice,
	SdkPriceFull,
	SdkProduct,
} from "../src/lanes/domain/read";

const PRODUCT_ID = "prod_00000000-0000-4000-8000-000000007000";
const PRICE_ID = "price_00000000-0000-4000-8000-000000007100";
const DISCOUNT_ID = "di_00000000-0000-4000-8000-000000007200";

type Recorded = { method: string; args: unknown[] };

const recordingLane = () => {
	const calls: Recorded[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]): Promise<never> => {
			calls.push({ method, args });
			// SAFETY: tests assert the route forwards the raw sentinel payload from this lane double.
			return Promise.resolve({ recorded: method } as never);
		};
	const partial: Partial<DomainLane> = {
		listProducts: record("listProducts"),
		getProduct: record("getProduct"),
		createProduct: record("createProduct"),
		updateProduct: record("updateProduct"),
		archiveProduct: record("archiveProduct"),
		unarchiveProduct: record("unarchiveProduct"),
		deleteProduct: record("deleteProduct"),
		listPrices: record("listPrices"),
		getPrice: record("getPrice"),
		createPrice: record("createPrice"),
		updatePrice: record("updatePrice"),
		archivePrice: record("archivePrice"),
		listMeters: record("listMeters"),
		listDiscounts: record("listDiscounts"),
		getDiscount: record("getDiscount"),
		createDiscount: record("createDiscount"),
		updateDiscount: record("updateDiscount"),
		deleteDiscount: record("deleteDiscount"),
	};
	// SAFETY: only the catalog routes under test are invoked on this recording double.
	const lane = partial as DomainLane;
	return { lane, calls };
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain catalog product routes", () => {
	it("resolves every product path and verb to its op and lane method", async () => {
		const body = { name: "Mug" };
		const cases: Array<{
			path: string;
			method: string;
			op: string;
			status: number;
			call: Recorded;
		}> = [
			{
				path: "/products",
				method: "GET",
				op: "products.list",
				status: 200,
				call: { method: "listProducts", args: [{ limit: 50 }] },
			},
			{
				path: `/products/${PRODUCT_ID}`,
				method: "GET",
				op: "products.get",
				status: 200,
				call: { method: "getProduct", args: [PRODUCT_ID] },
			},
			{
				path: "/products",
				method: "POST",
				op: "products.create",
				status: 201,
				call: { method: "createProduct", args: [body] },
			},
			{
				path: `/products/${PRODUCT_ID}`,
				method: "PUT",
				op: "products.update",
				status: 200,
				call: { method: "updateProduct", args: [PRODUCT_ID, body] },
			},
			{
				path: `/products/${PRODUCT_ID}/archive`,
				method: "POST",
				op: "products.archive",
				status: 200,
				call: { method: "archiveProduct", args: [PRODUCT_ID] },
			},
			{
				path: `/products/${PRODUCT_ID}/unarchive`,
				method: "POST",
				op: "products.update",
				status: 200,
				call: { method: "unarchiveProduct", args: [PRODUCT_ID] },
			},
			{
				path: `/products/${PRODUCT_ID}`,
				method: "DELETE",
				op: "products.delete",
				status: 200,
				call: { method: "deleteProduct", args: [PRODUCT_ID] },
			},
		];

		for (const { path, method, op, status, call } of cases) {
			const { lane, calls } = recordingLane();
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			expect(match.route.op, `${method} ${path}`).toBe(op);

			const result = await match.route.handle(url, body);

			expect(result, `${method} ${path}`).toEqual({
				status,
				body: { recorded: call.method },
			});
			expect(calls, `${method} ${path}`).toEqual([call]);
		}
	});

	it("answers a verb the product path lacks with its allow list", () => {
		const routes = domainRoutes(recordingLane().lane);
		const match = matchDomainRoute(
			routes,
			domainUrl(`/products/${PRODUCT_ID}`),
			"PATCH",
		);
		if (match.ok || match.reason !== "method_not_allowed") {
			throw new Error("expected PATCH on a product to be a 405");
		}
		expect([...match.allow].sort()).toEqual(["DELETE", "GET", "PUT"]);

		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/products/${PRODUCT_ID}/archive`),
				"GET",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["POST"] });
	});

	it("answers an unknown product action as an unknown route", () => {
		const routes = domainRoutes(recordingLane().lane);
		for (const path of [
			`/products/${PRODUCT_ID}/nope`,
			`/products/${PRODUCT_ID}/archive/extra`,
		]) {
			expect(matchDomainRoute(routes, domainUrl(path), "POST"), path).toEqual({
				ok: false,
				reason: "unknown_route",
			});
		}
	});

	it("passes the list's own query through, and refuses a bad one first", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const list = (query: string) => {
			const url = domainUrl(`/products?${query}`);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error("expected the product list to match");
			return match.route.handle(url);
		};

		expect(await list("active=false&search=mug")).toMatchObject({
			status: 200,
		});
		expect(calls).toEqual([
			{
				method: "listProducts",
				args: [{ limit: 50, active: false, search: "mug" }],
			},
		]);

		const refused = await list("starting_after=cus_1");
		expect(refused.status).toBe(400);
		expect(refused.body).toMatchObject({ code: "invalid_query" });
		expect(calls).toHaveLength(1);
	});
});

describe("studio domain catalog price and meter routes", () => {
	it("resolves every price and meter path and verb to its op and lane method", async () => {
		const body = { active: false };
		const cases: Array<{
			path: string;
			method: string;
			op: string;
			status: number;
			call: Recorded;
		}> = [
			{
				path: "/prices",
				method: "GET",
				op: "prices.list",
				status: 200,
				call: { method: "listPrices", args: [{ limit: 50 }] },
			},
			{
				path: `/prices/${PRICE_ID}`,
				method: "GET",
				op: "prices.get",
				status: 200,
				call: { method: "getPrice", args: [PRICE_ID] },
			},
			{
				path: "/prices",
				method: "POST",
				op: "prices.create",
				status: 201,
				call: { method: "createPrice", args: [body] },
			},
			{
				path: `/prices/${PRICE_ID}`,
				method: "PUT",
				op: "prices.update",
				status: 200,
				call: { method: "updatePrice", args: [PRICE_ID, body] },
			},
			{
				path: `/prices/${PRICE_ID}/archive`,
				method: "POST",
				op: "prices.archive",
				status: 200,
				call: { method: "archivePrice", args: [PRICE_ID] },
			},
			{
				path: "/meters",
				method: "GET",
				op: "meters.list",
				status: 200,
				call: { method: "listMeters", args: [{ limit: 50 }] },
			},
		];

		for (const { path, method, op, status, call } of cases) {
			const { lane, calls } = recordingLane();
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			expect(match.route.op, `${method} ${path}`).toBe(op);

			const result = await match.route.handle(url, body);

			expect(result, `${method} ${path}`).toEqual({
				status,
				body: { recorded: call.method },
			});
			expect(calls, `${method} ${path}`).toEqual([call]);
		}
	});

	it("answers a partly made price with 201 too: the price exists", async () => {
		const partial: PriceCreateResult = {
			partial: {
				priceId: PRICE_ID,
				failedStep: "make_default",
				message: "the price exists but is not its product's default",
			},
		};
		const partialLane: Partial<DomainLane> = {
			createPrice: () => Promise.resolve(partial),
		};
		// SAFETY: only POST /prices (createPrice) is invoked in this test.
		const lane = partialLane as DomainLane;
		const url = domainUrl("/prices");
		const match = matchDomainRoute(domainRoutes(lane), url, "POST");
		if (!match.ok) throw new Error("expected the price create to match");

		expect(await match.route.handle(url, {})).toEqual({
			status: 201,
			body: partial,
		});
	});

	it("answers a verb a price path lacks with its allow list", () => {
		const routes = domainRoutes(recordingLane().lane);
		expect(
			matchDomainRoute(routes, domainUrl(`/prices/${PRICE_ID}`), "DELETE"),
		).toEqual({
			ok: false,
			reason: "method_not_allowed",
			allow: ["GET", "PUT"],
		});
		expect(
			matchDomainRoute(routes, domainUrl(`/prices/${PRICE_ID}/archive`), "GET"),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["POST"] });
	});

	it("answers an unknown price action as an unknown route", () => {
		const routes = domainRoutes(recordingLane().lane);
		for (const path of [
			`/prices/${PRICE_ID}/unarchive`,
			`/prices/${PRICE_ID}/archive/extra`,
		]) {
			expect(matchDomainRoute(routes, domainUrl(path), "POST"), path).toEqual({
				ok: false,
				reason: "unknown_route",
			});
		}
	});

	it("passes the price list's own query through, and refuses a bad one first", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const list = (query: string) => {
			const url = domainUrl(`/prices?${query}`);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error("expected the price list to match");
			return match.route.handle(url);
		};

		expect(
			await list(`product=${PRODUCT_ID}&status=archived&model=TIERED`),
		).toMatchObject({ status: 200 });
		expect(calls).toEqual([
			{
				method: "listPrices",
				args: [
					{
						limit: 50,
						product: PRODUCT_ID,
						status: ["archived"],
						model: ["TIERED"],
					},
				],
			},
		]);

		const refused = await list("status=retired");
		expect(refused.status).toBe(400);
		expect(refused.body).toMatchObject({ code: "invalid_query" });
		expect(calls).toHaveLength(1);
	});
});

describe("studio domain price update", () => {
	const OTHER_PRICE_ID = "price_00000000-0000-4000-8000-000000007101";

	const sdkPrice = (id: string): SdkPriceFull => ({
		id,
		product_id: PRODUCT_ID,
		unit_amount: 1200,
		currency: "usd",
		type: "RECURRING",
		pricing_model: "FLAT",
		billing_interval: "MONTH",
		billing_interval_count: 1,
		active: false,
		archived_at: null,
		created_at: 1_700_000_000,
		meter_id: null,
		trial_period_days: null,
		tax_behavior: TaxBehavior.EXCLUSIVE,
		usage_aggregation: null,
		transform_quantity: { divide_by: null, round: null },
		metadata: null,
		updated_at: null,
	});

	const sdkProduct = (defaultPrice: SdkPrice | null): SdkProduct => ({
		id: PRODUCT_ID,
		name: "Mug",
		description: null,
		type: null,
		images: [],
		active: true,
		metadata: null,
		marketing_features: null,
		package_dimensions: null,
		shippable: false,
		url: null,
		default_price: defaultPrice,
		created_at: 1_700_000_000,
		updated_at: null,
	});

	const laneOver = (world: {
		price: SdkPriceFull | null;
		product: SdkProduct | null;
	}) => {
		const reads: unknown[][] = [];
		const writes: unknown[] = [];
		const unexpected = async (): Promise<never> => {
			throw new Error("no such write under test here");
		};
		const api: DomainWriteCallables = {
			customers: { create: unexpected, update: unexpected, delete: unexpected },
			webhookDeliveries: { replay: unexpected },
			products: {
				create: unexpected,
				update: unexpected,
				delete: unexpected,
				benefits: { attach: unexpected, detach: unexpected },
			},
			prices: {
				create: unexpected,
				update: async (context) => {
					writes.push(context);
					return { ...sdkPrice(PRICE_ID), active: true };
				},
				archive: unexpected,
				tiers: { create: unexpected },
			},
			discounts: { create: unexpected, update: unexpected, delete: unexpected },
			invoices: {
				create: unexpected,
				update: unexpected,
				finalize: unexpected,
				void: unexpected,
				markUncollectible: unexpected,
			},
			invoiceItems: {
				create: unexpected,
				retrieve: unexpected,
				update: unexpected,
				delete: unexpected,
			},
			subscriptions: {
				update: unexpected,
				cancel: unexpected,
				pause: unexpected,
				resume: unexpected,
			},
			checkout: { sessions: { create: unexpected, expire: unexpected } },
			meters: { create: unexpected, update: unexpected, usage: unexpected },
			meterEvents: { create: unexpected },
			paymentMethods: {
				create: unexpected,
				update: unexpected,
				attach: unexpected,
				detach: unexpected,
				delete: unexpected,
			},
			benefits: { create: unexpected, update: unexpected, delete: unexpected },
		};
		const internalAdapter: Partial<DomainContext["internalAdapter"]> = {
			findPriceById: async (...args: unknown[]) => {
				reads.push(["findPriceById", ...args]);
				return world.price;
			},
			findProductById: async (...args: unknown[]) => {
				reads.push(["findProductById", ...args]);
				return world.product;
			},
		};
		// SAFETY: price update only reads findPriceById and findProductById from internalAdapter.
		const partialCtx: Partial<DomainContext> = {
			internalAdapter: internalAdapter as DomainContext["internalAdapter"],
		};
		// SAFETY: price update only reads internalAdapter from DomainContext.
		const ctx = partialCtx as DomainContext;
		const lane = createDomainLane({ ctxPromise: Promise.resolve(ctx), api });
		const update = (id: string, body: { active: boolean | string }) => {
			const url = domainUrl(`/prices/${id}`);
			const match = matchDomainRoute(domainRoutes(lane), url, "PUT");
			if (!match.ok) throw new Error("expected the price update to match");
			return match.route.handle(url, body);
		};
		return { update, reads, writes };
	};

	it("marks the answer default when the price's product points at it", async () => {
		const price = sdkPrice(PRICE_ID);
		const { update, reads, writes } = laneOver({
			price,
			product: sdkProduct(price),
		});

		const result = await update(PRICE_ID, { active: true });

		expect(result).toMatchObject({
			status: 200,
			body: { id: PRICE_ID, active: true, isDefault: true },
		});
		expect(reads).toEqual([
			[
				"findPriceById",
				PRICE_ID.slice("price_".length),
				{ includeArchived: true },
			],
			["findProductById", PRODUCT_ID.slice("prod_".length)],
		]);
		expect(writes).toEqual([
			{ params: { id: PRICE_ID }, body: { active: true } },
		]);
	});

	it("marks it not default when the product defaults to another price or is gone", async () => {
		for (const product of [sdkProduct(sdkPrice(OTHER_PRICE_ID)), null]) {
			const { update } = laneOver({ price: sdkPrice(PRICE_ID), product });
			expect(await update(PRICE_ID, { active: true })).toMatchObject({
				status: 200,
				body: { id: PRICE_ID, isDefault: false },
			});
		}
	});

	it("answers an unknown or malformed price id as unknown_price, writing nothing", async () => {
		for (const id of [PRICE_ID, "prod_not-a-price"]) {
			const { update, writes } = laneOver({ price: null, product: null });
			const result = await update(id, { active: true });
			expect(result.status, id).toBe(404);
			expect(result.body, id).toMatchObject({ code: "unknown_price" });
			expect(writes, id).toHaveLength(0);
		}
	});

	it("refuses a bad patch as invalid_input before reading, whether the price exists or not", async () => {
		for (const price of [sdkPrice(PRICE_ID), null]) {
			const { update, reads, writes } = laneOver({
				price,
				product: price === null ? null : sdkProduct(price),
			});
			const result = await update(PRICE_ID, { active: "yes" });
			const label = price === null ? "unknown price" : "existing price";
			expect(result.status, label).toBe(400);
			expect(result.body, label).toMatchObject({
				code: "invalid_input",
				message: expect.stringMatching(/^active: /),
			});
			expect(reads, label).toHaveLength(0);
			expect(writes, label).toHaveLength(0);
		}
	});
});

describe("studio domain catalog discount routes", () => {
	it("resolves every discount path and verb to its op and lane method", async () => {
		const body = { active: false };
		const cases: Array<{
			path: string;
			method: string;
			op: string;
			status: number;
			call: Recorded;
		}> = [
			{
				path: "/discounts",
				method: "GET",
				op: "discounts.list",
				status: 200,
				call: { method: "listDiscounts", args: [{ limit: 50 }] },
			},
			{
				path: `/discounts/${DISCOUNT_ID}`,
				method: "GET",
				op: "discounts.get",
				status: 200,
				call: { method: "getDiscount", args: [DISCOUNT_ID] },
			},
			{
				path: "/discounts",
				method: "POST",
				op: "discounts.create",
				status: 201,
				call: { method: "createDiscount", args: [body] },
			},
			{
				path: `/discounts/${DISCOUNT_ID}`,
				method: "PUT",
				op: "discounts.update",
				status: 200,
				call: { method: "updateDiscount", args: [DISCOUNT_ID, body] },
			},
			{
				path: `/discounts/${DISCOUNT_ID}`,
				method: "DELETE",
				op: "discounts.delete",
				status: 200,
				call: { method: "deleteDiscount", args: [DISCOUNT_ID] },
			},
		];

		for (const { path, method, op, status, call } of cases) {
			const { lane, calls } = recordingLane();
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			expect(match.route.op, `${method} ${path}`).toBe(op);

			const result = await match.route.handle(url, body);

			expect(result, `${method} ${path}`).toEqual({
				status,
				body: { recorded: call.method },
			});
			expect(calls, `${method} ${path}`).toEqual([call]);
		}
	});

	it("answers a verb a discount path lacks with its allow list", () => {
		const routes = domainRoutes(recordingLane().lane);
		const detail = matchDomainRoute(
			routes,
			domainUrl(`/discounts/${DISCOUNT_ID}`),
			"PATCH",
		);
		if (detail.ok || detail.reason !== "method_not_allowed") {
			throw new Error("expected PATCH on a discount to be a 405");
		}
		expect([...detail.allow].sort()).toEqual(["DELETE", "GET", "PUT"]);
		expect(matchDomainRoute(routes, domainUrl("/discounts"), "DELETE")).toEqual(
			{ ok: false, reason: "method_not_allowed", allow: ["GET", "POST"] },
		);
	});

	it("answers a discount action as an unknown route: discounts have none", () => {
		const routes = domainRoutes(recordingLane().lane);
		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/discounts/${DISCOUNT_ID}/archive`),
				"POST",
			),
		).toEqual({ ok: false, reason: "unknown_route" });
		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/discounts/${DISCOUNT_ID}/redemptions`),
				"POST",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["GET"] });
	});

	it("passes the discount list's own query through, and refuses a bad one first", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const list = (query: string) => {
			const url = domainUrl(`/discounts?${query}`);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error("expected the discount list to match");
			return match.route.handle(url);
		};

		expect(
			await list(`code=LAUNCH&active=true&starting_after=${DISCOUNT_ID}`),
		).toMatchObject({ status: 200 });
		expect(calls).toEqual([
			{
				method: "listDiscounts",
				args: [
					{
						limit: 50,
						code: "LAUNCH",
						active: true,
						startingAfter: DISCOUNT_ID,
					},
				],
			},
		]);

		const refused = await list(`starting_after=${PRICE_ID}`);
		expect(refused.status).toBe(400);
		expect(refused.body).toMatchObject({ code: "invalid_query" });
		expect(calls).toHaveLength(1);
	});
});

describe("studio domain discount state on the lane's clock", () => {
	const EXPIRES_AT = 4_000_000_000;
	const LATER = new Date((EXPIRES_AT + 1) * 1000);

	const sdkDiscount: SdkDiscount = {
		id: DISCOUNT_ID,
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
		expires_at: EXPIRES_AT,
		applies_to_all_products: true,
		applies_to_all_prices: true,
		applies_to_all_customers: true,
		first_time_customer_only: false,
		active: true,
		metadata: {},
		created_at: 1_700_000_000,
		updated_at: null,
	};

	const laneAt = () => {
		const unexpected = async (): Promise<never> => {
			throw new Error("no such write under test here");
		};
		const empty = async () => ({ data: [], has_more: false });
		const none = async () => [];
		const api: DomainWriteCallables = {
			customers: { create: unexpected, update: unexpected, delete: unexpected },
			webhookDeliveries: { replay: unexpected },
			products: {
				create: unexpected,
				update: unexpected,
				delete: unexpected,
				benefits: { attach: unexpected, detach: unexpected },
			},
			prices: {
				create: unexpected,
				update: unexpected,
				archive: unexpected,
				tiers: { create: unexpected },
			},
			discounts: {
				create: async () => sdkDiscount,
				update: async () => sdkDiscount,
				delete: unexpected,
			},
			invoices: {
				create: unexpected,
				update: unexpected,
				finalize: unexpected,
				void: unexpected,
				markUncollectible: unexpected,
			},
			invoiceItems: {
				create: unexpected,
				retrieve: unexpected,
				update: unexpected,
				delete: unexpected,
			},
			subscriptions: {
				update: unexpected,
				cancel: unexpected,
				pause: unexpected,
				resume: unexpected,
			},
			checkout: { sessions: { create: unexpected, expire: unexpected } },
			meters: { create: unexpected, update: unexpected, usage: unexpected },
			meterEvents: { create: unexpected },
			paymentMethods: {
				create: unexpected,
				update: unexpected,
				attach: unexpected,
				detach: unexpected,
				delete: unexpected,
			},
			benefits: { create: unexpected, update: unexpected, delete: unexpected },
		};
		const adapter: Partial<DomainContext["adapter"]> = {
			findMany: async () => [],
		};
		const internalAdapter: Partial<DomainContext["internalAdapter"]> = {
			listDiscounts: async () => ({ data: [sdkDiscount], has_more: false }),
			findDiscountById: async () => sdkDiscount,
			findDiscountProductIds: none,
			findDiscountPriceIds: none,
			findDiscountCustomerIds: none,
			listDiscountRedemptions: empty,
			listEvents: empty,
		};
		// SAFETY: discount reads only access findMany on adapter and the stubbed discount methods on internalAdapter.
		const partialCtx: Partial<DomainContext> = {
			adapter: adapter as DomainContext["adapter"],
			internalAdapter: internalAdapter as DomainContext["internalAdapter"],
		};
		// SAFETY: discount reads only access adapter and internalAdapter on DomainContext.
		const ctx = partialCtx as DomainContext;
		const lane = createDomainLane({
			ctxPromise: Promise.resolve(ctx),
			api,
			now: () => LATER,
		});
		return async (
			method: string,
			path: string,
			body?: Record<string, string | number>,
		) => {
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			return match.route.handle(url, body);
		};
	};

	it("decides every discount answer's state on the injected clock", async () => {
		const request = laneAt();

		expect(await request("GET", "/discounts")).toMatchObject({
			status: 200,
			body: { data: [{ id: DISCOUNT_ID, state: "expired" }] },
		});
		expect(await request("GET", `/discounts/${DISCOUNT_ID}`)).toMatchObject({
			status: 200,
			body: { discount: { id: DISCOUNT_ID, state: "expired" } },
		});
		expect(
			await request("POST", "/discounts", {
				code: "LAUNCH20",
				type: "PERCENTAGE",
				percent_off: 20,
				minimum_amount: 0,
				maximum_discount_amount: 0,
			}),
		).toMatchObject({
			status: 201,
			body: { id: DISCOUNT_ID, state: "expired" },
		});
		expect(
			await request("PUT", `/discounts/${DISCOUNT_ID}`, { name: "Later" }),
		).toMatchObject({
			status: 200,
			body: { id: DISCOUNT_ID, state: "expired" },
		});
	});
});
