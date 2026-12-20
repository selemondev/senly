import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toCheckoutSessionDomainError,
} from "../src/lanes/domain/errors";
import {
	readCheckoutSessionDetail,
	readCheckoutSessions,
	readPaymentLinks,
	toCheckoutSessionSummary,
} from "../src/lanes/domain/read";
import type {
	CheckoutPrice,
	DomainContext,
	SdkCheckoutSession,
} from "../src/lanes/domain/read";

const CREATED = 1_700_000_000;
const NOW = new Date((CREATED + 3_600) * 1000);
const PRICE_A = "price_0199a0a0-0000-7000-8000-00000000000a";
const PRICE_B = "price_0199a0a0-0000-7000-8000-00000000000b";
const session: SdkCheckoutSession = {
	id: "cs_0199a0a0-0000-7000-8000-000000000001",
	mode: "PAYMENT",
	customer_id: "cus_0199a0a0-0000-7000-8000-000000000002",
	customer_email: "ada@example.com",
	status: "OPEN",
	url: "https://pay.example.co.ke/checkout/cs_pub_abc",
	success_url: "/checkout/success",
	cancel_url: "/checkout/cancel",
	payment_intent_id: null,
	subscription_id: null,
	line_items: [
		{ id: 1, price_id: PRICE_A, quantity: 2, created_at: CREATED },
		{ id: 2, price_id: PRICE_B, quantity: 1, created_at: CREATED },
	],
	expires_at: CREATED + 7_200,
	completed_at: null,
	metadata: {},
	created_at: CREATED,
};
const prices = new Map<string, CheckoutPrice>([
	[
		PRICE_A,
		{
			productId: "prod_a",
			productName: "Setup",
			unitAmount: 1_500,
			currency: "KES",
		},
	],
	[
		PRICE_B,
		{
			productId: "prod_b",
			productName: "Onboarding",
			unitAmount: 4_000,
			currency: "KES",
		},
	],
]);
const at = (seconds: number) => new Date(seconds * 1000);

describe("toCheckoutSessionSummary", () => {
	it("totals unit amount times quantity and turns seconds into ISO strings", () => {
		expect(
			toCheckoutSessionSummary(session, "Ada Lovelace", prices, NOW),
		).toEqual({
			id: session.id,
			customerId: session.customer_id,
			customerName: "Ada Lovelace",
			customerEmail: "ada@example.com",
			mode: "PAYMENT",
			status: "OPEN",
			pastExpiry: false,
			amount: 7_000,
			currency: "KES",
			itemCount: 2,
			linkUrl: "https://pay.example.co.ke/checkout/cs_pub_abc",
			paymentIntentId: null,
			subscriptionId: null,
			expiresAt: "2023-11-15T00:13:20.000Z",
			completedAt: null,
			createdAt: "2023-11-14T22:13:20.000Z",
			paymentLinkId: null,
			metadata: {},
			items: [
				{ productName: "Setup", quantity: 2 },
				{ productName: "Onboarding", quantity: 1 },
			],
		});
	});

	it("excludes metered usage from the amount charged at checkout", () => {
		const mixed = new Map(prices);
		mixed.set(PRICE_B, { ...prices.get(PRICE_B)!, type: "METERED" });
		expect(
			toCheckoutSessionSummary(
				{ ...session, mode: "SUBSCRIPTION" },
				null,
				mixed,
				NOW,
			),
		).toMatchObject({ amount: 3_000, currency: "KES", itemCount: 2 });
	});

	it("marks an open session past its expiry by the lane's clock, and never a closed one", () => {
		expect(
			toCheckoutSessionSummary(session, null, prices, at(CREATED + 7_200))
				.pastExpiry,
		).toBe(false);
		expect(
			toCheckoutSessionSummary(session, null, prices, at(CREATED + 7_201))
				.pastExpiry,
		).toBe(true);
		for (const status of ["EXPIRED", "COMPLETE"]) {
			expect(
				toCheckoutSessionSummary(
					{ ...session, status },
					null,
					prices,
					at(CREATED + 7_201),
				).pastExpiry,
				status,
			).toBe(false);
		}
	});
});

describe("readCheckoutSessions", () => {
	it("keeps the selected currency only when every metered volume tier supports it", async () => {
		const productId = "0199a0a0-0000-7000-8000-00000000000c";
		const meterId = PRICE_B.slice(6);
		const checkout = { ...session, mode: "SUBSCRIPTION", currency: "USD" };
		const rows = [
			{
				id: PRICE_A.slice(6),
				product_id: productId,
				type: "RECURRING",
				model: "FLAT",
				unit_amount: 625,
				currency: "USD",
			},
			{
				id: meterId,
				product_id: productId,
				type: "METERED",
				model: "VOLUME",
				unit_amount: 0,
				currency: "KES",
			},
		];
		const options = [
			{ price_tier_id: 1, currency: "USD" },
			{ price_tier_id: 2, currency: "USD" },
		];
		const summary = async (available = rows, tierOptions = options) => {
			// SAFETY: the checkout reader only needs the listed price, tier and customer queries.
			const ctx: DomainContext = {
				adapter: {
					findMany: async ({ model }: { model: string }) => {
						switch (model) {
							case "products":
								return [{ id: productId, name: "API" }];
							case "prices":
								return available;
							case "price_tiers":
								return [
									{ id: 1, price_id: meterId },
									{ id: 2, price_id: meterId },
								];
							case "price_tier_currency_options":
								return tierOptions;
							default:
								return [];
						}
					},
				},
				internalAdapter: {
					listCheckoutSessions: async () => ({
						data: [checkout],
						has_more: false,
					}),
					findCustomersByIds: async () => [],
				},
			} as never;
			return (await readCheckoutSessions(ctx, { limit: 1 }, NOW)).data[0];
		};
		expect(await summary()).toMatchObject({ currency: "USD", amount: 1_250 });
		expect((await summary(rows, options.slice(0, 1)))?.currency).toBeNull();
		expect((await summary(rows.slice(1)))?.currency).toBeNull();
		const foreign = rows.map((row) => ({ ...row, currency: "KES" }));
		expect((await summary(foreign))?.currency).toBeNull();
	});

	it("reads archived prices once and honors a trial unless the session overrides it with zero", async () => {
		const priceReads: unknown[] = [];
		const priceRow = (id: string, amount: number) => ({
			id,
			product_id: "0199a0a0-0000-7000-8000-00000000000c",
			unit_amount: amount,
			currency: "KES",
			type: "RECURRING",
			trial_period_days: id === PRICE_B.slice(6) ? 14 : null,
			model: "FLAT",
			billing_interval: null,
			billing_interval_count: null,
			active: false,
			archived_at: new Date(),
			created_at: new Date(),
		});
		// SAFETY: partial DomainContext test double implementing only the adapter and internalAdapter methods called by checkout session reads.
		const ctx: DomainContext = {
			adapter: {
				findMany: async (query: {
					model: string;
					where: Array<{ value: unknown }>;
				}) => {
					if (query.model !== "prices")
						return [
							{ id: "0199a0a0-0000-7000-8000-00000000000c", name: "Setup" },
						];
					priceReads.push(query.where[0]?.value);
					return [
						priceRow(PRICE_A.slice(6), 1_500),
						priceRow(PRICE_B.slice(6), 4_000),
					];
				},
			},
			internalAdapter: {
				listCheckoutSessions: async () => ({
					data: [
						{ ...session, mode: "SUBSCRIPTION" },
						{
							...session,
							id: "cs_0199a0a0-0000-7000-8000-000000000003",
							mode: "SUBSCRIPTION",
							trial_period_days: 0,
							line_items: [session.line_items[1]],
						},
					],
					has_more: true,
				}),
				findCustomersByIds: async () => [],
			},
		} as never;
		const page = await readCheckoutSessions(ctx, { limit: 2 }, NOW);
		expect(priceReads).toEqual([[PRICE_A.slice(6), PRICE_B.slice(6)]]);
		expect(page.data.map((row) => [row.amount, row.itemCount])).toEqual([
			[0, 2],
			[4_000, 1],
		]);
		expect(page.hasMore).toBe(true);
	});
});

describe("readCheckoutSessionDetail", () => {
	it("pages through every line, newest first from the finder, and answers them in id order", async () => {
		const line = (id: number, priceId: string) => ({
			id,
			price_id: priceId,
			quantity: 1,
			created_at: CREATED,
		});
		const cursors: unknown[] = [];
		// SAFETY: partial DomainContext test double implementing only the adapter and internalAdapter methods called by checkout session reads.
		const ctx: DomainContext = {
			adapter: {
				findMany: async (query: { model: string }) =>
					query.model === "prices"
						? [
								{
									id: PRICE_A.slice(6),
									product_id: "0199a0a0-0000-7000-8000-00000000000c",
									unit_amount: 1_500,
									currency: "KES",
								},
								{
									id: PRICE_B.slice(6),
									product_id: "0199a0a0-0000-7000-8000-00000000000c",
									unit_amount: 4_000,
									currency: "KES",
								},
							]
						: [{ id: "0199a0a0-0000-7000-8000-00000000000c", name: "Setup" }],
			},
			internalAdapter: {
				findCheckoutSessionById: async () => ({ ...session, line_items: [] }),
				findCheckoutSessionLineItemsBySession: async (
					_sessionId: string,
					_limit?: number,
					startingAfter?: number,
				) => {
					cursors.push(startingAfter);
					return startingAfter === undefined
						? {
								data: [line(3, PRICE_B), line(2, PRICE_B)],
								has_more: true,
							}
						: { data: [line(1, PRICE_A)], has_more: false };
				},
				findCustomersByIds: async () => [],
				listEvents: async () => ({ data: [], has_more: false }),
			},
		} as never;

		const detail = await readCheckoutSessionDetail(ctx, session.id, NOW);

		expect(cursors).toEqual([undefined, 2]);
		expect(detail.lineItems.map((item) => item.priceId)).toEqual([
			PRICE_A,
			PRICE_B,
			PRICE_B,
		]);
		expect(detail.session).toMatchObject({
			amount: 9_500,
			itemCount: 3,
			currency: "KES",
		});
	});

	it("answers totals and invoice from the session's invoice, the resolved redirect URLs, the raw row and the test clock", async () => {
		const clockId = "0199a0a0-0000-7000-8000-0000000000c1";
		const invoiceId = "0199a0a0-0000-7000-8000-0000000000d1";
		const subscriptionSession: SdkCheckoutSession = {
			...session,
			mode: "SUBSCRIPTION",
			subscription_id: "sub_0199a0a0-0000-7000-8000-0000000000e1",
			discount_id: "0199a0a0-0000-7000-8000-0000000000f1",
			line_items: [
				{ id: 1, price_id: PRICE_A, quantity: 2, created_at: CREATED },
			],
		};
		const lookups: Array<{ model: string; where?: unknown }> = [];
		// SAFETY: partial DomainContext test double implementing only the adapter and internalAdapter methods called by checkout session reads.
		const ctx: DomainContext = {
			adapter: {
				findMany: async (query: { model: string; where?: unknown }) => {
					lookups.push(query);
					switch (query.model) {
						case "prices":
							return [
								{
									id: PRICE_A.slice(6),
									product_id: "0199a0a0-0000-7000-8000-00000000000c",
									unit_amount: 1_500,
									currency: "KES",
								},
							];
						case "checkout_sessions":
							return [{ id: session.id.slice(3), test_clock_id: clockId }];
						case "invoices":
							return [{ id: invoiceId }];
						case "test_clocks":
							return [{ id: clockId, name: "Renewal drill" }];
						default:
							return [
								{ id: "0199a0a0-0000-7000-8000-00000000000c", name: "Setup" },
							];
					}
				},
			},
			internalAdapter: {
				findCheckoutSessionById: async () => ({
					...subscriptionSession,
					line_items: [],
				}),
				findCheckoutSessionLineItemsBySession: async () => ({
					data: subscriptionSession.line_items,
					has_more: false,
				}),
				findCustomersByIds: async () => [],
				listEvents: async () => ({ data: [], has_more: false }),
				findDiscountById: async () => ({ code: "WELCOME10" }),
				findInvoiceById: async () => ({
					id: `in_${invoiceId}`,
					number: "INV-0001",
					status: "PAID",
					currency: "KES",
					subtotal: 3_000,
					discount: 300,
					tax: 0,
					total: 2_700,
				}),
			},
		} as never;

		const detail = await readCheckoutSessionDetail(ctx, session.id, NOW);

		expect(detail.invoice).toEqual({
			id: `in_${invoiceId}`,
			number: "INV-0001",
			status: "PAID",
		});
		expect(detail.totals).toEqual({
			subtotal: 3_000,
			discount: 300,
			tax: 0,
			total: 2_700,
			currency: "KES",
			fromInvoice: true,
		});
		expect(detail.successUrl).toBe(
			"https://pay.example.co.ke/checkout/success",
		);
		expect(detail.cancelUrl).toBe("https://pay.example.co.ke/checkout/cancel");
		expect(detail.testClock).toEqual({
			id: `clock_${clockId}`,
			name: "Renewal drill",
		});
		expect(detail.raw).toEqual({
			id: session.id.slice(3),
			test_clock_id: clockId,
		});
		expect(
			lookups.find((lookup) => lookup.model === "invoices")?.where,
		).toEqual([
			{
				field: "subscription_id",
				value: "0199a0a0-0000-7000-8000-0000000000e1",
			},
		]);

		subscriptionSession.trial_period_days = 14;
		const trial = await readCheckoutSessionDetail(ctx, session.id, NOW);
		expect(trial).toMatchObject({
			invoice: null,
			session: { amount: 0, currency: "KES" },
			lineItems: [{ unitAmount: 1_500, amount: 0 }],
			totals: { subtotal: 0, total: 0, fromInvoice: false, currency: "KES" },
		});
	});

	it("shows the subtotal alone when no invoice exists, and no resolved URL without a link", async () => {
		// SAFETY: partial DomainContext test double implementing only the adapter and internalAdapter methods called by checkout session reads.
		const ctx: DomainContext = {
			adapter: {
				findMany: async (query: { model: string }) =>
					query.model === "prices"
						? [
								{
									id: PRICE_A.slice(6),
									product_id: "0199a0a0-0000-7000-8000-00000000000c",
									unit_amount: 1_500,
									currency: "KES",
								},
							]
						: query.model === "checkout_sessions"
							? []
							: [{ id: "0199a0a0-0000-7000-8000-00000000000c", name: "Setup" }],
			},
			internalAdapter: {
				findCheckoutSessionById: async () => ({
					...session,
					url: null,
					line_items: [],
				}),
				findCheckoutSessionLineItemsBySession: async () => ({
					data: [
						{ id: 1, price_id: PRICE_A, quantity: 2, created_at: CREATED },
					],
					has_more: false,
				}),
				findCustomersByIds: async () => [],
				listEvents: async () => ({ data: [], has_more: false }),
			},
		} as never;

		const detail = await readCheckoutSessionDetail(ctx, session.id, NOW);

		expect(detail.invoice).toBe(null);
		expect(detail.totals).toEqual({
			subtotal: 3_000,
			discount: null,
			tax: null,
			total: 3_000,
			currency: "KES",
			fromInvoice: false,
		});
		expect(detail.successUrl).toBe(null);
		expect(detail.cancelUrl).toBe(null);
		expect(detail.testClock).toBe(null);
		expect(detail.raw).toBe(null);
	});
});

it("uses the selected package price on checkout and payment links while keeping the entered quantity", async () => {
	const productId = "0199a0a0-0000-7000-8000-00000000000c";
	const priceId = PRICE_A.slice(6);
	const line = { id: 1, price_id: PRICE_A, quantity: 120, created_at: CREATED };
	const checkout = { ...session, currency: "USD", line_items: [line] };
	// SAFETY: only the rows used by checkout and payment link reads are supplied.
	const ctx: DomainContext = {
		adapter: {
			findMany: async ({ model }: { model: string }) => {
				switch (model) {
					case "products":
						return [{ id: productId, name: "Storage" }];
					case "prices":
						return [
							{
								id: priceId,
								product_id: productId,
								unit_amount: 10_000,
								currency: "KES",
								transform_quantity_divide_by: 100,
								transform_quantity_round: "NEAREST",
							},
						];
					case "price_currency_options":
						return [{ price_id: priceId, currency: "USD", unit_amount: 800 }];
					case "payment_links":
						return [
							{
								...checkout,
								created_at: NOW,
								line_items: [{ price_id: priceId, quantity: 150 }],
							},
						];
					default:
						return [];
				}
			},
		},
		internalAdapter: {
			findCheckoutSessionById: async () => checkout,
			findCheckoutSessionLineItemsBySession: async () => ({
				data: [line],
				has_more: false,
			}),
			findCustomersByIds: async () => [],
			listEvents: async () => ({ data: [], has_more: false }),
		},
	} as never;
	const detail = await readCheckoutSessionDetail(ctx, session.id, NOW);
	expect(detail.session).toMatchObject({ currency: "USD", amount: 800 });
	expect(detail.lineItems[0]).toMatchObject({
		quantity: 120,
		amount: 800,
		currency: "USD",
	});
	expect(detail.totals).toMatchObject({
		subtotal: 800,
		total: 800,
		currency: "USD",
	});
	const page = await readPaymentLinks(ctx, { limit: 10 });
	expect(page.data[0]).toMatchObject({
		amount: 1_600,
		currency: "USD",
		lineItems: [{ quantity: 150 }],
	});
});

const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("toCheckoutSessionDomainError", () => {
	it("re-codes each checkout refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "CHECKOUT_SESSION_NOT_FOUND", "unknown_checkout_session", 404],
			[400, "SESSION_NOT_OPEN", "checkout_session_not_open", 409],
			[409, "IDEMPOTENCY_IN_PROGRESS", "checkout_create_in_progress", 409],
			[404, "CUSTOMER_NOT_FOUND", "invalid_input", 400],
			[404, "PRICE_NOT_FOUND", "invalid_input", 400],
			[400, "PRICE_NOT_ACTIVE", "invalid_input", 400],
			[400, "PRODUCT_NOT_ACTIVE", "invalid_input", 400],
			[400, "PRICE_TYPE_MISMATCH", "invalid_input", 400],
			[400, "IDEMPOTENCY_KEY_REUSE", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toCheckoutSessionDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, sdkCode).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});

	it("leaves a failure it does not know to the shared translation", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(
			toCheckoutSessionDomainError(new Error("connection reset")).code,
		).toBe("write_failed");
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
