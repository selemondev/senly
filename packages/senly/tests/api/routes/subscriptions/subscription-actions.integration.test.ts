import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { listInvoices } from "@/core/api/routes/invoices/index";
import {
	cancelSubscription,
	createSubscription,
	updateSubscription,
} from "@/core/api/routes/subscriptions/index";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import type {
	SubscriptionCancelResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const cancelSubscriptionRoute = cancelSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createSubscriptionRoute = createSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const updateSubscriptionRoute = updateSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const listInvoicesRoute = listInvoices(rateLimiters) as DirectEndpoint;

const DAY_MS = 24 * 60 * 60 * 1000;

type JsonMap = Record<string, JsonRecordValue>;

type SeedPriceInput = {
	product_id: string;
	unit_amount: number;
	currency: Currency;
	type: Price;
	billing_interval: "MONTH";
	billing_interval_count: number;
	trial_period_days?: number;
};

type SubscriptionRow = {
	status: string;
	cancel_at_period_end: boolean;
	canceled_at: Date | null;
	cancel_at: Date | null;
	ended_at: Date | null;
	payment_method_id: string | null;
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

describe.skipIf(skip !== null)("subscription actions (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	const emittedEvents: Array<{
		type?: string;
		data?: { resource?: JsonMap | null };
	}> = [];

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = partialFake<PaymentRequestContext>({
			options: partialFake<PaymentContext["options"]>({
				version: "2026-11-26",
			}),
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: {
				emit: <T>(value: T) => {
					// SAFETY: runtimeEvents.emit receives event objects with optional type and data.resource fields.
					emittedEvents.push(value as (typeof emittedEvents)[number]);
					return value;
				},
			},
			requestId: "subscription-actions-test",
			plugins: [],
			pluginEvents: {},
			logger: partialFake<PaymentContext["logger"]>({
				info: () => {},
				warn: () => {},
				error: () => {},
			}),
		});
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	const invoke = async <T>(
		endpoint: DirectEndpoint,
		input: {
			method: "GET" | "POST" | "PUT";
			body?: JsonMap;
			params?: Record<string, string>;
			query?: JsonMap;
		},
		ctx: PaymentContext = context,
	): Promise<T> => {
		const response = await endpoint({
			...input,
			context: ctx,
			request: new Request("https://merchant.example.com", {
				method: input.method,
				headers: { "idempotency-key": crypto.randomUUID() },
			}),
			asResponse: true,
		});
		if (!(response instanceof Response)) {
			throw new TypeError("route did not return a Response");
		}
		// SAFETY: callers specify the route's JSON response shape.
		return (await response.json()) as T;
	};

	const cancel = <T>(id: string, body: JsonMap) =>
		invoke<T>(cancelSubscriptionRoute, {
			method: "POST",
			params: { id },
			body,
		});

	let seq = 0;
	const seedCustomerAndPrice = async (
		unitAmount = 30_000,
		trialDays?: number,
	) => {
		seq += 1;
		const customer = await kit.internalAdapter.createCustomer({
			email: `subscription-${Date.now()}-${seq}@example.com`,
			first_name: "Achieng",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${Date.now()}-${seq}`,
				type: Product.SERVICE,
			}),
		);
		const pricePayload: SeedPriceInput = {
			product_id: product.id,
			unit_amount: unitAmount,
			currency: Currency.KES,
			type: Price.RECURRING,
			billing_interval: "MONTH",
			billing_interval_count: 1,
		};
		if (trialDays) pricePayload.trial_period_days = trialDays;
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse(pricePayload),
		);
		return { customer, price };
	};

	const seedSubscription = async (
		options: { trialDays?: number; unitAmount?: number } = {},
	) => {
		const { customer, price } = await seedCustomerAndPrice(options.unitAmount);
		const subscriptionInput: Parameters<
			typeof kit.internalAdapter.createSubscription
		>[0] = {
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		};
		if (options.trialDays) {
			subscriptionInput.trial_period_days = options.trialDays;
		}
		return kit.internalAdapter.createSubscription(subscriptionInput);
	};

	describe("create defaults", () => {
		const create = <T>(body: JsonMap) =>
			invoke<T>(createSubscriptionRoute, { method: "POST", body });

		test("leaving out collection_method defaults to SEND_INVOICE without requiring a payment method", async () => {
			const { customer, price } = await seedCustomerAndPrice();

			const created = await create<SubscriptionResponse>({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
			});

			expect(created.collection_method).toBe(CollectionMethod.SEND_INVOICE);
			expect(created.days_until_due).toBeNull();
			expect(created.status).toBe("INCOMPLETE");
		});

		test.each([
			["trial price first", true],
			["trial price second", false],
		])(
			"two items, one with a 30-day trial and one without, trial for 30 days with %s",
			async (_label, trialFirst) => {
				const { customer, price: trialPrice } = await seedCustomerAndPrice(
					30_000,
					30,
				);
				const { price: plainPrice } = await seedCustomerAndPrice(10_000);
				const items = trialFirst
					? [trialPrice, plainPrice]
					: [plainPrice, trialPrice];

				const created = await create<SubscriptionResponse>({
					customer_id: customer.id,
					items: items.map((price) => ({ price_id: price.id, quantity: 1 })),
					collection_method: CollectionMethod.SEND_INVOICE,
				});

				expect(created.status).toBe("TRIALING");
				const days =
					(Number(created.trial_end) * 1000 - Date.now()) / 86_400_000;
				expect(days).toBeGreaterThan(29);
				expect(days).toBeLessThan(31);
			},
		);

		test("an item without a quantity is one unit", async () => {
			const { customer, price } = await seedCustomerAndPrice(30_000);

			const created = await create<SubscriptionResponse>({
				customer_id: customer.id,
				items: [{ price_id: price.id }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});

			expect(created.items).toMatchObject([{ quantity: 1 }]);
			const { rows } = await kit.pool.query<{ total: number }>(
				"select total::int from invoices where subscription_id = $1",
				[stripPrefix(created.id)],
			);
			expect(rows).toEqual([{ total: 30_000 }]);
		});

		test("charges automatically with the customer's own payment method", async () => {
			const { customer, price } = await seedCustomerAndPrice(30_000);
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: {
					type: "phone",
					value: customer.phone_number ?? "+254700000000",
				},
				provider: "DARAJA",
			});

			const created = await create<SubscriptionResponse>({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				payment_method_id: method.id,
			});

			expect(created).toMatchObject({
				customer_id: customer.id,
				payment_method_id: method.id,
			});
			const { rows } = await kit.pool.query<{
				subscription_item_id: string | null;
			}>(
				"select li.subscription_item_id from invoice_line_items li join invoices i on i.id = li.invoice_id where i.subscription_id = $1",
				[stripPrefix(created.id)],
			);
			expect(rows).toEqual([
				{ subscription_item_id: stripPrefix(created.items[0]!.id) },
			]);
		});
	});

	describe("renewal invoices", () => {
		test("list by subscription once a renewal invoice exists", async () => {
			const subscription = await seedSubscription();
			const { rows } = await kit.pool.query<{ current_period_end: Date }>(
				"select current_period_end from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			const start = rows[0]!.current_period_end;
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					start,
					new Date(start.getTime() + 30 * DAY_MS),
				],
			);
			const renewal = await kit.internalAdapter.createRenewalInvoice(
				subscription.id,
			);
			expect(renewal).not.toBeNull();

			const listed = await invoke<{
				data: Array<{ id: string; metadata: unknown }>;
			}>(listInvoicesRoute, {
				method: "GET",
				query: { subscription_id: subscription.id },
			});

			expect(listed.data).toHaveLength(2);
			expect(listed.data.map((invoice) => invoice.metadata)).toEqual([{}, {}]);
			const lines = await kit.pool.query<{ metadata: unknown }>(
				"select metadata from invoice_line_items where invoice_id = $1",
				[stripPrefix(renewal!.id)],
			);
			expect(lines.rows.length).toBeGreaterThan(0);
			for (const line of lines.rows) expect(line.metadata).toEqual({});
		});
	});

	const setRow = async (id: string, fields: JsonMap) => {
		const entries = Object.entries(fields);
		const assignments = entries
			.map(([column], index) => `"${column}" = $${index + 2}`)
			.join(", ");
		await kit.pool.query(
			`update subscriptions set ${assignments} where id = $1`,
			[stripPrefix(id), ...entries.map(([, value]) => value)],
		);
	};

	const rowOf = async (id: string) => {
		const { rows } = await kit.pool.query<SubscriptionRow>(
			"select status, cancel_at_period_end, canceled_at, cancel_at, ended_at, payment_method_id from subscriptions where id = $1",
			[stripPrefix(id)],
		);
		const row = rows[0];
		if (!row) throw new Error(`subscription ${id} is gone`);
		return row;
	};

	const canceledEventCount = async (id: string) => {
		const { rows } = await kit.pool.query(
			"select 1 from events where type = 'subscription.canceled' and object_id = $1",
			[stripPrefix(id)],
		);
		return rows.length;
	};

	describe("period-end cancel", () => {
		test("an empty body schedules the cancel for the period end", async () => {
			const subscription = await seedSubscription();

			const answer = await cancel<{
				status: string;
				cancel_at_period_end: boolean;
			}>(subscription.id, {});

			expect(answer).toMatchObject({
				status: subscription.status,
				cancel_at_period_end: true,
			});
			expect(await rowOf(subscription.id)).toMatchObject({
				status: subscription.status,
				cancel_at_period_end: true,
				ended_at: null,
			});
		});

		test.each([
			["cancel_at_period_end: true", { cancel_at_period_end: true }],
			["an empty body", {}],
		])("refuses %s on a status that no job would ever end", async (_, body) => {
			const subscription = await seedSubscription();
			await setRow(subscription.id, { status: SubscriptionStatus.UNPAID });
			const before = await rowOf(subscription.id);

			const error = await expectApiError(() => cancel(subscription.id, body));

			expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
			expect(Number(error.statusCode)).toBe(409);
			expect(await rowOf(subscription.id)).toEqual(before);
			expect(await canceledEventCount(subscription.id)).toBe(0);
		});

		test("the adapter write misses a row that stopped being active", async () => {
			const subscription = await seedSubscription();
			const canceledAt = new Date(Date.now() - DAY_MS);
			await setRow(subscription.id, {
				status: SubscriptionStatus.CANCELED,
				canceled_at: canceledAt,
				ended_at: canceledAt,
			});

			for (const data of [
				{ cancel_at_period_end: true, prorate: false },
				{
					cancel_at_period_end: false,
					prorate: false,
					cancel_at: Math.floor((Date.now() + DAY_MS) / 1000),
				},
			]) {
				expect(
					await kit.internalAdapter.cancelSubscription(subscription.id, data),
				).toBeNull();
			}

			const row = await rowOf(subscription.id);
			expect(row).toMatchObject({
				status: SubscriptionStatus.CANCELED,
				cancel_at_period_end: false,
				cancel_at: null,
			});
			expect(row.canceled_at?.getTime()).toBe(canceledAt.getTime());
		});

		test("a lost race answers 409 without a second canceled event", async () => {
			const subscription = await seedSubscription();
			const canceledAt = new Date(Date.now() - DAY_MS);
			await setRow(subscription.id, {
				status: SubscriptionStatus.CANCELED,
				canceled_at: canceledAt,
				ended_at: canceledAt,
			});
			const staleRead: PaymentContext = {
				...context,
				internalAdapter: {
					...kit.internalAdapter,
					findSubscriptionById: async () => ({
						...subscription,
						status: SubscriptionStatus.ACTIVE,
					}),
				},
			};

			const error = await expectApiError(() =>
				invoke(
					cancelSubscriptionRoute,
					{
						method: "POST",
						params: { id: subscription.id },
						body: { cancel_at_period_end: true },
					},
					staleRead,
				),
			);

			expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
			expect(Number(error.statusCode)).toBe(409);
			expect(await canceledEventCount(subscription.id)).toBe(0);
			expect((await rowOf(subscription.id)).canceled_at?.getTime()).toBe(
				canceledAt.getTime(),
			);
		});
	});

	describe("cancel answer", () => {
		const midPeriod = async () => {
			const subscription = await seedSubscription();
			const periodStart = new Date(Date.now() - 10 * DAY_MS);
			const periodEnd = new Date(Date.now() + 20 * DAY_MS);
			await setRow(subscription.id, {
				current_period_start: periodStart,
				current_period_end: periodEnd,
			});
			await kit.pool.query(
				"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
				[stripPrefix(subscription.id), periodStart, periodEnd],
			);
			const { rows } = await kit.pool.query<{ id: string; number: string }>(
				"select id, number from invoices where subscription_id = $1 and status = 'DRAFT'",
				[stripPrefix(subscription.id)],
			);
			const invoice = rows[0];
			if (!invoice) throw new Error("the subscription has no invoice");
			return { subscription, invoice };
		};

		test("names the invoice an immediate cancel credited", async () => {
			const { subscription, invoice } = await midPeriod();

			const answer = await cancel<SubscriptionCancelResponse>(subscription.id, {
				cancel_at_period_end: false,
				prorate: true,
			});

			const { rows: lines } = await kit.pool.query<{ amount: number }>(
				"select amount from invoice_line_items where invoice_id = $1 and description = 'Cancellation proration credit'",
				[invoice.id],
			);
			expect(lines).toHaveLength(1);
			expect(answer.status).toBe(SubscriptionStatus.CANCELED);
			expect(answer.proration_credit).toEqual({
				invoice_id: `in_${invoice.id}`,
				invoice_number: invoice.number,
				amount: -(lines[0]?.amount ?? 0),
				currency: Currency.KES,
			});
			expect(answer.proration_credit?.amount).toBeGreaterThan(0);

			const runtime = emittedEvents.findLast(
				(event) => event.type === "subscription.canceled",
			);
			expect(runtime?.data?.resource).toMatchObject({ id: subscription.id });
			expect(runtime?.data?.resource).not.toHaveProperty("proration_credit");
			const { rows: stored } = await kit.pool.query<{
				data: { subscription: JsonMap };
			}>(
				"select data from events where type = 'subscription.canceled' and object_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(stored[0]?.data.subscription).not.toHaveProperty(
				"proration_credit",
			);
		});

		test("carries no credit for a period-end cancel", async () => {
			const { subscription } = await midPeriod();

			const answer = await cancel<SubscriptionCancelResponse>(subscription.id, {
				cancel_at_period_end: true,
				prorate: true,
			});

			expect(answer.cancel_at_period_end).toBe(true);
			expect(answer.proration_credit).toBeNull();
		});
	});

	describe("keep", () => {
		const keep = (id: string) =>
			invoke<SubscriptionResponse>(updateSubscriptionRoute, {
				method: "PUT",
				params: { id },
				body: { cancel_at_period_end: false },
			});

		const scheduledWithoutMethod = async () => {
			const subscription = await seedSubscription();
			await setRow(subscription.id, {
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: null,
				payment_method_id: null,
				cancel_at_period_end: true,
				canceled_at: new Date(Date.now() - DAY_MS),
				cancel_at: new Date(Date.now() + 10 * DAY_MS),
			});
			return subscription;
		};

		test("clears the scheduled cancel on a subscription with no payment method", async () => {
			const subscription = await scheduledWithoutMethod();

			const answer = await keep(subscription.id);

			expect(answer).toMatchObject({
				cancel_at_period_end: false,
				canceled_at: null,
				cancel_at: null,
				payment_method_id: null,
			});
			expect(await rowOf(subscription.id)).toMatchObject({
				status: SubscriptionStatus.ACTIVE,
				cancel_at_period_end: false,
				canceled_at: null,
				cancel_at: null,
				payment_method_id: null,
			});
		});

		test("does not copy the customer's default method onto the subscription", async () => {
			const subscription = await scheduledWithoutMethod();
			const methodId = randomUUID();
			await kit.pool.query(
				"insert into payment_methods (id, customer_id, payment_provider, payer_type, payer_identifier, is_default, updated_at) values ($1, $2, 'DARAJA', 'phone', '+254700000009', true, now())",
				[methodId, stripPrefix(subscription.customer_id)],
			);
			await kit.pool.query(
				"update customers set payment_method_id = $1 where id = $2",
				[methodId, stripPrefix(subscription.customer_id)],
			);

			await keep(subscription.id);

			expect((await rowOf(subscription.id)).payment_method_id).toBeNull();
		});
	});

	describe("update on a canceled subscription", () => {
		const canceledRow = async () => {
			const subscription = await seedSubscription();
			const canceledAt = new Date(Date.now() - DAY_MS);
			await setRow(subscription.id, {
				status: SubscriptionStatus.CANCELED,
				canceled_at: canceledAt,
				ended_at: canceledAt,
			});
			return subscription;
		};

		test("the adapter refuses with a coded error", async () => {
			const subscription = await canceledRow();

			const failure = await expectApiError(() =>
				kit.internalAdapter.updateSubscription(subscription.id, {
					metadata: { note: "late" },
				}),
			);

			expect(failure.errorCode).toBe("SUBSCRIPTION_NOT_ACTIVE");
			expect(Number(failure.statusCode)).toBe(409);
		});

		test("the route refuses a canceled row as already canceled", async () => {
			const subscription = await canceledRow();

			const error = await expectApiError(() =>
				invoke(updateSubscriptionRoute, {
					method: "PUT",
					params: { id: subscription.id },
					body: { cancel_at_period_end: false },
				}),
			);

			expect(error.errorCode).toBe("SUBSCRIPTION_ALREADY_CANCELED");
			expect(Number(error.statusCode)).toBe(409);
		});

		test("the route still refuses other inactive statuses as not active", async () => {
			const subscription = await seedSubscription();
			await setRow(subscription.id, { status: SubscriptionStatus.UNPAID });

			const error = await expectApiError(() =>
				invoke(updateSubscriptionRoute, {
					method: "PUT",
					params: { id: subscription.id },
					body: { cancel_at_period_end: false },
				}),
			);

			expect(error.errorCode).toBe("SUBSCRIPTION_NOT_ACTIVE");
			expect(Number(error.statusCode)).toBe(409);
		});

		test("the route answers 409 when the row was canceled after it read it", async () => {
			const subscription = await canceledRow();
			let reads = 0;
			const staleRead: PaymentContext = {
				...context,
				internalAdapter: {
					...kit.internalAdapter,
					findSubscriptionById: async (id: string) => {
						reads += 1;
						if (reads === 1) {
							return { ...subscription, status: SubscriptionStatus.ACTIVE };
						}
						return kit.internalAdapter.findSubscriptionById(id);
					},
				},
			};

			const error = await expectApiError(() =>
				invoke(
					updateSubscriptionRoute,
					{
						method: "PUT",
						params: { id: subscription.id },
						body: { cancel_at_period_end: false },
					},
					staleRead,
				),
			);

			expect(error.errorCode).toBe("SUBSCRIPTION_NOT_ACTIVE");
			expect(Number(error.statusCode)).toBe(409);
		});
	});

	describe("cancel now", () => {
		test("credits nothing for a trial, so prorate does not refuse it", async () => {
			const subscription = await seedSubscription({ trialDays: 14 });
			expect(subscription.status).toBe(SubscriptionStatus.TRIALING);

			const answer = await cancel<SubscriptionCancelResponse>(subscription.id, {
				cancel_at_period_end: false,
				prorate: true,
			});

			expect(answer.status).toBe(SubscriptionStatus.CANCELED);
			expect(answer.proration_credit).toBeNull();
			expect((await rowOf(subscription.id)).status).toBe(
				SubscriptionStatus.CANCELED,
			);
		});

		test("the adapter writes no credit line for a trial", async () => {
			const subscription = await seedSubscription({ trialDays: 14 });
			const { rows } = await kit.pool.query<{ id: string }>(
				`insert into invoices (currency, id, number, customer_id, subscription_id, status, subtotal, total, amount_due, collection_method, updated_at)
				 values ('KES', $1, $2, $3, $4, 'OPEN', 90000, 90000, 90000, 'SEND_INVOICE', now()) returning id`,
				[
					randomUUID(),
					`INV-T${Date.now().toString(36).toUpperCase()}`,
					stripPrefix(subscription.customer_id),
					stripPrefix(subscription.id),
				],
			);

			const answer = await kit.internalAdapter.cancelSubscription(
				subscription.id,
				{ cancel_at_period_end: false, prorate: true },
			);

			expect(answer?.proration_credit).toBeNull();
			const { rows: lines } = await kit.pool.query(
				"select 1 from invoice_line_items where invoice_id = $1",
				[rows[0]?.id],
			);
			expect(lines).toEqual([]);
		});

		test("cancels an incomplete subscription", async () => {
			const subscription = await seedSubscription();
			await setRow(subscription.id, { status: SubscriptionStatus.INCOMPLETE });

			const answer = await cancel<SubscriptionCancelResponse>(subscription.id, {
				cancel_at_period_end: false,
				prorate: false,
			});

			expect(answer.status).toBe(SubscriptionStatus.CANCELED);
			const row = await rowOf(subscription.id);
			expect(row.status).toBe(SubscriptionStatus.CANCELED);
			expect(row.ended_at).toBeInstanceOf(Date);
			expect(await canceledEventCount(subscription.id)).toBe(1);
		});
	});
});
