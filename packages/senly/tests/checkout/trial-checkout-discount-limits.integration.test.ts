import { Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-03-01T00:00:00Z");
const AFTER_TRIAL = new Date("2030-03-16T00:00:00Z");
const PRO_MONTHLY = 150_000;

type Session = { id: string; public_token: string };
type PayResult = { status?: string; error?: { code: string } };

describe.skipIf(skip !== null)(
	"discount limits on trial subscription checkouts (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends object>(
			path: string,
			body: unknown,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const rows = async <T extends Record<string, unknown>>(
			sql: string,
			params: unknown[],
		) => (await app.database.pool.query<T>(sql, params)).rows;

		const setUp = async (limits: Record<string, number>) => {
			seq += 1;
			const clock = await app.clock(`trial discount ${seq}`, START);
			const product = await created<{ id: string }>("/products", {
				name: `Pro ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRO_MONTHLY,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const discount = await created<{ id: string }>("/discounts", {
				code: `SAVE10T${seq}${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
				type: "PERCENTAGE",
				value: 10,
				duration: "FOREVER",
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
				...limits,
			});
			return { clock, price, discount };
		};

		const trialCheckout = async (
			clockId: string,
			priceId: string,
			phone: string,
			code: string,
			customerId?: string,
		) => {
			const customer = customerId
				? { id: customerId }
				: await app.customer(clockId, phone);
			const session = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: customer.id,
				trial_period_days: 14,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: priceId, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
				allow_promotion_codes: true,
			});
			const applied = await app.request<PayResult>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code },
			);
			const paid =
				applied.status === 200
					? await app.request<PayResult>(
							"POST",
							`/checkout/sessions/public/${session.public_token}/pay`,
							{ phone_number: phone },
						)
					: null;
			const subscriptions = await rows<{ id: string; status: string }>(
				"select id, status from subscriptions where customer_id = $1 order by created_at",
				[stripPrefix(customer.id)],
			);
			return {
				customerId: customer.id,
				outcome: !paid
					? `refused ${applied.json.error?.code}`
					: paid.status === 200
						? `paid ${paid.json.status}`
						: `refused ${paid.json.error?.code}`,
				subscriptions,
			};
		};

		it("refuses a second trial on a limit-1 discount while the first trial runs, and accepts one after the first trial is canceled", async () => {
			const { clock, price, discount } = await setUp({ max_uses: 1 });
			const [{ code }] = await rows<{ code: string }>(
				"select code from discounts where id = $1",
				[stripPrefix(discount.id)],
			);

			const first = await trialCheckout(
				clock.id,
				price.id,
				"254711000101",
				code,
			);
			const second = await trialCheckout(
				clock.id,
				price.id,
				"254711000102",
				code,
			);
			await created(
				`/subscriptions/${addPrefix("subscriptions", first.subscriptions[0]!.id)}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			const third = await trialCheckout(
				clock.id,
				price.id,
				"254711000103",
				code,
			);

			expect({
				first: first.outcome,
				second: second.outcome,
				secondSubscriptions: second.subscriptions.length,
				third: third.outcome,
			}).toEqual({
				first: "paid not_required",
				second: "refused DISCOUNT_NOT_APPLICABLE",
				secondSubscriptions: 0,
				third: "paid not_required",
			});
		}, 180_000);

		it("refuses a one-time payment checkout before any charge when a trial holds the last use of the discount", async () => {
			const { clock, price, discount } = await setUp({ max_uses: 1 });
			const [{ code }] = await rows<{ code: string }>(
				"select code from discounts where id = $1",
				[stripPrefix(discount.id)],
			);
			const product = await created<{ id: string }>("/products", {
				name: `Setup fee ${seq}`,
				type: Product.SERVICE,
			});
			const fee = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRO_MONTHLY,
				type: "ONE_TIME",
			});

			const trial = await trialCheckout(
				clock.id,
				price.id,
				"254711000401",
				code,
			);
			const buyer = await app.customer(clock.id, "254711000402");
			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: buyer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: fee.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
				allow_promotion_codes: true,
			});
			const applied = await app.request<PayResult>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code },
			);
			const paymentIntents = await rows<{ id: string }>(
				"select id from payment_intents where customer_id = $1",
				[stripPrefix(buyer.id)],
			);

			expect({
				trial: trial.outcome,
				applied: [applied.status, applied.json.error?.code],
				paymentIntents: paymentIntents.length,
			}).toEqual({
				trial: "paid not_required",
				applied: [422, "DISCOUNT_NOT_APPLICABLE"],
				paymentIntents: 0,
			});
		}, 180_000);

		it("refuses a customer's second trial on a one-use-per-customer discount", async () => {
			const { clock, price, discount } = await setUp({
				max_uses_per_customer: 1,
			});
			const [{ code }] = await rows<{ code: string }>(
				"select code from discounts where id = $1",
				[stripPrefix(discount.id)],
			);

			const first = await trialCheckout(
				clock.id,
				price.id,
				"254711000201",
				code,
			);
			const second = await trialCheckout(
				clock.id,
				price.id,
				"254711000201",
				code,
				first.customerId,
			);

			expect([first.outcome, second.outcome]).toEqual([
				"paid not_required",
				"refused DISCOUNT_NOT_APPLICABLE",
			]);
		}, 180_000);

		it("counts a one-use code held by a trial, and records the code on the redemption when the trial ends", async () => {
			const { clock, price, discount } = await setUp({});
			const codes = await created<{ data: { id: string; code: string }[] }>(
				`/discounts/${discount.id}/codes`,
				{ count: 1, max_uses: 1 },
			);
			const { id: codeId, code } = codes.data[0]!;

			const first = await trialCheckout(
				clock.id,
				price.id,
				"254711000301",
				code,
			);
			const duringTrial = await trialCheckout(
				clock.id,
				price.id,
				"254711000302",
				code,
			);
			await app.advance(clock.id, AFTER_TRIAL);
			const afterTrial = await trialCheckout(
				clock.id,
				price.id,
				"254711000303",
				code,
			);
			const redemptions = await rows<{ discount_code_id: string | null }>(
				"select discount_code_id from discount_redemptions where subscription_id = $1",
				[stripPrefix(first.subscriptions[0]!.id)],
			);

			expect({
				first: first.outcome,
				duringTrial: duringTrial.outcome,
				afterTrial: afterTrial.outcome,
				redemptionCodes: redemptions.map((row) => row.discount_code_id),
			}).toEqual({
				first: "paid not_required",
				duringTrial: "refused DISCOUNT_NOT_APPLICABLE",
				afterTrial: "refused DISCOUNT_NOT_APPLICABLE",
				redemptionCodes: [stripPrefix(codeId)],
			});
		}, 240_000);

		it("answers a double-submitted trial pay with a limit-1 code the way a later pay on the same session answers, with one trial", async () => {
			const { clock, price, discount } = await setUp({ max_uses: 1 });
			const [{ code }] = await rows<{ code: string }>(
				"select code from discounts where id = $1",
				[stripPrefix(discount.id)],
			);
			const phone = "254711000501";
			const customer = await app.customer(clock.id, phone);
			const session = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: customer.id,
				trial_period_days: 14,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
				allow_promotion_codes: true,
			});
			await created(
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code },
			);
			const pay = () =>
				app.request<PayResult>(
					"POST",
					`/checkout/sessions/public/${session.public_token}/pay`,
					{ phone_number: phone },
				);
			const answer = (result: { status: number; json: PayResult }) => ({
				status: result.status,
				outcome: result.json.error?.code ?? result.json.status,
			});

			const internal = app.context.internalAdapter;
			const createSubscription = internal.createSubscription;
			const lockCustomer = internal.lockCustomer;
			const firstInside = Promise.withResolvers<void>();
			const firstHeld = Promise.withResolvers<void>();
			internal.createSubscription = async (...args) => {
				internal.createSubscription = createSubscription;
				firstInside.resolve();
				await firstHeld.promise;
				return createSubscription(...args);
			};
			const firstPay = pay();
			const [first, second] = await (async () => {
				try {
					await firstInside.promise;
					internal.lockCustomer = async (...args) => {
						internal.lockCustomer = lockCustomer;
						firstHeld.resolve();
						await firstPay;
						return lockCustomer(...args);
					};
					return await Promise.all([firstPay, pay()]);
				} finally {
					internal.createSubscription = createSubscription;
					internal.lockCustomer = lockCustomer;
				}
			})();
			const later = await pay();
			const subscriptions = await rows<{ id: string }>(
				"select id from subscriptions where customer_id = $1",
				[stripPrefix(customer.id)],
			);

			expect({
				first: answer(first),
				second: answer(second),
				subscriptions: subscriptions.length,
			}).toEqual({
				first: { status: 200, outcome: "not_required" },
				second: answer(later),
				subscriptions: 1,
			});
			expect(second.status).not.toBe(422);
		}, 180_000);
	},
);
