import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createSubscriptionItem,
	deleteSubscriptionItem,
	retrieveSubscriptionItem,
	updateSubscriptionItem,
} from "@/core/api/routes/subscription-items/index";
import { stripPrefix } from "@/core/db/utils";
import {
	priceCreateSchema,
	productCreateRequestSchema,
	subscriptionItemCreateSchema,
	subscriptionItemUpdateSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createSubscriptionItemRoute = createSubscriptionItem(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const updateSubscriptionItemRoute = updateSubscriptionItem(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const deleteSubscriptionItemRoute = deleteSubscriptionItem(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const retrieveSubscriptionItemRoute = retrieveSubscriptionItem(
	rateLimiters,
) as DirectEndpoint;

const DAY_MS = 24 * 60 * 60 * 1000;

type SubscriptionItemBody = {
	subscription_id?: string;
	price_id?: string;
	quantity?: number;
	proration_behavior?: string;
};

type SubscriptionSeedFields = {
	status?: SubscriptionStatus;
	canceled_at?: Date;
	ended_at?: Date;
	current_period_start?: Date;
	current_period_end?: Date;
};

const expectApiError = async <T>(
	operation: () => Promise<T>,
): Promise<ApiError> => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) throw new Error("Expected ApiError");
		return cause;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)("subscription items (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = partialFake<PaymentContext & { requestId: string }>({
			options: { version: "2026-11-26" },
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			internalQueues: partialFake<InternalQueues>({
				payment: { add: async () => ({ id: randomUUID() }) },
			}),
			runtimeEvents: { emit: <T>(value: T) => value },
			requestId: "subscription-items-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				info: () => {},
				warn: () => {},
				error: () => {},
			},
			paymentRegistry,
		});
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	const invoke = async (
		endpoint: DirectEndpoint,
		input: {
			method: "GET" | "POST" | "PUT" | "DELETE";
			body?: SubscriptionItemBody;
			params?: Record<string, string>;
			query?: Record<string, string>;
		},
	) => {
		// SAFETY: calling with asResponse: true returns a Response.
		const response = (await endpoint({
			...input,
			context,
			request: new Request("https://merchant.example.com", {
				method: input.method,
				headers: { "idempotency-key": crypto.randomUUID() },
			}),
			asResponse: true,
		})) as Response;
		return response.json();
	};

	let seq = 0;
	const seedPrice = async () => {
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${Date.now()}-${seq}`,
				type: Product.SERVICE,
			}),
		);
		return kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 30_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
	};

	const seedSubscription = async (fields: SubscriptionSeedFields) => {
		seq += 1;
		const customer = await kit.internalAdapter.createCustomer({
			email: `subscription-items-${Date.now()}-${seq}@example.com`,
			first_name: "Achieng",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const firstPrice = await seedPrice();
		const secondPrice = await seedPrice();
		const subscription = await kit.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: [
				{ price_id: firstPrice.id, quantity: 1 },
				{ price_id: secondPrice.id, quantity: 1 },
			],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});

		const entries = Object.entries(fields);
		const assignments = entries
			.map(([column], index) => `"${column}" = $${index + 2}`)
			.join(", ");
		await kit.pool.query(
			`update subscriptions set ${assignments} where id = $1`,
			[stripPrefix(subscription.id), ...entries.map(([, value]) => value)],
		);

		const items = await kit.internalAdapter.findSubscriptionItemsBySubscription(
			subscription.id,
		);
		const item = items[0];
		if (!item) throw new Error(`subscription ${subscription.id} has no items`);
		return { subscription, item };
	};

	const canceledAt = new Date(Date.now() - DAY_MS);
	const parents = [
		{
			label: "canceled",
			fields: {
				status: SubscriptionStatus.CANCELED,
				canceled_at: canceledAt,
				ended_at: canceledAt,
			},
			code: "SUBSCRIPTION_ALREADY_CANCELED",
		},
		{
			label: "unpaid",
			fields: { status: SubscriptionStatus.UNPAID },
			code: "SUBSCRIPTION_NOT_ACTIVE",
		},
	] as const;

	describe.each(parents)("on a $label parent", ({ fields, code }) => {
		test(`create refuses with ${code}`, async () => {
			const { subscription } = await seedSubscription(fields);
			const price = await seedPrice();

			const error = await expectApiError(() =>
				invoke(createSubscriptionItemRoute, {
					method: "POST",
					body: {
						subscription_id: subscription.id,
						price_id: price.id,
						quantity: 1,
					},
				}),
			);

			expect(error.errorCode).toBe(code);
			expect(Number(error.statusCode)).toBe(409);
		});

		test(`update refuses with ${code}`, async () => {
			const { item } = await seedSubscription(fields);

			const error = await expectApiError(() =>
				invoke(updateSubscriptionItemRoute, {
					method: "PUT",
					params: { id: item.id },
					body: { quantity: 2 },
				}),
			);

			expect(error.errorCode).toBe(code);
			expect(Number(error.statusCode)).toBe(409);
		});

		test(`delete refuses with ${code}`, async () => {
			const { item } = await seedSubscription(fields);

			const error = await expectApiError(() =>
				invoke(deleteSubscriptionItemRoute, {
					method: "DELETE",
					params: { id: item.id },
				}),
			);

			expect(error.errorCode).toBe(code);
			expect(Number(error.statusCode)).toBe(409);
		});
	});

	describe("on an active parent", () => {
		const active = { status: SubscriptionStatus.ACTIVE };

		test("create returns the committed item", async () => {
			const { subscription } = await seedSubscription(active);
			const price = await seedPrice();

			const created = await invoke(createSubscriptionItemRoute, {
				method: "POST",
				body: {
					subscription_id: subscription.id,
					price_id: price.id,
					quantity: 2,
				},
			});

			expect(created).toMatchObject({
				object: "subscription_item",
				subscription_id: subscription.id,
				price_id: price.id,
				quantity: 2,
			});
			const items =
				await kit.internalAdapter.findSubscriptionItemsBySubscription(
					subscription.id,
				);
			expect(items).toHaveLength(3);
		});

		test("update returns the committed item", async () => {
			const { item } = await seedSubscription(active);

			const updated = await invoke(updateSubscriptionItemRoute, {
				method: "PUT",
				params: { id: item.id },
				body: { quantity: 4 },
			});

			expect(updated).toMatchObject({ id: item.id, quantity: 4 });
			const stored = await kit.internalAdapter.findSubscriptionItemById(
				item.id,
			);
			expect(stored?.quantity).toBe(4);
		});

		test("retrieve returns the item", async () => {
			const { item } = await seedSubscription(active);

			const retrieved = await invoke(retrieveSubscriptionItemRoute, {
				method: "GET",
				params: { id: item.id },
			});

			expect(retrieved).toMatchObject({
				id: item.id,
				price_id: item.price_id,
				quantity: 1,
			});
		});
	});

	describe("mid-period proration", () => {
		const midpoint = new Date("2026-06-15T12:00:00.000Z");
		const midPeriod = {
			current_period_start: new Date(midpoint.getTime() - 15 * DAY_MS),
			current_period_end: new Date(midpoint.getTime() + 15 * DAY_MS),
		};

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(midPeriod.current_period_start);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const seedMidPeriodSubscription = async () => {
			const seeded = await seedSubscription(midPeriod);
			vi.setSystemTime(midpoint);
			return seeded;
		};

		test("adding an item with ALWAYS_INVOICE invoices the rest of the period", async () => {
			const { subscription } = await seedMidPeriodSubscription();
			const price = await seedPrice();

			await kit.internalAdapter.createSubscriptionItem(
				subscriptionItemCreateSchema.parse({
					subscription_id: subscription.id,
					price_id: price.id,
					quantity: 1,
					proration_behavior: "ALWAYS_INVOICE",
				}),
			);

			const { rows } = await kit.pool.query<{ total: number }>(
				"select total::int from invoices where subscription_id = $1 and description = 'Proration adjustment'",
				[stripPrefix(subscription.id)],
			);
			expect(rows).toEqual([{ total: 15_000 }]);
		});

		test("raising quantity with CREATE_PRORATIONS defers the adjustment to renewal", async () => {
			const { subscription, item } = await seedMidPeriodSubscription();

			await kit.internalAdapter.updateSubscriptionItem(
				item.id,
				subscriptionItemUpdateSchema.parse({
					quantity: 3,
					proration_behavior: "CREATE_PRORATIONS",
				}),
			);

			const { rows } = await kit.pool.query<{
				pending_proration_adjustment: number;
			}>(
				"select pending_proration_adjustment::int as pending_proration_adjustment from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(rows[0]?.pending_proration_adjustment).toBe(30_000);
		});

		const pendingProrationOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				pending_proration_adjustment: number;
			}>(
				"select pending_proration_adjustment::int as pending_proration_adjustment from subscriptions where id = $1",
				[stripPrefix(subscriptionId)],
			);
			return rows[0]?.pending_proration_adjustment;
		};

		test("deleting an item with CREATE_PRORATIONS credits its unused time to the renewal", async () => {
			const { subscription, item } = await seedMidPeriodSubscription();

			await invoke(deleteSubscriptionItemRoute, {
				method: "DELETE",
				params: { id: item.id },
				query: { proration_behavior: "CREATE_PRORATIONS" },
			});

			expect(await pendingProrationOf(subscription.id)).toBe(-15_000);
			expect(
				await kit.internalAdapter.findSubscriptionItemsBySubscription(
					subscription.id,
				),
			).toHaveLength(1);
		});

		test("deleting an item without proration_behavior credits its unused time like CREATE_PRORATIONS", async () => {
			const { subscription, item } = await seedMidPeriodSubscription();

			await invoke(deleteSubscriptionItemRoute, {
				method: "DELETE",
				params: { id: item.id },
			});

			expect(await pendingProrationOf(subscription.id)).toBe(-15_000);
		});

		test("deleting an item with proration_behavior NONE gives no credit", async () => {
			const { subscription, item } = await seedMidPeriodSubscription();

			await invoke(deleteSubscriptionItemRoute, {
				method: "DELETE",
				params: { id: item.id },
				query: { proration_behavior: "NONE" },
			});

			expect(await pendingProrationOf(subscription.id)).toBe(0);
		});

		test("deleting a taxed add-on with ALWAYS_INVOICE from an untaxed draft keeps the VAT credit pending", async () => {
			const { subscription } = await seedMidPeriodSubscription();
			const taxedProduct = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Add-on ${Date.now()}`,
					type: Product.SERVICE,
					tax: 16,
				}),
			);
			const taxedPrice = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: taxedProduct.id,
					unit_amount: 10_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const addOn = await kit.internalAdapter.createSubscriptionItem(
				subscriptionItemCreateSchema.parse({
					subscription_id: subscription.id,
					price_id: taxedPrice.id,
					quantity: 1,
					proration_behavior: "CREATE_PRORATIONS",
				}),
			);

			await invoke(deleteSubscriptionItemRoute, {
				method: "DELETE",
				params: { id: addOn.id },
				query: { proration_behavior: "ALWAYS_INVOICE" },
			});

			const { rows: invoices } = await kit.pool.query<{
				subtotal: number;
				tax: number;
				total: number;
				lines: { amount: number; tax_amount: number }[];
			}>(
				`select i.subtotal::int, i.tax::int, i.total::int,
				        (select json_agg(json_build_object('amount', amount, 'tax_amount', tax_amount)
				                         order by amount desc)
				         from invoice_line_items where invoice_id = i.id) as lines
				 from invoices i where i.subscription_id = $1`,
				[stripPrefix(subscription.id)],
			);
			expect(invoices).toEqual([
				{
					subtotal: 55_000,
					tax: 0,
					total: 55_000,
					lines: [
						{ amount: 30_000, tax_amount: 0 },
						{ amount: 30_000, tax_amount: 0 },
						{ amount: -5_000, tax_amount: 0 },
					],
				},
			]);
			const { rows: pending } = await kit.pool.query<{
				pending_proration_adjustment: number;
				pending_proration_tax: number;
			}>(
				"select pending_proration_adjustment::int as pending_proration_adjustment, pending_proration_tax::int as pending_proration_tax from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(pending).toEqual([
				{ pending_proration_adjustment: 5_000, pending_proration_tax: 0 },
			]);
		});

		const seedChargedSubscription = async () => {
			seq += 1;
			const phone = `+2547${String(seq).padStart(8, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `subscription-items-${Date.now()}-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: phone,
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "DARAJA",
			});
			const price = await seedPrice();
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				payment_method_id: method.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				cancel_at_period_end: false,
			});
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					midPeriod.current_period_start,
					midPeriod.current_period_end,
				],
			);
			const [item] =
				await kit.internalAdapter.findSubscriptionItemsBySubscription(
					subscription.id,
				);
			if (!item)
				throw new Error(`subscription ${subscription.id} has no items`);
			vi.setSystemTime(midpoint);
			return { subscription, item };
		};

		const prorationIntentStatus = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select pi.status from invoices i join payment_intents pi on pi.id = i.payment_intent_id where i.subscription_id = $1 and i.description = 'Proration adjustment'",
				[stripPrefix(subscriptionId)],
			);
			return rows.map((row) => row.status);
		};

		test.each([
			["update", "raising quantity"],
			["create", "adding an item"],
		] as const)(
			"%s with ALWAYS_INVOICE leaves the proration invoice awaiting payment on an undated SEND_INVOICE subscription (%s)",
			async (action, _label) => {
				const add = vi.spyOn(context.internalQueues!.payment, "add");
				try {
					const { subscription, item } = await seedChargedSubscription();
					if (action === "update") {
						await invoke(updateSubscriptionItemRoute, {
							method: "PUT",
							params: { id: item.id },
							body: { quantity: 2, proration_behavior: "ALWAYS_INVOICE" },
						});
					} else {
						const price = await seedPrice();
						await invoke(createSubscriptionItemRoute, {
							method: "POST",
							body: {
								subscription_id: subscription.id,
								price_id: price.id,
								quantity: 1,
								proration_behavior: "ALWAYS_INVOICE",
							},
						});
					}

					expect(await prorationIntentStatus(subscription.id)).toEqual([
						PaymentIntentStatus.REQUIRES_CONFIRMATION,
					]);
					expect(
						add.mock.calls.flatMap(([, job]) =>
							job.type === "attempt_send" ? [job.data.attempt_id] : [],
						),
					).toHaveLength(0);
				} finally {
					vi.restoreAllMocks();
				}
			},
		);
	});
});
