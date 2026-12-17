import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { updateSubscription } from "@/core/api/routes/subscriptions/index";
import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { SubscriptionResponse } from "@/core/schemas";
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
const DAY_MS = 24 * 60 * 60 * 1000;
const PERIOD_MS = 30 * DAY_MS;
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"discounts on the billed side of a proration (real PostgreSQL)",
	() => {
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
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "discount-proration-billed-basis-test",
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

		let seq = 0;
		const next = () => {
			seq += 1;
			return `${Date.now()}-${seq}`;
		};

		const seedCustomer = (testClockId?: string) => {
			const key = next();
			return kit.internalAdapter.createCustomer({
				email: `billed-basis-${key}@example.com`,
				first_name: "Zawadi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				...(testClockId && { test_clock_id: testClockId }),
			});
		};

		const seedPrice = async (unitAmount: number, productId?: string) => {
			const product =
				productId ??
				(
					await kit.internalAdapter.createProduct(
						productCreateRequestSchema.parse({
							name: `Plan ${next()}`,
							type: Product.SERVICE,
						}),
					)
				).id;
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedDiscount = (
			overrides: Partial<{
				percent_off: number;
				starts_at: number;
				expires_at: number;
			}> = {},
		) =>
			kit.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `BILLED${next().replace("-", "")}`,
					type: Discount.PERCENTAGE,
					percent_off: 25,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					duration: DiscountDuration.FOREVER,
					max_uses_per_customer: 10,
					applies_to_all_products: true,
					applies_to_all_prices: true,
					...overrides,
				}),
			);

		const wholeSeconds = (ms: number) => new Date(Math.floor(ms / 1000) * 1000);

		const placePeriod = async (subscriptionId: string, start: Date) => {
			const end = new Date(start.getTime() + PERIOD_MS);
			await kit.pool.query(
				`update subscriptions set current_period_start = $2, current_period_end = $3,
				 billing_cycle_anchor = $2, status = $4 where id = $1`,
				[stripPrefix(subscriptionId), start, end, SubscriptionStatus.ACTIVE],
			);
			await kit.pool.query(
				`update invoices set period_start = $2, period_end = $3
				 where id = (select id from invoices where subscription_id = $1
				             and proration_purpose is null and status <> 'VOID'
				             order by created_at desc limit 1)`,
				[stripPrefix(subscriptionId), start, end],
			);
		};

		const subscribe = async (priceId: string, customerId?: string) => {
			const customerRef = customerId ?? (await seedCustomer()).id;
			return kit.internalAdapter.createSubscription({
				customer_id: customerRef,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
		};

		type ProrationInvoice = {
			id: string;
			status: string;
			total: number;
			discount: number;
		};

		const prorationInvoices = async (
			subscriptionId: string,
		): Promise<ProrationInvoice[]> => {
			const { rows } = await kit.pool.query<ProrationInvoice>(
				`select id, status, total::int, discount::int from invoices
				 where subscription_id = $1 and proration_purpose is not null
				 order by created_at, id`,
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const periodInvoiceOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				total: number;
			}>(
				`select id, status, total::int from invoices
				 where subscription_id = $1 and proration_purpose is null and status <> 'VOID'
				 order by created_at desc limit 1`,
				[stripPrefix(subscriptionId)],
			);
			return rows[0]!;
		};

		const pendingProration = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ pending: number }>(
				"select pending_proration_adjustment::int as pending from subscriptions where id = $1",
				[stripPrefix(subscriptionId)],
			);
			return rows[0]!.pending;
		};

		const redemptionsOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				invoice_id: string | null;
				discount_amount: number;
			}>(
				`select invoice_id, discount_amount::int from discount_redemptions
				 where subscription_id = $1 order by created_at, id`,
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const setInvoiceStatus = (invoiceId: string, status: "VOID" | "PAID") =>
			status === "VOID"
				? kit.pool.query("update invoices set status = 'VOID' where id = $1", [
						stripPrefix(invoiceId),
					])
				: kit.pool.query(
						`update invoices set status = 'PAID', amount_paid = total, amount_due = 0,
						 paid_at = now(), finalized_at = coalesce(finalized_at, now()),
						 number = coalesce(number, 'T' || substr(replace(id::text, '-', ''), 1, 19))
						 where id = $1`,
						[stripPrefix(invoiceId)],
					);

		const at = (start: Date, offsetMs: number) =>
			fixedClock("billed-basis", new Date(start.getTime() + offsetMs));
		const HALF = PERIOD_MS / 2;
		const QUARTER_LEFT = PERIOD_MS * 0.75;

		const change = (
			subscriptionId: string,
			data: Parameters<
				TestDatabase["internalAdapter"]["updateSubscription"]
			>[1],
		) => kit.internalAdapter.updateSubscription(subscriptionId, data);

		const startPeriod = async (unitAmount: number) => {
			const price = await seedPrice(unitAmount);
			const subscription = await subscribe(price.id);
			const start = wholeSeconds(Date.now());
			await placePeriod(subscription.id, start);
			return { subscription, start };
		};

		describe("a discount attached mid-period with an item change", () => {
			test("ALWAYS_INVOICE bills 250 for the first change and 375 for the next, counting the discounted B as billed", async () => {
				const { subscription, start } = await startPeriod(1000);
				const b = await seedPrice(2000);
				const c = await seedPrice(4000);
				const discount = await seedDiscount();

				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						discount_id: discount.id,
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);
				await runWithClock(at(start, QUARTER_LEFT), () =>
					change(subscription.id, {
						items: [{ price_id: c.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);

				expect(
					(await prorationInvoices(subscription.id)).map(
						(invoice) => invoice.total,
					),
				).toEqual([250, 375]);
			});

			test("canceling with proration instead credits 375", async () => {
				const { subscription, start } = await startPeriod(1000);
				const b = await seedPrice(2000);
				const discount = await seedDiscount();
				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						discount_id: discount.id,
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);
				for (const invoice of await prorationInvoices(subscription.id)) {
					await setInvoiceStatus(invoice.id, "PAID");
				}

				const canceled = await runWithClock(at(start, QUARTER_LEFT), () =>
					kit.internalAdapter.cancelSubscription(subscription.id, {
						cancel_at_period_end: false,
						prorate: true,
					}),
				);

				expect(canceled?.proration_credit?.amount).toBe(375);
			});

			test("CREATE_PRORATIONS holds a pending redemption and adds 375 to the pending adjustment", async () => {
				const { subscription, start } = await startPeriod(1000);
				const b = await seedPrice(2000);
				const c = await seedPrice(4000);
				const discount = await seedDiscount();

				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						discount_id: discount.id,
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					}),
				);
				expect(await pendingProration(subscription.id)).toBe(250);
				expect(
					(await redemptionsOf(subscription.id)).map(
						(redemption) => redemption.invoice_id,
					),
				).toEqual([null]);

				await runWithClock(at(start, QUARTER_LEFT), () =>
					change(subscription.id, {
						items: [{ price_id: c.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					}),
				);

				expect(await pendingProration(subscription.id)).toBe(250 + 375);
			});
		});

		describe("a discount that was never billed", () => {
			test("a voided proration invoice leaves the discount out of the billed side", async () => {
				const { subscription, start } = await startPeriod(1000);
				const b = await seedPrice(2000);
				const c = await seedPrice(4000);
				const discount = await seedDiscount();
				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						discount_id: discount.id,
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);
				const [first] = await prorationInvoices(subscription.id);
				await setInvoiceStatus(first!.id, "VOID");

				await runWithClock(at(start, QUARTER_LEFT), () =>
					change(subscription.id, {
						items: [{ price_id: c.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);

				const live = (await prorationInvoices(subscription.id)).filter(
					(invoice) => invoice.status !== "VOID",
				);
				expect(live.map((invoice) => invoice.total)).toEqual([250]);
			});

			test("a discount attached by a discount-only update is not counted as billed", async () => {
				const { subscription, start } = await startPeriod(1000);
				const b = await seedPrice(2000);
				const discount = await seedDiscount();
				await runWithClock(at(start, HALF / 2), () =>
					change(subscription.id, { discount_id: discount.id }),
				);

				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);

				expect(
					(await prorationInvoices(subscription.id)).map(
						(invoice) => invoice.total,
					),
				).toEqual([250]);
			});

			test("a discount removed and attached again after a voided proration is not counted as billed", async () => {
				const { subscription, start } = await startPeriod(1000);
				const b = await seedPrice(2000);
				const c = await seedPrice(4000);
				const discount = await seedDiscount();
				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						discount_id: discount.id,
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);
				const [first] = await prorationInvoices(subscription.id);
				await setInvoiceStatus(first!.id, "VOID");
				await change(subscription.id, { discount_id: null });
				await change(subscription.id, { discount_id: discount.id });

				await runWithClock(at(start, QUARTER_LEFT), () =>
					change(subscription.id, {
						items: [{ price_id: c.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);

				const live = (await prorationInvoices(subscription.id)).filter(
					(invoice) => invoice.status !== "VOID",
				);
				expect(live.map((invoice) => invoice.total)).toEqual([250]);
			});
		});

		describe("redemptions across renewals and credits", () => {
			const renew = async (subscriptionId: string, start: Date) => {
				const period =
					await kit.internalAdapter.advanceSubscriptionPeriod(subscriptionId);
				if (!period) throw new Error("renewal advanced no period");
				const invoice =
					await kit.internalAdapter.createRenewalInvoice(subscriptionId);
				if (!invoice) throw new Error("renewal created no invoice");
				const renewalStart = new Date(start.getTime() + PERIOD_MS);
				await kit.pool.query(
					`update subscriptions set current_period_start = $2, current_period_end = $3,
					 billing_cycle_anchor = $2 where id = $1`,
					[
						stripPrefix(subscriptionId),
						renewalStart,
						new Date(renewalStart.getTime() + PERIOD_MS),
					],
				);
				await kit.pool.query(
					"update invoices set period_start = $2, period_end = $3 where id = $1",
					[
						stripPrefix(invoice.id),
						renewalStart,
						new Date(renewalStart.getTime() + PERIOD_MS),
					],
				);
				return { invoice, renewalStart };
			};

			test("a downgrade credit placed on a draft period invoice links a redemption counted on the next change", async () => {
				const { subscription, start } = await startPeriod(4000);
				const b = await seedPrice(2000);
				const c = await seedPrice(4000);
				const discount = await seedDiscount();
				const draft = await periodInvoiceOf(subscription.id);
				expect(draft.status).toBe("DRAFT");

				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						discount_id: discount.id,
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);
				expect((await periodInvoiceOf(subscription.id)).total).toBe(2750);
				expect(
					(await redemptionsOf(subscription.id)).map(
						(redemption) => redemption.invoice_id,
					),
				).toEqual([stripPrefix(draft.id)]);

				await runWithClock(at(start, QUARTER_LEFT), () =>
					change(subscription.id, {
						items: [{ price_id: c.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					}),
				);

				expect(
					(await prorationInvoices(subscription.id)).map(
						(invoice) => invoice.total,
					),
				).toEqual([375]);
			});

			test("a voided renewal invoice with a deleted discount and a stale pending redemption credits a downgrade undiscounted", async () => {
				const { subscription, start } = await startPeriod(1000);
				const b = await seedPrice(2000);
				const a = await seedPrice(1000);
				const discount = await seedDiscount();
				await runWithClock(at(start, HALF), () =>
					change(subscription.id, {
						items: [{ price_id: b.id, quantity: 1 }],
						discount_id: discount.id,
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					}),
				);
				const { invoice, renewalStart } = await renew(subscription.id, start);
				await setInvoiceStatus(invoice.id, "VOID");
				await kit.internalAdapter.deleteDiscount(stripPrefix(discount.id));
				const pendingBefore = await pendingProration(subscription.id);

				await runWithClock(at(renewalStart, QUARTER_LEFT), () =>
					change(subscription.id, {
						items: [{ price_id: a.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					}),
				);

				expect((await pendingProration(subscription.id)) - pendingBefore).toBe(
					-250,
				);
			});
		});

		describe("attaching a discount by time (PUT /subscriptions/{id})", () => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const updateSubscriptionRoute = updateSubscription(
				rateLimiters,
			) as DirectEndpoint;

			const update = async (
				id: string,
				body: { discount_id: string },
			): Promise<SubscriptionResponse> => {
				// SAFETY: asResponse: true always resolves to a Web Response.
				const response = (await updateSubscriptionRoute({
					method: "PUT",
					params: { id },
					body,
					context,
					request: new Request("https://merchant.example.com", {
						method: "PUT",
						headers: { "idempotency-key": crypto.randomUUID() },
					}),
					asResponse: true,
				})) as Response;
				// SAFETY: successful PUT /subscriptions/{id} returns a SubscriptionResponse JSON body.
				return (await response.json()) as SubscriptionResponse;
			};

			const subscriptionOnClock = async (frozenAt: Date) => {
				const clock = await kit.internalAdapter.createTestClock({
					name: `discount window ${next()}`,
					frozen_time: wholeSeconds(frozenAt.getTime()),
				});
				const customer = await seedCustomer(clock.id);
				const price = await seedPrice(1000);
				return subscribe(price.id, customer.id);
			};

			test("a clock past expires_at rejects the discount with DISCOUNT_EXPIRED", async () => {
				const nowSeconds = Math.floor(Date.now() / 1000);
				const discount = await seedDiscount({
					expires_at: nowSeconds + 86_400,
				});
				const subscription = await subscriptionOnClock(
					new Date(Date.now() + 10 * DAY_MS),
				);

				const failure = await update(subscription.id, {
					discount_id: discount.id,
				}).then(
					() => null,
					(error: Error) =>
						error instanceof EndpointError ? error.cause : error,
				);

				if (!(failure instanceof ApiError)) {
					throw new Error(`expected an ApiError, got ${String(failure)}`);
				}
				expect({
					code: failure.errorCode,
					status: Number(failure.statusCode),
				}).toEqual({ code: "DISCOUNT_EXPIRED", status: 400 });
			});

			test("a clock past starts_at accepts a discount whose start is still ahead of real time", async () => {
				const nowSeconds = Math.floor(Date.now() / 1000);
				const discount = await seedDiscount({
					starts_at: nowSeconds + 5 * 86_400,
				});
				const subscription = await subscriptionOnClock(
					new Date(Date.now() + 10 * DAY_MS),
				);

				const updated = await update(subscription.id, {
					discount_id: discount.id,
				});

				expect(updated.discount_id).toBe(discount.id);
			});
		});
	},
);
