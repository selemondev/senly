import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	AuditActor,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	cancelSubscription,
	updateSubscription,
} from "@/core/api/routes/subscriptions/index";
import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { finalizeSubscriptionDraftsInTransaction } from "@/core/invoices/finalize-invoice";
import type {
	SubscriptionCancelResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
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

const DAY_MS = 24 * 60 * 60 * 1000;

type CancelBody = {
	cancel_at_period_end: boolean;
	prorate?: boolean;
};

type UpdateBody = {
	cancel_at_period_end?: boolean;
	items?: Array<{ price_id: string; quantity: number }>;
	proration_behavior?: ProrationBehavior;
};

type EmittedEvent = {
	type?: string;
	data?: { resource?: { id?: string } | null };
};

describe.skipIf(skip !== null)(
	"subscription cancel side effects (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		const emittedEvents: EmittedEvent[] = [];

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
				runtimeEvents: {
					emit: <T>(value: T) => {
						// SAFETY: runtime events emitted during subscription cancel carry type and data.resource.
						emittedEvents.push(value as EmittedEvent);
						return value;
					},
				},
				requestId: "subscription-cancel-effects-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const invoke = async <T>(
			endpoint: DirectEndpoint,
			input: {
				method: "POST" | "PUT";
				body?: CancelBody | UpdateBody;
				params?: Record<string, string>;
			},
		): Promise<T> => {
			// SAFETY: passing asResponse: true makes the direct endpoint return a Response.
			const response = (await endpoint({
				...input,
				context,
				request: new Request("https://merchant.example.com", {
					method: input.method,
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: test callers specify the JSON response shape expected for the route.
			return (await response.json()) as T;
		};

		const cancel = <T>(id: string, body: CancelBody) => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const endpoint = cancelSubscription(rateLimiters) as DirectEndpoint;
			return invoke<T>(endpoint, {
				method: "POST",
				params: { id },
				body,
			});
		};

		const update = <T>(id: string, body: UpdateBody) => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const endpoint = updateSubscription(rateLimiters) as DirectEndpoint;
			return invoke<T>(endpoint, {
				method: "PUT",
				params: { id },
				body,
			});
		};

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
				"insert into payment_methods (id, customer_id, payment_provider, payer_type, payer_identifier, is_default, updated_at) values ($1, $2, 'DARAJA', 'phone', '+254700000009', true, now())",
				[methodId, stripPrefix(customer.id)],
			);
			const price = await seedPlan(30_000);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				payment_method_id: methodId,
				cancel_at_period_end: false,
			});
			expect(subscription.status).toBe(SubscriptionStatus.INCOMPLETE);
			await runWithTransaction(kit.adapter, () =>
				finalizeSubscriptionDraftsInTransaction(
					kit.internalAdapter,
					subscription.id,
					null,
					{
						apiVersion: "2026-11-26",
						requestId: "subscription-cancel-effects-test",
						audit: { actor_type: AuditActor.API },
					},
				),
			);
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
					`insert into invoices (currency, id, number, customer_id, subscription_id, status, subtotal, total, amount_due, collection_method, updated_at)
					 values ('KES', $1, $2, $3, $4, 'DRAFT', 5000, 5000, 5000, 'SEND_INVOICE', now())`,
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
					`insert into payment_intents (currency, id, customer_id, amount, status, subscription_id, invoice_id, canceled_at, updated_at)
					 values ('KES', $1, $2, 30000, 'CANCELED', $3, $4, $5, now())`,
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
					const finalizedFirst = invoice.id === firstInvoice.id;
					expect(invoice.voided_at).toBeInstanceOf(Date);
					expect(await eventTypesFor(invoice.id)).toEqual(
						finalizedFirst
							? ["invoice.finalized", "invoice.voided"]
							: ["invoice.voided"],
					);
					expect(await auditActionsFor("invoice", invoice.id)).toEqual(
						finalizedFirst ? ["UPDATE", "UPDATE"] : ["UPDATE"],
					);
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
						(error: Error) =>
							error instanceof EndpointError ? error.cause : error,
					);

					expect(failure).toBeInstanceOf(ApiError);
					if (!(failure instanceof ApiError)) {
						throw new Error("Expected ApiError");
					}
					expect(failure.errorCode).toBe("PAYMENT_IN_PROGRESS");
					expect(Number(failure.statusCode)).toBe(409);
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
					expect(await eventTypesFor(invoice.id)).toEqual([
						"invoice.finalized",
					]);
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
					"select status, total::int, (select count(*)::int from invoice_line_items where invoice_id = invoices.id) as lines from invoices where id = $1",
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
				await kit.pool.query(
					"insert into events (id, type, data, object_type, object_id, api_version, idempotency_key) values ($1, 'invoice.voided', '{}', 'invoice', $2, '2026-11-26', $3)",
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
				"update invoices set status = 'OPEN', finalized_at = now(), number = coalesce(number, 'T' || substr(replace(id::text, '-', ''), 1, 19)) where subscription_id = $1",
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
				data: {
					previous_attributes: {
						cancel_at_period_end: boolean;
						canceled_at: number | null;
					};
				};
			}>(
				"select data from events where type = 'subscription.updated' and object_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(events[0]?.data.previous_attributes).toEqual({
				cancel_at_period_end: false,
				canceled_at: null,
			});
		});

		describe("proration credit racing a line write on the same invoice", () => {
			const waitForInvoiceLockWaiters = async (
				holderPid: number,
				count: number,
			) => {
				const deadline = Date.now() + 10_000;
				for (;;) {
					const { rows } = await kit.pool.query<{ waiting: number }>(
						`with recursive blocked(pid) as (
							select $1::int
							union
							select a.pid from pg_stat_activity a
							join blocked b on b.pid = any(pg_blocking_pids(a.pid))
							where a.datname = current_database() and a.wait_event_type = 'Lock'
						)
						select count(*)::int as waiting from blocked where pid <> $1`,
						[holderPid],
					);
					if ((rows[0]?.waiting ?? 0) >= count) return;
					if (Date.now() > deadline) {
						throw new Error(`expected ${count} writers waiting on the invoice`);
					}
					await new Promise((resolve) => setTimeout(resolve, 20));
				}
			};

			const creditBehindLineWrite = async <T>(
				invoiceId: string,
				credit: () => Promise<T>,
			) => {
				const holder = await kit.pool.connect();
				try {
					await holder.query("begin");
					const {
						rows: [holderSession],
					} = await holder.query<{ pid: number }>(
						"select pg_backend_pid() as pid",
					);
					await holder.query(
						"update invoices set updated_at = now() where id = $1",
						[invoiceId],
					);
					const lineWrite = kit.internalAdapter.createInvoiceItem({
						invoice_id: invoiceId,
						description: "Extra seat",
						quantity: 1,
						unit_amount: 5_000,
						currency: Currency.KES,
					});
					await waitForInvoiceLockWaiters(holderSession!.pid, 1);
					const credited = credit();
					await waitForInvoiceLockWaiters(holderSession!.pid, 2);
					await holder.query("commit");
					await Promise.all([lineWrite, credited]);
				} finally {
					holder.release();
				}
			};

			const totalsAndLineSums = async (invoiceId: string) => {
				const { rows: invoices } = await kit.pool.query<{
					subtotal: number;
					tax: number;
					discount: number;
					total: number;
					amount_due: number;
				}>(
					"select subtotal::int, tax::int, discount::int, total::int, amount_due::int from invoices where id = $1",
					[invoiceId],
				);
				const { rows: sums } = await kit.pool.query<{
					subtotal: number;
					tax: number;
					discount: number;
					lines: number;
				}>(
					"select sum(amount)::int as subtotal, sum(tax_amount)::int as tax, sum(discount_amount)::int as discount, count(*)::int as lines from invoice_line_items where invoice_id = $1",
					[invoiceId],
				);
				return { invoice: invoices[0], sums: sums[0] };
			};

			const midPeriodDraft = async () => {
				const subscription = await seedInvoicedSubscription();
				const periodStart = new Date(Date.now() - 10 * DAY_MS);
				const periodEnd = new Date(Date.now() + 20 * DAY_MS);
				await kit.pool.query(
					"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
					[stripPrefix(subscription.id), periodStart, periodEnd],
				);
				await kit.pool.query(
					"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
					[stripPrefix(subscription.id), periodStart, periodEnd],
				);
				const [invoice] = await invoicesOf(subscription.id);
				if (invoice?.status !== InvoiceStatus.DRAFT) {
					throw new Error("the subscription has no draft invoice");
				}
				return { subscription, invoiceId: invoice.id };
			};

			test("a cancel credit keeps the line written before it", async () => {
				const { subscription, invoiceId } = await midPeriodDraft();

				await creditBehindLineWrite(invoiceId, () =>
					cancel(subscription.id, {
						cancel_at_period_end: false,
						prorate: true,
					}),
				);

				const { invoice, sums } = await totalsAndLineSums(invoiceId);
				expect(sums?.lines).toBe(3);
				expect(invoice).toEqual({
					subtotal: sums?.subtotal,
					tax: sums?.tax,
					discount: sums?.discount,
					total:
						(sums?.subtotal ?? 0) + (sums?.tax ?? 0) - (sums?.discount ?? 0),
					amount_due:
						(sums?.subtotal ?? 0) + (sums?.tax ?? 0) - (sums?.discount ?? 0),
				});
			});

			test("an update credit keeps the line written before it", async () => {
				const { subscription, invoiceId } = await midPeriodDraft();
				const cheaper = await seedPlan(10_000);

				await creditBehindLineWrite(invoiceId, () =>
					kit.internalAdapter.updateSubscription(subscription.id, {
						items: [{ price_id: cheaper.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
						metadata: { plan: "basic" },
					}),
				);

				const { invoice, sums } = await totalsAndLineSums(invoiceId);
				expect(sums?.lines).toBe(3);
				expect(invoice).toEqual({
					subtotal: sums?.subtotal,
					tax: sums?.tax,
					discount: sums?.discount,
					total:
						(sums?.subtotal ?? 0) + (sums?.tax ?? 0) - (sums?.discount ?? 0),
					amount_due:
						(sums?.subtotal ?? 0) + (sums?.tax ?? 0) - (sums?.discount ?? 0),
				});
			});

			test("an immediate cancel that leaves out prorate credits the rest of the period", async () => {
				const { subscription, invoiceId } = await midPeriodDraft();

				const answer = await cancel<SubscriptionCancelResponse>(
					subscription.id,
					{ cancel_at_period_end: false },
				);

				expect(answer.status).toBe(SubscriptionStatus.CANCELED);
				expect(answer.proration_credit).toMatchObject({
					invoice_id: `in_${invoiceId}`,
					amount: expect.any(Number),
				});
			});
		});

		test.each([InvoiceStatus.OPEN, InvoiceStatus.PAID])(
			"an always-invoice upgrade bills the rest of a period whose invoice is %s",
			async (cycleStatus) => {
				const subscription = await seedInvoicedSubscription();
				const periodStart = new Date(Date.now() - 10 * DAY_MS);
				const periodEnd = new Date(Date.now() + 20 * DAY_MS);
				await kit.pool.query(
					"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
					[stripPrefix(subscription.id), periodStart, periodEnd],
				);
				await kit.pool.query(
					`update invoices set status = $2::invoice_status, period_start = $3, period_end = $4, finalized_at = now(),
					   number = coalesce(number, 'T' || substr(replace(id::text, '-', ''), 1, 19)),
					   amount_paid = case when $2::text = 'PAID' then total else 0 end,
					   amount_due = case when $2::text = 'PAID' then 0 else total end
					 where subscription_id = $1`,
					[stripPrefix(subscription.id), cycleStatus, periodStart, periodEnd],
				);
				const pricier = await seedPlan(60_000);
				const changedAfter = Date.now();

				await update(subscription.id, {
					items: [{ price_id: pricier.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				const { rows } = await kit.pool.query<{
					status: string;
					period_start: Date;
					period_end: Date;
					total: number;
				}>(
					"select status, period_start, period_end, total::int from invoices where subscription_id = $1 order by created_at",
					[stripPrefix(subscription.id)],
				);
				expect(rows).toHaveLength(2);
				expect(rows[0]).toMatchObject({
					status: cycleStatus,
					period_start: periodStart,
				});
				const proration = rows[1];
				expect(proration?.status).toBe(InvoiceStatus.OPEN);
				expect(proration?.total).toBeGreaterThan(0);
				expect(proration?.period_start.getTime()).toBeGreaterThanOrEqual(
					changedAfter,
				);
				expect(proration?.period_end).toEqual(periodEnd);
			},
		);

		test("an update that only changes items succeeds without a payment method", async () => {
			const subscription = await seedInvoicedSubscription();
			const before = await kit.pool.query<{ updated_at: Date }>(
				"select updated_at from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			const other = await seedPlan(45_000);

			const answer = await update<SubscriptionResponse>(subscription.id, {
				items: [{ price_id: other.id, quantity: 2 }],
				proration_behavior: ProrationBehavior.NONE,
			});

			expect(answer.payment_method_id).toBeNull();
			expect(
				answer.items.map((item) => [item.price.id, item.quantity]),
			).toEqual([[other.id, 2]]);
			const { rows } = await kit.pool.query<{
				price_id: string;
				quantity: number;
			}>(
				"select price_id, quantity from subscription_items where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(rows).toEqual([{ price_id: stripPrefix(other.id), quantity: 2 }]);
			const after = await kit.pool.query<{ updated_at: Date }>(
				"select updated_at from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(after.rows[0]?.updated_at.getTime()).toBeGreaterThan(
				before.rows[0]?.updated_at.getTime() ?? 0,
			);
		});

		describe("a credit never lowers a finalized invoice", () => {
			const midPeriodOpenInvoiceWithChargeInFlight = async () => {
				const subscription = await seedInvoicedSubscription();
				await kit.pool.query(
					"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
					[
						stripPrefix(subscription.id),
						new Date(Date.now() - 12 * DAY_MS),
						new Date(Date.now() + 18 * DAY_MS),
					],
				);
				const [invoice] = await invoicesOf(subscription.id);
				if (!invoice) throw new Error("the subscription has no invoice");
				const finalized = await kit.internalAdapter.finalizeInvoice(invoice.id);
				expect(finalized?.status).toBe(InvoiceStatus.OPEN);
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: finalized?.amount_due ?? 0,
					currency: Currency.KES,
					phone_number: "+254700000000",
					customer_id: subscription.customer_id,
					provider: "DARAJA",
					invoice_id: invoice.id,
					subscription_id: subscription.id,
				});
				await kit.pool.query(
					"update payment_intents set status = 'PROCESSING' where id = $1",
					[stripPrefix(intent.id)],
				);
				return {
					subscription,
					invoiceId: invoice.id,
					charging: intent.amount,
				};
			};

			const invoiceMoney = async (invoiceId: string) => {
				const { rows } = await kit.pool.query<{
					status: string;
					total: number;
					amount_due: number;
					lines: number;
				}>(
					"select status, total::int, amount_due::int, (select count(*)::int from invoice_line_items where invoice_id = invoices.id) as lines from invoices where id = $1",
					[invoiceId],
				);
				return rows[0];
			};

			test("an immediate prorated cancel refuses to lower an open invoice that is being charged", async () => {
				const { subscription, invoiceId, charging } =
					await midPeriodOpenInvoiceWithChargeInFlight();
				const before = await invoiceMoney(invoiceId);

				const failure = await cancel(subscription.id, {
					cancel_at_period_end: false,
					prorate: true,
				}).then(
					() => null,
					(error: Error) =>
						error instanceof EndpointError ? error.cause : error,
				);

				expect(failure).toBeInstanceOf(ApiError);
				if (!(failure instanceof ApiError)) {
					throw new Error("Expected ApiError");
				}
				expect(failure.errorCode).toBe("PRORATION_CREDIT_NOT_SUPPORTED");
				expect(Number(failure.statusCode)).toBe(400);
				expect(failure.message).toContain("Cancel without prorate");
				expect(await invoiceMoney(invoiceId)).toEqual(before);
				expect(before?.amount_due).toBe(charging);
				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from subscriptions where id = $1",
					[stripPrefix(subscription.id)],
				);
				expect(rows[0]?.status).toBe(SubscriptionStatus.ACTIVE);
			});

			test("the adapter refuses the cancel credit too, rather than lowering the open invoice", async () => {
				const { subscription, invoiceId } =
					await midPeriodOpenInvoiceWithChargeInFlight();
				const before = await invoiceMoney(invoiceId);

				await expect(
					kit.internalAdapter.cancelSubscription(subscription.id, {
						cancel_at_period_end: false,
						prorate: true,
					}),
				).rejects.toMatchObject({ code: "PRORATION_CREDIT_NOT_SUPPORTED" });

				expect(await invoiceMoney(invoiceId)).toEqual(before);
			});

			test("a downgrade credit goes to the next invoice instead of the open one", async () => {
				const { subscription, invoiceId } =
					await midPeriodOpenInvoiceWithChargeInFlight();
				const before = await invoiceMoney(invoiceId);
				const cheaper = await seedPlan(10_000);

				await update(subscription.id, {
					items: [{ price_id: cheaper.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				expect(await invoiceMoney(invoiceId)).toEqual(before);
				const { rows } = await kit.pool.query<{
					pending_proration_adjustment: number;
				}>(
					"select pending_proration_adjustment::int as pending_proration_adjustment from subscriptions where id = $1",
					[stripPrefix(subscription.id)],
				);
				expect(rows[0]?.pending_proration_adjustment).toBeLessThan(0);
			});
		});
	},
);
