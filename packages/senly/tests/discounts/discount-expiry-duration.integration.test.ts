import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { SubscriptionCreateInput } from "@/core/types/context";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";

import {
	billingAppUnavailable,
	startBillingApp,
	type BillingApp,
} from "./billing-app";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json | undefined };

type Subscription = { id: string; status: string };
type Invoice = {
	id: string;
	total: number;
	discount: number;
	period: { start: number | null; end: number | null };
};
type PaymentIntent = { id: string };
type ApiFailure = { error: { code: string; status: number } };

const PRO_MONTHLY = 150_000;
const KES_1_350 = 135_000;
const KES_1_500 = 150_000;
const unix = (iso: string) => Date.parse(iso) / 1000;
const day = (seconds: number | null) =>
	new Date((seconds ?? 0) * 1000).toISOString().slice(0, 10);

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;

describeLive(
	"discount expiry, start and duration (PostgreSQL, test clock)",
	() => {
		let app: BillingApp;
		let priceId: string;
		let seq = 0;

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			app = await startBillingApp("pg");
			const product = await created<{ id: string }>("/products", {
				name: "Pro",
				type: Product.SERVICE,
			});
			priceId = (
				await created<{ id: string }>("/prices", {
					product_id: product.id,
					unit_amount: PRO_MONTHLY,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: BillingInterval.MONTH,
					billing_interval_count: 1,
				})
			).id;
		}, 300_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await app?.teardown();
		}, 120_000);

		const clocks = () => app.clocks!;

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const newDiscount = (extra: JsonObject = {}) => {
			seq += 1;
			return created<{ id: string }>("/discounts", {
				code: `SAVE10-${seq}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
				type: "PERCENTAGE",
				percent_off: 10,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
				...extra,
			});
		};

		const customerAt = async (at: string) => {
			seq += 1;
			const clock = await clocks().clock(`discount ${seq}`, new Date(at));
			const phone = `2547${String(seq).padStart(8, "0")}`;
			const customer = await clocks().customer(clock.id, phone);
			return { clock, customer, phone };
		};

		const invoicesOf = async (subscriptionId: string) => {
			const result = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			expect(result.status, JSON.stringify(result.json)).toBe(200);
			return result.json.data
				.map((invoice) => ({
					periodStart: day(invoice.period.start),
					total: invoice.total,
				}))
				.sort((a, b) => a.periodStart.localeCompare(b.periodStart));
		};

		const startPaidSubscription = async (at: string, discountId: string) => {
			const { clock, customer, phone } = await customerAt(at);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				payment_method_id: method.id,
				discount_id: discountId,
			});
			const intents = await app.request<{ data: PaymentIntent[] }>(
				"GET",
				`/payment_intents?customer_id=${customer.id}&limit=100`,
			);
			const intentId = intents.json.data[0]!.id;
			await created(`/payment_intents/${intentId}/confirm`, {});
			await clocks().waitFor(
				async () =>
					(
						await app.request<Subscription>(
							"GET",
							`/subscriptions/${subscription.id}`,
						)
					).json,
				(row) => row.status === "ACTIVE",
			);
			return { clock, customer, subscription, intentId };
		};

		const renewMonthly = async (
			clockId: string,
			from: { year: number; month: number },
			count: number,
		) => {
			for (let step = 1; step <= count; step += 1) {
				const index = from.month - 1 + step;
				const year = from.year + Math.floor(index / 12);
				const month = String((index % 12) + 1).padStart(2, "0");
				await clocks().advance(
					clockId,
					new Date(`${year}-${month}-15T01:00:00Z`),
				);
			}
		};

		const subscribeOnClock = async (at: string, discountId: string) => {
			const { customer } = await customerAt(at);
			return app.request<Subscription & ApiFailure>("POST", "/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
				discount_id: discountId,
			});
		};

		const redemptionCount = async (discountId: string) => {
			const [row] = await app.rows<{ n: number | string }>(
				"select count(*) as n from discount_redemptions where discount_id = ?",
				[stripPrefix(discountId)],
			);
			return Number(row?.n);
		};

		const subscribeAtInstant = async (at: Date, discountId: string) => {
			seq += 1;
			const customer = await created<{ id: string }>("/customers", {
				email: `instant-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			// SAFETY: createSubscription fills defaulted SubscriptionCreateRequest fields at runtime.
			const subscriptionInput = {
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
				discount_id: discountId,
				cancel_at_period_end: false,
			} as SubscriptionCreateInput;
			const subscription = await runWithClock(fixedClock("instant", at), () =>
				app.context.internalAdapter.createSubscription(subscriptionInput),
			);
			return {
				total: (await invoicesOf(subscription.id))[0]?.total,
				redemptions: await redemptionCount(discountId),
			};
		};

		describe("expiry and start time", () => {
			const START = "2030-03-01T00:00:00Z";
			const EXPIRY = "2030-03-31T00:00:00Z";
			const window = () => ({
				starts_at: unix(START),
				expires_at: unix(EXPIRY),
			});

			it("is accepted 1 ms before its expiry time and refused at its expiry time", async () => {
				const before = await newDiscount(window());
				const at = await newDiscount(window());
				const expiryMs = Date.parse(EXPIRY);

				const oneMsBefore = await subscribeAtInstant(
					new Date(expiryMs - 1),
					before.id,
				);
				const atExpiry = await subscribeAtInstant(new Date(expiryMs), at.id);

				expect({ oneMsBefore, atExpiry }).toEqual({
					oneMsBefore: { total: KES_1_350, redemptions: 1 },
					atExpiry: { total: KES_1_500, redemptions: 0 },
				});
			}, 120_000);

			it("is accepted at its start time and refused 1 ms before it", async () => {
				const at = await newDiscount(window());
				const before = await newDiscount(window());
				const startMs = Date.parse(START);

				const atStart = await subscribeAtInstant(new Date(startMs), at.id);
				const oneMsBefore = await subscribeAtInstant(
					new Date(startMs - 1),
					before.id,
				);

				expect({ atStart, oneMsBefore }).toEqual({
					atStart: { total: KES_1_350, redemptions: 1 },
					oneMsBefore: { total: KES_1_500, redemptions: 0 },
				});
			}, 120_000);

			it("through the API is accepted 1 second before its expiry time and refused with DISCOUNT_EXPIRED at it", async () => {
				const discount = await newDiscount(window());

				const justBefore = await subscribeOnClock(
					"2030-03-30T23:59:59Z",
					discount.id,
				);
				const atExpiry = await subscribeOnClock(EXPIRY, discount.id);

				expect({
					justBefore: justBefore.status,
					atExpiry: [atExpiry.status, atExpiry.json.error?.code],
				}).toEqual({
					justBefore: 201,
					atExpiry: [400, "DISCOUNT_EXPIRED"],
				});
			}, 180_000);

			it("through the API is accepted at its start time and refused with DISCOUNT_NOT_STARTED 1 second before it", async () => {
				const discount = await newDiscount(window());

				const atStart = await subscribeOnClock(START, discount.id);
				const justBefore = await subscribeOnClock(
					"2030-02-28T23:59:59Z",
					discount.id,
				);

				expect({
					atStart: atStart.status,
					justBefore: [justBefore.status, justBefore.json.error?.code],
				}).toEqual({
					atStart: 201,
					justBefore: [400, "DISCOUNT_NOT_STARTED"],
				});
			}, 180_000);
		});

		describe("duration over renewals", () => {
			it("a code repeating for 3 months from 15 Jan gives KES 1,350 invoices on 15 Jan, 15 Feb and 15 Mar and KES 1,500 on 15 Apr", async () => {
				const discount = await newDiscount({
					duration: "REPEATING",
					duration_in_months: 3,
				});
				const { clock, subscription } = await startPaidSubscription(
					"2030-01-15T00:00:00Z",
					discount.id,
				);

				await renewMonthly(clock.id, { year: 2030, month: 1 }, 3);

				expect(await invoicesOf(subscription.id)).toEqual([
					{ periodStart: "2030-01-15", total: KES_1_350 },
					{ periodStart: "2030-02-15", total: KES_1_350 },
					{ periodStart: "2030-03-15", total: KES_1_350 },
					{ periodStart: "2030-04-15", total: KES_1_500 },
				]);
			}, 300_000);

			it("a code that applies once gives KES 1,350 and then KES 1,500", async () => {
				const discount = await newDiscount({ duration: "ONCE" });
				const { clock, subscription } = await startPaidSubscription(
					"2030-01-15T00:00:00Z",
					discount.id,
				);

				await renewMonthly(clock.id, { year: 2030, month: 1 }, 2);

				expect(
					(await invoicesOf(subscription.id)).map((invoice) => invoice.total),
				).toEqual([KES_1_350, KES_1_500, KES_1_500]);
			}, 300_000);

			it("a code that applies forever gives KES 1,350 on each of 12 renewals", async () => {
				const discount = await newDiscount({ duration: "FOREVER" });
				const { clock, subscription } = await startPaidSubscription(
					"2030-01-15T00:00:00Z",
					discount.id,
				);

				await renewMonthly(clock.id, { year: 2030, month: 1 }, 12);

				const invoices = await invoicesOf(subscription.id);
				expect(invoices).toHaveLength(13);
				expect(invoices.map((invoice) => invoice.total)).toEqual(
					Array.from({ length: 13 }, () => KES_1_350),
				);
			}, 600_000);
		});

		describe("a limit-1 code after its invoice is refunded or credited", () => {
			const refundInFull = async (intentId: string) => {
				await clocks().waitFor(
					async () =>
						(
							await app.request<{
								latest_attempt: {
									payment_line: { text: string } | null;
								} | null;
							}>("GET", `/payment_intents/${intentId}`)
						).json,
					(intent) => Boolean(intent.latest_attempt?.payment_line?.text),
				);
				const pending = await created<{ id: string }>("/refunds", {
					payment_intent_id: intentId,
				});
				await created(`/refunds/${pending.id}/process`, {});
				await clocks().waitFor(
					async () =>
						(
							await app.request<{ status: string }>(
								"GET",
								`/refunds/${pending.id}`,
							)
						).json,
					(row) => row.status === "SUCCEEDED",
				);
			};

			const creditInFull = async (subscriptionId: string) => {
				const listed = await app.request<{
					data: { id: string; total: number }[];
				}>("GET", `/invoices?subscription_id=${subscriptionId}&limit=100`);
				const [invoice] = listed.json.data;
				await created("/credit_notes", {
					invoice_id: invoice!.id,
					amount: invoice!.total,
					outcome: "CUSTOMER_BALANCE",
				});
			};

			it("stays used up when its invoice is fully refunded or fully credited, and the next use is refused", async () => {
				const outcomes: {
					how: "refund" | "credit note";
					status: number;
					code: string | undefined;
					redemptions: number;
				}[] = [];
				for (const how of ["refund", "credit note"] as const) {
					const discount = await newDiscount({ max_uses: 1 });
					const { subscription, intentId } = await startPaidSubscription(
						"2030-01-15T00:00:00Z",
						discount.id,
					);
					expect(await invoicesOf(subscription.id)).toEqual([
						{ periodStart: "2030-01-15", total: KES_1_350 },
					]);
					if (how === "refund") await refundInFull(intentId);
					else await creditInFull(subscription.id);

					const next = await subscribeOnClock(
						"2030-01-16T00:00:00Z",
						discount.id,
					);
					outcomes.push({
						how,
						status: next.status,
						code: next.json.error?.code,
						redemptions: await redemptionCount(discount.id),
					});
				}

				expect(outcomes).toEqual([
					{
						how: "refund",
						status: 400,
						code: "DISCOUNT_MAX_USES_REACHED",
						redemptions: 1,
					},
					{
						how: "credit note",
						status: 400,
						code: "DISCOUNT_MAX_USES_REACHED",
						redemptions: 1,
					},
				]);
			}, 300_000);
		});
	},
);
