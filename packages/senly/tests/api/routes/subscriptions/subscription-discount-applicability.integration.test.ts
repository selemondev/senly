import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { voidInvoice } from "@/core/api/routes/invoices/index";
import {
	createSubscription,
	updateSubscription,
} from "@/core/api/routes/subscriptions/index";
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import type {
	DiscountCreateRequest,
	SubscriptionResponse,
} from "@/core/schemas";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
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
const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

describe.skipIf(skip !== null)(
	"subscription discount applicability (real PostgreSQL)",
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
				requestId: "subscription-discount-applicability-test",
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
				body?: UnknownRecord;
				params?: Record<string, string>;
			},
		): Promise<T> => {
			// SAFETY: passing asResponse: true makes the better-call endpoint resolve to a Response.
			const response = (await endpoint({
				...input,
				context,
				request: new Request("https://merchant.example.com", {
					method: input.method,
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: the route returns JSON matching the caller's expected response type T.
			return (await response.json()) as T;
		};

		const create = (body: UnknownRecord) => {
			// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
			const endpoint = createSubscription(rateLimiters) as DirectEndpoint;
			return invoke<SubscriptionResponse>(endpoint, {
				method: "POST",
				body: {
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					...body,
				},
			});
		};

		const update = (id: string, body: UnknownRecord) => {
			// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
			const endpoint = updateSubscription(rateLimiters) as DirectEndpoint;
			return invoke<SubscriptionResponse>(endpoint, {
				method: "PUT",
				params: { id },
				body,
			});
		};

		const expectRejected = async <T>(promise: Promise<T>, code: string) => {
			try {
				await promise;
			} catch (error) {
				const failure = error instanceof EndpointError ? error.cause : error;
				if (!(failure instanceof ApiError)) {
					throw new Error(`expected an ApiError, got ${String(failure)}`);
				}
				expect({
					code: failure.errorCode,
					status: Number(failure.statusCode),
				}).toEqual({ code, status: 400 });
				return;
			}
			throw new Error("expected an ApiError, got null");
		};

		let seq = 0;
		const seedPlan = async (unitAmount: number) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Discount plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			return { product, price };
		};

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `discount-rules-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedDiscount = (overrides: Partial<DiscountCreateRequest>) => {
			seq += 1;
			return kit.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `RULES${Date.now()}${seq}`,
					type: Discount.PERCENTAGE,
					percent_off: 100,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					max_uses_per_customer: 10,
					...overrides,
				}),
			);
		};

		const redemptionsOf = async (discountId: string) => {
			const { rows } = await kit.pool.query<{ n: string }>(
				"select count(*)::text as n from discount_redemptions where discount_id = $1",
				[stripPrefix(discountId)],
			);
			return Number(rows[0]?.n ?? 0);
		};

		const subscriptionsOf = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ n: string }>(
				"select count(*)::text as n from subscriptions where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.n ?? 0);
		};

		const firstInvoiceOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				discount: string;
				total: string;
			}>(
				"select discount, total from invoices where subscription_id = $1 order by created_at limit 1",
				[stripPrefix(subscriptionId)],
			);
			const row = rows[0];
			return (
				row && { discount: Number(row.discount), total: Number(row.total) }
			);
		};

		describe("create", () => {
			test("product-restricted discount is refused for another product", async () => {
				const planA = await seedPlan(10_000);
				const planB = await seedPlan(10_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					product_ids: [planB.product.id],
				});

				await expectRejected(
					create({
						customer_id: customer.id,
						items: [{ price_id: planA.price.id, quantity: 1 }],
						discount_id: discount.id,
					}),
					"DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
				);
				expect(await subscriptionsOf(customer.id)).toBe(0);
				expect(await redemptionsOf(discount.id)).toBe(0);
			});

			test("price-restricted discount is refused for another price", async () => {
				const planA = await seedPlan(10_000);
				const planB = await seedPlan(10_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					price_ids: [planB.price.id],
				});

				await expectRejected(
					create({
						customer_id: customer.id,
						items: [{ price_id: planA.price.id, quantity: 1 }],
						discount_id: discount.id,
					}),
					"DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
				);
				expect(await subscriptionsOf(customer.id)).toBe(0);
			});

			test("customer-restricted discount is refused for other customers", async () => {
				const plan = await seedPlan(10_000);
				const allowed = await seedCustomer();
				const other = await seedCustomer();
				const discount = await seedDiscount({
					applies_to_all_customers: false,
					customer_ids: [allowed.id],
				});

				await expectRejected(
					create({
						customer_id: other.id,
						items: [{ price_id: plan.price.id, quantity: 1 }],
						discount_id: discount.id,
					}),
					"DISCOUNT_NOT_APPLICABLE_TO_CUSTOMER",
				);
				expect(await subscriptionsOf(other.id)).toBe(0);

				const subscription = await create({
					customer_id: allowed.id,
					items: [{ price_id: plan.price.id, quantity: 1 }],
					discount_id: discount.id,
				});
				expect(await firstInvoiceOf(subscription.id)).toEqual({
					discount: 10_000,
					total: 0,
				});
			});

			test("first-time-only discount is refused for a customer with a prior purchase", async () => {
				const plan = await seedPlan(10_000);
				const returning = await seedCustomer();
				const newcomer = await seedCustomer();
				await kit.pool.query(
					"insert into payment_intents (currency, id, customer_id, amount, status, completed_at, updated_at) values ('KES', $1, $2, 500, 'SUCCEEDED', now(), now())",
					[randomUUID(), stripPrefix(returning.id)],
				);
				const discount = await seedDiscount({
					first_time_customer_only: true,
				});

				await expectRejected(
					create({
						customer_id: returning.id,
						items: [{ price_id: plan.price.id, quantity: 1 }],
						discount_id: discount.id,
					}),
					"DISCOUNT_FIRST_TIME_CUSTOMER_ONLY",
				);

				const subscription = await create({
					customer_id: newcomer.id,
					items: [{ price_id: plan.price.id, quantity: 1 }],
					discount_id: discount.id,
				});
				expect(await firstInvoiceOf(subscription.id)).toEqual({
					discount: 10_000,
					total: 0,
				});
			});

			test("product-restricted discount still applies to its own product", async () => {
				const plan = await seedPlan(10_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					percent_off: 50,
					product_ids: [plan.product.id],
				});

				const subscription = await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id, quantity: 1 }],
					discount_id: discount.id,
				});
				expect(await firstInvoiceOf(subscription.id)).toEqual({
					discount: 5_000,
					total: 5_000,
				});
			});

			test("a discount created with default scope applies to any product", async () => {
				const plan = await seedPlan(10_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({ percent_off: 50 });

				const subscription = await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id, quantity: 1 }],
					discount_id: discount.id,
				});
				expect(await firstInvoiceOf(subscription.id)).toEqual({
					discount: 5_000,
					total: 5_000,
				});
			});
		});

		describe("update", () => {
			test("attaching a product-restricted discount to another product is refused", async () => {
				const planA = await seedPlan(10_000);
				const planB = await seedPlan(10_000);
				const customer = await seedCustomer();
				const subscription = await create({
					customer_id: customer.id,
					items: [{ price_id: planA.price.id, quantity: 1 }],
				});
				const discount = await seedDiscount({
					product_ids: [planB.product.id],
				});

				await expectRejected(
					update(subscription.id, { discount_id: discount.id }),
					"DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
				);
				const { rows } = await kit.pool.query<{ discount_id: string | null }>(
					"select discount_id from subscriptions where id = $1",
					[stripPrefix(subscription.id)],
				);
				expect(rows[0]?.discount_id).toBeNull();
			});

			test("the discount is checked against the items in the same update", async () => {
				const planA = await seedPlan(10_000);
				const planB = await seedPlan(10_000);
				const customer = await seedCustomer();
				const subscription = await create({
					customer_id: customer.id,
					items: [{ price_id: planA.price.id, quantity: 1 }],
				});
				const discount = await seedDiscount({
					product_ids: [planA.product.id],
				});

				await expectRejected(
					update(subscription.id, {
						discount_id: discount.id,
						items: [{ price_id: planB.price.id, quantity: 1 }],
					}),
					"DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
				);
			});

			test("customer-restricted discount is refused for other customers", async () => {
				const plan = await seedPlan(10_000);
				const allowed = await seedCustomer();
				const other = await seedCustomer();
				const subscription = await create({
					customer_id: other.id,
					items: [{ price_id: plan.price.id, quantity: 1 }],
				});
				const discount = await seedDiscount({
					applies_to_all_customers: false,
					customer_ids: [allowed.id],
				});

				await expectRejected(
					update(subscription.id, { discount_id: discount.id }),
					"DISCOUNT_NOT_APPLICABLE_TO_CUSTOMER",
				);
			});
		});

		describe("eligibility per item", () => {
			test("marks only the items whose product the discount covers", async () => {
				const planA = await seedPlan(10_000);
				const planB = await seedPlan(4_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					percent_off: 50,
					product_ids: [planA.product.id],
				});

				const result = await resolveDiscountApplicability(kit.adapter, {
					discount_id: discount.id,
					customer_id: customer.id,
					items: [
						{ price_id: planA.price.id, product_id: planA.product.id },
						{ price_id: planB.price.id, product_id: planB.product.id },
					],
				});
				expect(result).toEqual({ applicable: true, eligible: [true, false] });
			});

			test("requires both product and price scopes when both are set", async () => {
				const planA = await seedPlan(10_000);
				const planB = await seedPlan(4_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					product_ids: [planA.product.id, planB.product.id],
					price_ids: [planB.price.id],
				});

				const result = await resolveDiscountApplicability(kit.adapter, {
					discount_id: discount.id,
					customer_id: customer.id,
					items: [
						{ price_id: planA.price.id, product_id: planA.product.id },
						{ price_id: planB.price.id, product_id: planB.product.id },
					],
				});
				expect(result).toEqual({ applicable: true, eligible: [false, true] });
			});
		});

		describe("validity at attach", () => {
			const HOUR_MS = 60 * 60 * 1000;

			const setWindow = async (
				discountId: string,
				window: { starts_at?: Date; expires_at?: Date },
			) => {
				await kit.pool.query(
					"update discounts set starts_at = $2, expires_at = $3 where id = $1",
					[
						stripPrefix(discountId),
						window.starts_at ?? null,
						window.expires_at ?? null,
					],
				);
			};

			test("an expired discount is refused on create and no subscription is written", async () => {
				const plan = await seedPlan(20_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({ percent_off: 50 });
				await setWindow(discount.id, {
					expires_at: new Date(Date.now() - HOUR_MS),
				});

				await expectRejected(
					create({
						customer_id: customer.id,
						items: [{ price_id: plan.price.id }],
						discount_id: discount.id,
					}),
					"DISCOUNT_EXPIRED",
				);
				expect(await subscriptionsOf(customer.id)).toBe(0);
			});

			test("a discount that expires in an hour still attaches", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({ percent_off: 50 });
				await setWindow(discount.id, {
					expires_at: new Date(Date.now() + HOUR_MS),
				});

				const subscription = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});

				expect((await firstInvoiceOf(subscription.id))?.total).toBe(10_000);
			});

			test("a discount whose starts_at is in the future is refused on create", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({ percent_off: 50 });
				await setWindow(discount.id, {
					starts_at: new Date(Date.now() + 30 * 24 * HOUR_MS),
				});

				await expectRejected(
					create({
						customer_id: (await seedCustomer()).id,
						items: [{ price_id: plan.price.id }],
						discount_id: discount.id,
					}),
					"DISCOUNT_NOT_STARTED",
				);
			});

			test("a discount at its max_uses is refused on create", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({ percent_off: 50, max_uses: 1 });
				await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});

				await expectRejected(
					create({
						customer_id: (await seedCustomer()).id,
						items: [{ price_id: plan.price.id }],
						discount_id: discount.id,
					}),
					"DISCOUNT_MAX_USES_REACHED",
				);
			});

			test("a customer at the discount's max_uses_per_customer is refused on create", async () => {
				const plan = await seedPlan(20_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					percent_off: 50,
					max_uses_per_customer: 1,
				});
				await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});

				await expectRejected(
					create({
						customer_id: customer.id,
						items: [{ price_id: plan.price.id }],
						discount_id: discount.id,
					}),
					"DISCOUNT_CUSTOMER_LIMIT_REACHED",
				);
			});

			test("attaching an expired discount on update is refused and the subscription keeps no discount", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({ percent_off: 50 });
				await setWindow(discount.id, {
					expires_at: new Date(Date.now() - HOUR_MS),
				});
				const subscription = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
				});

				await expectRejected(
					update(subscription.id, { discount_id: discount.id }),
					"DISCOUNT_EXPIRED",
				);
				const { rows } = await kit.pool.query<{ discount_id: string | null }>(
					"select discount_id from subscriptions where id = $1",
					[stripPrefix(subscription.id)],
				);
				expect(rows[0]?.discount_id).toBeNull();
			});

			test("resending the discount a subscription already redeemed is accepted on update", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({
					percent_off: 50,
					max_uses: 1,
					max_uses_per_customer: 1,
				});
				const subscription = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});

				const updated = await update(subscription.id, {
					discount_id: discount.id,
				});

				expect(stripPrefix(updated.discount_id ?? "")).toBe(
					stripPrefix(discount.id),
				);
			});

			test("re-adding a discount the subscription already redeemed is accepted after it was removed", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({
					percent_off: 50,
					max_uses: 1,
					max_uses_per_customer: 1,
				});
				const subscription = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});
				await update(subscription.id, { discount_id: null });

				const restored = await update(subscription.id, {
					discount_id: discount.id,
				});

				expect({
					discount_id: stripPrefix(restored.discount_id ?? ""),
					redemptions: await redemptionsOf(discount.id),
				}).toEqual({ discount_id: stripPrefix(discount.id), redemptions: 1 });
			});

			test("re-adding a discount the subscription already redeemed is refused once it expired", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({ percent_off: 50 });
				const subscription = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});
				await update(subscription.id, { discount_id: null });
				await setWindow(discount.id, {
					expires_at: new Date(Date.now() - HOUR_MS),
				});

				await expectRejected(
					update(subscription.id, { discount_id: discount.id }),
					"DISCOUNT_EXPIRED",
				);
			});

			test("another subscription of the same customer is still refused at max_uses_per_customer", async () => {
				const plan = await seedPlan(20_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					percent_off: 50,
					max_uses_per_customer: 1,
				});
				await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});
				const other = await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id }],
				});

				await expectRejected(
					update(other.id, { discount_id: discount.id }),
					"DISCOUNT_CUSTOMER_LIMIT_REACHED",
				);
			});
		});

		describe("void", () => {
			const voidFirstInvoiceOf = async (subscriptionId: string) => {
				const { rows } = await kit.pool.query<{ id: string }>(
					"select id from invoices where subscription_id = $1 order by created_at limit 1",
					[stripPrefix(subscriptionId)],
				);
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
				const endpoint = voidInvoice(rateLimiters) as DirectEndpoint;
				const voided = await invoke<{ status: string }>(endpoint, {
					method: "POST",
					params: { id: addPrefix("invoices", rows[0]!.id) },
				});
				expect(voided.status).toBe("VOID");
			};

			test("voiding the only invoice that redeemed a max_uses=1 discount frees it for the next customer", async () => {
				const plan = await seedPlan(20_000);
				const discount = await seedDiscount({ percent_off: 50, max_uses: 1 });
				const first = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});
				expect((await firstInvoiceOf(first.id))?.total).toBe(10_000);

				await voidFirstInvoiceOf(first.id);
				const second = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});

				expect({
					secondTotal: (await firstInvoiceOf(second.id))?.total,
					redemptions: await redemptionsOf(discount.id),
				}).toEqual({ secondTotal: 10_000, redemptions: 1 });
			});

			test("voiding a customer's discounted invoice frees that customer's max_uses_per_customer slot", async () => {
				const plan = await seedPlan(20_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({
					percent_off: 50,
					max_uses_per_customer: 1,
				});
				const first = await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});

				await voidFirstInvoiceOf(first.id);
				const second = await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});

				expect({
					secondTotal: (await firstInvoiceOf(second.id))?.total,
					redemptions: await redemptionsOf(discount.id),
				}).toEqual({ secondTotal: 10_000, redemptions: 1 });
			});

			test("voiding an invoice that redeemed nothing keeps the customer's other redemptions", async () => {
				const plan = await seedPlan(20_000);
				const other = await seedPlan(5_000);
				const customer = await seedCustomer();
				const discount = await seedDiscount({ percent_off: 50, max_uses: 1 });
				await create({
					customer_id: customer.id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});
				const undiscounted = await create({
					customer_id: customer.id,
					items: [{ price_id: other.price.id }],
				});

				await voidFirstInvoiceOf(undiscounted.id);

				expect(await redemptionsOf(discount.id)).toBe(1);
			});

			const renew = async (subscriptionId: string) => {
				expect(
					await kit.internalAdapter.advanceSubscriptionPeriod(subscriptionId),
				).not.toBeNull();
				const invoice =
					await kit.internalAdapter.createRenewalInvoice(subscriptionId);
				if (!invoice) throw new Error("renewal created no invoice");
				return invoice;
			};

			test("voiding the first discounted invoice after a renewal used the discount keeps its duration and slot", async () => {
				const plan = await seedPlan(10_000);
				const discount = await seedDiscount({
					percent_off: 50,
					max_uses: 1,
					duration: DiscountDuration.REPEATING,
					duration_in_months: 2,
				});
				const subscription = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});
				const second = await renew(subscription.id);

				await voidFirstInvoiceOf(subscription.id);
				const redemptionsAfterVoid = await redemptionsOf(discount.id);
				const third = await renew(subscription.id);

				expect({
					second: second.discount,
					redemptionsAfterVoid,
					third: third.discount,
				}).toEqual({ second: 5000, redemptionsAfterVoid: 1, third: 0 });
			});

			test("voiding every invoice that used a subscription's discount frees its slot", async () => {
				const plan = await seedPlan(10_000);
				const discount = await seedDiscount({
					percent_off: 50,
					max_uses: 1,
					duration: DiscountDuration.FOREVER,
				});
				const subscription = await create({
					customer_id: (await seedCustomer()).id,
					items: [{ price_id: plan.price.id }],
					discount_id: discount.id,
				});
				const second = await renew(subscription.id);

				await voidFirstInvoiceOf(subscription.id);
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
				const endpoint = voidInvoice(rateLimiters) as DirectEndpoint;
				await invoke<{ status: string }>(endpoint, {
					method: "POST",
					params: { id: second.id },
				});

				expect(await redemptionsOf(discount.id)).toBe(0);
			});
		});
	},
);
