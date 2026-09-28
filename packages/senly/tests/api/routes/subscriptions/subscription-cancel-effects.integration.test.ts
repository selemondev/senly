import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	cancelSubscription,
	updateSubscription,
} from "@/core/api/routes/subscriptions/index";
import { stripPrefix } from "@/core/db/utils";
import type {
	SubscriptionCancelResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const DAY_MS = 24 * 60 * 60 * 1000;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"subscription cancel side effects (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		const emittedEvents: Array<{
			type?: string;
			data?: { resource?: Record<string, unknown> | null };
		}> = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: {
					emit: <T>(value: T) => {
						emittedEvents.push(value as (typeof emittedEvents)[number]);
						return value;
					},
				},
				requestId: "subscription-cancel-effects-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const invoke = async <T>(
			endpoint: unknown,
			input: {
				method: "POST" | "PUT";
				body?: Record<string, unknown>;
				params?: Record<string, string>;
			},
		): Promise<T> => {
			const response = (await (endpoint as DirectEndpoint)({
				...input,
				context,
				request: new Request("https://merchant.example.com", {
					method: input.method,
				}),
				asResponse: true,
			})) as Response;
			return (await response.json()) as T;
		};

		const cancel = <T>(id: string, body: Record<string, unknown>) =>
			invoke<T>(cancelSubscription(rateLimiters), {
				method: "POST",
				params: { id },
				body,
			});

		const update = <T>(id: string, body: Record<string, unknown>) =>
			invoke<T>(updateSubscription(rateLimiters), {
				method: "PUT",
				params: { id },
				body,
			});

		let seq = 0;
		const seedPlan = async (unitAmount: number) => {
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
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `cancel-effects-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedInvoicedSubscription = async () => {
			const customer = await seedCustomer();
			const price = await seedPlan(30_000);
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
		};

		const seedIncompleteSubscription = async () => {
			const customer = await seedCustomer();
			const methodId = randomUUID();
			await kit.pool.query(
				"insert into payment_methods (id, customer_id, phone_number, is_default, updated_at) values ($1, $2, '+254700000009', true, now())",
				[methodId, stripPrefix(customer.id)],
			);
			const price = await seedPlan(30_000);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				payment_method_id: methodId,
				cancel_at_period_end: false,
			});
			expect(subscription.status).toBe(SubscriptionStatus.INCOMPLETE);
			return subscription;
		};

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				voided_at: Date | null;
			}>(
				"select id, status, voided_at from invoices where subscription_id = $1 order by created_at",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const paymentIntentsOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				canceled_at: Date | null;
			}>(
				"select id, status, canceled_at from payment_intents where subscription_id = $1 order by created_at",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const eventTypesFor = async (objectId: string) => {
			const { rows } = await kit.pool.query<{ type: string }>(
				"select type from events where object_id = $1 order by created_at",
				[objectId],
			);
			return rows.map((row) => row.type);
		};

		const auditActionsFor = async (objectType: string, objectId: string) => {
			const { rows } = await kit.pool.query<{ action: string }>(
				"select action from audit_logs where object_type = $1 and object_id = $2",
				[objectType, objectId],
			);
			return rows.map((row) => row.action);
		};

		describe("cancel now on an incomplete subscription", () => {
			test("voids its unpaid invoices and cancels their live payment intents", async () => {
				const subscription = await seedIncompleteSubscription();
				const [firstInvoice] = await invoicesOf(subscription.id);
				if (!firstInvoice) throw new Error("no first invoice");
				expect(firstInvoice.status).toBe(InvoiceStatus.OPEN);
				const draftId = randomUUID();
				await kit.pool.query(
					`insert into invoices (id, number, customer_id, subscription_id, status, subtotal, total, amount_due, collection_method, updated_at)
					 values ($1, $2, $3, $4, 'DRAFT', 5000, 5000, 5000, 'CHARGE_AUTOMATICALLY', now())`,
					[
						draftId,
						`INV-D${Date.now().toString(36).toUpperCase()}`,
						stripPrefix(subscription.customer_id),
						stripPrefix(subscription.id),
					],
				);
				const [liveIntent] = await paymentIntentsOf(subscription.id);
				if (!liveIntent) throw new Error("no first payment intent");
				expect(liveIntent.status).toBe(
					PaymentIntentStatus.REQUIRES_CONFIRMATION,
				);
				const canceledEarlier = new Date(Date.now() - DAY_MS);
				const settledId = randomUUID();
				await kit.pool.query(
					`insert into payment_intents (id, customer_id, amount, phone_number, status, subscription_id, invoice_id, canceled_at, updated_at)
					 values ($1, $2, 30000, '+254700000009', 'CANCELED', $3, $4, $5, now())`,
					[
						settledId,
						stripPrefix(subscription.customer_id),
						stripPrefix(subscription.id),
						firstInvoice.id,
						canceledEarlier,
					],
				);

				const answer = await cancel<SubscriptionCancelResponse>(
					subscription.id,
					{ cancel_at_period_end: false, prorate: false },
				);

				expect(answer.status).toBe(SubscriptionStatus.CANCELED);
				const invoices = await invoicesOf(subscription.id);
				expect(invoices.map((invoice) => invoice.status)).toEqual([
					InvoiceStatus.VOID,
					InvoiceStatus.VOID,
				]);
				for (const invoice of invoices) {
					expect(invoice.voided_at).toBeInstanceOf(Date);
					expect(await eventTypesFor(invoice.id)).toEqual(["invoice.voided"]);
					expect(await auditActionsFor("invoice", invoice.id)).toEqual([
						"UPDATE",
					]);
				}

				const intents = new Map(
					(await paymentIntentsOf(subscription.id)).map((intent) => [
						intent.id,
						intent,
					]),
				);
				expect(intents.get(liveIntent.id)?.status).toBe(
					PaymentIntentStatus.CANCELED,
				);
				expect(intents.get(liveIntent.id)?.canceled_at).toBeInstanceOf(Date);
				expect(await eventTypesFor(liveIntent.id)).toEqual([
					"payment_intent.canceled",
				]);
				expect(await auditActionsFor("payment_intent", liveIntent.id)).toEqual([
					"CANCEL",
				]);
				expect(intents.get(settledId)?.canceled_at?.getTime()).toBe(
					canceledEarlier.getTime(),
				);
				expect(await eventTypesFor(settledId)).toEqual([]);

				const runtime = emittedEvents.filter(
					(event) =>
						event.type === "invoice.voided" ||
						event.type === "payment_intent.canceled",
				);
				expect(
					runtime.map((event) => [
						event.type,
						stripPrefix(String(event.data?.resource?.id)),
					]),
				).toEqual(
					expect.arrayContaining([
						["invoice.voided", firstInvoice.id],
						["invoice.voided", draftId],
						["payment_intent.canceled", liveIntent.id],
					]),
				);
			});

			test.each([
				PaymentIntentStatus.PROCESSING,
				PaymentIntentStatus.REQUIRES_ACTION,
			])(
				"refuses while its payment is %s and writes nothing",
				async (status) => {
					const subscription = await seedIncompleteSubscription();
					await kit.pool.query(
						"update payment_intents set status = $2 where subscription_id = $1",
						[stripPrefix(subscription.id), status],
					);
					const [invoice] = await invoicesOf(subscription.id);
					const [intent] = await paymentIntentsOf(subscription.id);
					if (!invoice || !intent) throw new Error("no first invoice");

					const failure = await cancel(subscription.id, {
						cancel_at_period_end: false,
						prorate: false,
					}).then(
						() => null,
						(error: unknown) =>
							error instanceof EndpointError ? error.cause : error,
					);

					expect(failure).toBeInstanceOf(ApiError);
					expect((failure as ApiError).errorCode).toBe("PAYMENT_IN_PROGRESS");
					expect(Number((failure as ApiError).statusCode)).toBe(409);
					const { rows } = await kit.pool.query<{ status: string }>(
						"select status from subscriptions where id = $1",
						[stripPrefix(subscription.id)],
					);
					expect(rows[0]?.status).toBe(SubscriptionStatus.INCOMPLETE);
					expect((await invoicesOf(subscription.id))[0]?.status).toBe(
						InvoiceStatus.OPEN,
					);
					expect((await paymentIntentsOf(subscription.id))[0]?.status).toBe(
						status,
					);
					expect(await eventTypesFor(invoice.id)).toEqual([]);
					expect(await eventTypesFor(intent.id)).toEqual([]);
					expect(
						await eventTypesFor(stripPrefix(subscription.id)),
					).not.toContain("subscription.canceled");
				},
			);

			test("credits nothing, since the period was never paid", async () => {
				const subscription = await seedIncompleteSubscription();
				await kit.pool.query(
					"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
					[
						stripPrefix(subscription.id),
						new Date(Date.now() - 10 * DAY_MS),
						new Date(Date.now() + 20 * DAY_MS),
					],
				);
				const [invoice] = await invoicesOf(subscription.id);
				if (!invoice) throw new Error("no first invoice");

				const answer = await cancel<SubscriptionCancelResponse>(
					subscription.id,
					{ cancel_at_period_end: false, prorate: true },
				);

				expect(answer.status).toBe(SubscriptionStatus.CANCELED);
				expect(answer.proration_credit).toBeNull();
				const { rows } = await kit.pool.query<{
					status: string;
					total: number;
					lines: number;
				}>(
					"select status, total, (select count(*)::int from invoice_line_items where invoice_id = invoices.id) as lines from invoices where id = $1",
					[invoice.id],
				);
				expect(rows[0]).toEqual({
					status: InvoiceStatus.VOID,
					total: 30_000,
					lines: 1,
				});
			});

			test("a failed void leaves the subscription incomplete", async () => {
				const subscription = await seedIncompleteSubscription();
				const [invoice] = await invoicesOf(subscription.id);
				if (!invoice) throw new Error("no first invoice");
				// A second invoice.voided row for the same invoice breaks the event
				// idempotency key, failing the void after the subscription write.
				await kit.pool.query(
					"insert into events (id, type, data, object_type, object_id, api_version, idempotency_key) values ($1, 'invoice.voided', '{}', 'invoice', $2, '2026-08-27', $3)",
					[randomUUID(), invoice.id, `invoice.voided:${invoice.id}`],
				);

				await expect(
					cancel(subscription.id, {
						cancel_at_period_end: false,
						prorate: false,
					}),
				).rejects.toThrow();

				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from subscriptions where id = $1",
					[stripPrefix(subscription.id)],
				);
				expect(rows[0]?.status).toBe(SubscriptionStatus.INCOMPLETE);
				expect((await invoicesOf(subscription.id))[0]?.status).toBe(
					InvoiceStatus.OPEN,
				);
				expect((await paymentIntentsOf(subscription.id))[0]?.status).toBe(
					PaymentIntentStatus.REQUIRES_CONFIRMATION,
				);
			});
		});

		test("cancel now on a past-due subscription leaves its invoices open", async () => {
			const subscription = await seedInvoicedSubscription();
			await kit.pool.query(
				"update subscriptions set status = 'PAST_DUE' where id = $1",
				[stripPrefix(subscription.id)],
			);
			await kit.pool.query(
				"update invoices set status = 'OPEN', finalized_at = now() where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);

			await cancel(subscription.id, {
				cancel_at_period_end: false,
				prorate: false,
			});

			const [invoice] = await invoicesOf(subscription.id);
			expect(invoice?.status).toBe(InvoiceStatus.OPEN);
			expect(await eventTypesFor(invoice?.id ?? "")).toEqual([]);
		});

		test("scheduling a period-end cancel through update stamps canceled_at", async () => {
			const subscription = await seedInvoicedSubscription();
			const requestedAt = Math.floor(Date.now() / 1000);

			const answer = await update<SubscriptionResponse>(subscription.id, {
				cancel_at_period_end: true,
			});

			expect(answer.cancel_at_period_end).toBe(true);
			expect(answer.canceled_at).toBeGreaterThanOrEqual(requestedAt);
			const { rows } = await kit.pool.query<{ canceled_at: Date | null }>(
				"select canceled_at from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(Math.floor((rows[0]?.canceled_at?.getTime() ?? 0) / 1000)).toBe(
				answer.canceled_at,
			);
			const { rows: events } = await kit.pool.query<{
				data: { previous_attributes: Record<string, unknown> };
			}>(
				"select data from events where type = 'subscription.updated' and object_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(events[0]?.data.previous_attributes).toEqual({
				cancel_at_period_end: false,
				canceled_at: null,
			});
		});
	},
);
