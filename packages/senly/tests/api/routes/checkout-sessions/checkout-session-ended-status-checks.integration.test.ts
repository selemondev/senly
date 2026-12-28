import { paymentErrorFor } from "@senly/errors";
import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import { Currency, PaymentIntentStatus, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { noteLivePromptAttempt } from "@/core/payments/attempts/attempt-rounds";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

import { seedStkRound } from "../../../support/stk-prompt-attempts";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const NO_RESPONSE_PHONE = "254708000003";
const MINUTE = 60_000;

type Session = { id: string; public_token: string };
type ErrorBody = { error: { code: string } };

describe.skipIf(skip !== null)(
	"a checkout session whose STK status checks have ended (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonObject,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const openSessionWithPendingPrompt = async () => {
			seq += 1;
			const clock = await app.clock(`ended checks ${seq}`, START);
			const customer = await app.customer(
				clock.id,
				`25471300${String(seq).padStart(4, "0")}`,
			);
			const product = await created("/products", {
				name: `Field guide ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created("/prices", {
				product_id: product.id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			const code = `SAVE${seq}${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
			await created("/discounts", {
				code,
				type: "FIXED_AMOUNT",
				amount_off: 10_000,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
				allow_promotion_codes: true,
			});
			const first = await pay(session.public_token);
			expect(first.status, JSON.stringify(first.json)).toBe(202);
			const [intent] = await intentsFor(session.id);
			expect(intent?.status).toBe(PaymentIntentStatus.PROCESSING);
			await app.waitFor(
				async () =>
					(
						await app.database.pool.query<{
							provider_transaction_id: string | null;
						}>(
							"select a.provider_reference as provider_transaction_id from payment_intents pi left join payment_attempts a on a.id = pi.latest_attempt_id where pi.id = $1",
							[intent!.id],
						)
					).rows[0]?.provider_transaction_id ?? null,
				(reference) => reference !== null,
			);
			return { clock, session, code, intentId: intent!.id };
		};

		const pay = <T = JsonObject>(token: string) =>
			app.request<T>("POST", `/checkout/sessions/public/${token}/pay`, {
				phone_number: NO_RESPONSE_PHONE,
			});

		const applyCode = <T = JsonObject>(token: string, code: string) =>
			app.request<T>("POST", `/checkout/sessions/public/${token}/discount`, {
				code,
			});

		const intentsFor = async (sessionId: string) =>
			(
				await app.database.pool.query<{ id: string; status: string }>(
					`select id, status from payment_intents
					  where metadata->>'checkout_session_id' = $1 order by created_at`,
					[sessionId],
				)
			).rows;

		const endStatusChecks = async (
			clockId: string,
			intentId: string,
			minutesAgo: number,
			options: { confirmedAgain?: boolean } = {},
		) => {
			const { rows } = await app.database.pool.query<{ frozen_time: Date }>(
				"select frozen_time from test_clocks where id = $1",
				[stripPrefix(clockId)],
			);
			const now = rows[0]!.frozen_time;
			const endedAt = new Date(now.getTime() - minutesAgo * MINUTE);
			const lastError = paymentErrorFor(
				"payment_status_unknown",
				endedAt,
				MPESA_ERROR_SOURCE,
			);
			await app.context.internalAdapter.updatePaymentIntent(intentId, {
				last_error: lastError,
			});
			await noteLivePromptAttempt(app.context, intentId, {
				last_error: lastError,
			});
			await app.database.pool.query(
				"update payment_attempts set sent_at = $2 where id = (select latest_attempt_id from payment_intents where id = $1)",
				[intentId, new Date(endedAt.getTime() - MINUTE)],
			);
			if (options.confirmedAgain) {
				const round = await seedStkRound(app.context, intentId);
				await app.database.pool.query(
					"update payment_attempts set sent_at = $2 where id = $1",
					[stripPrefix(round), now],
				);
			}
		};

		it("keeps answering pending, and refuses a promotion code, until the status checks have been over for an hour", async () => {
			const { clock, session, code, intentId } =
				await openSessionWithPendingPrompt();
			await endStatusChecks(clock.id, intentId, 59);

			const repeat = await pay(session.public_token);
			const discount = await applyCode<ErrorBody>(session.public_token, code);

			expect({
				repeat: repeat.status,
				discount: [discount.status, discount.json.error.code],
				intents: (await intentsFor(session.id)).map((intent) => intent.status),
			}).toEqual({
				repeat: 202,
				discount: [409, "PAYMENT_IN_PROGRESS"],
				intents: [PaymentIntentStatus.PROCESSING],
			});
		}, 120_000);

		it("keeps a prompt in flight when its error is over an hour old but the intent was confirmed again after it", async () => {
			const { clock, session, code, intentId } =
				await openSessionWithPendingPrompt();
			await endStatusChecks(clock.id, intentId, 180, { confirmedAgain: true });

			const repeat = await pay(session.public_token);
			const discount = await applyCode<ErrorBody>(session.public_token, code);

			expect({
				repeat: repeat.status,
				discount: [discount.status, discount.json.error.code],
				intents: (await intentsFor(session.id)).map((intent) => intent.status),
			}).toEqual({
				repeat: 202,
				discount: [409, "PAYMENT_IN_PROGRESS"],
				intents: [PaymentIntentStatus.PROCESSING],
			});
		}, 120_000);

		it("accepts a promotion code and a new prompt once the status checks have been over for an hour, and cancels the old prompt as superseded", async () => {
			const { clock, session, code, intentId } =
				await openSessionWithPendingPrompt();
			await endStatusChecks(clock.id, intentId, 60);

			const discount = await applyCode(session.public_token, code);
			const retry = await pay(session.public_token);

			const intents = await intentsFor(session.id);
			const old = await app.database.pool.query<{
				status: string;
				reason: string | null;
			}>(
				"select status, metadata->>'cancellation_reason' as reason from payment_intents where id = $1",
				[intentId],
			);
			expect({
				discount: discount.status,
				retry: retry.status,
				statuses: intents.map((intent) => intent.status),
				old: old.rows[0],
			}).toEqual({
				discount: 200,
				retry: 202,
				statuses: [
					PaymentIntentStatus.CANCELED,
					PaymentIntentStatus.PROCESSING,
				],
				old: {
					status: PaymentIntentStatus.CANCELED,
					reason: "payment_superseded",
				},
			});
		}, 120_000);
	},
);
