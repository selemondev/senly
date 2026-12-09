import {
	BenefitGrantStatus,
	CheckoutSessionStatus,
	EventsEnum,
	PaymentIntentStatus,
	Currency,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
	WEBHOOK_URL,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const PRICE = 50_000;

type Resource = { id: string; status?: string };
type Session = Resource & {
	public_token: string;
	payment_intent_id: string | null;
};

describe.skipIf(skip !== null)(
	"one-time purchase on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: body is forwarded to TestClockApp.request for any route payload.
		const created = async <T extends Resource>(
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

		it("pays the checkout through its public link, grants the benefit, posts the ledger and sends the webhook", async () => {
			const clock = await app.clock("one-time", START);
			const customer = await app.customer(clock.id, "254708000001");
			await created("/webhook-endpoints", {
				url: WEBHOOK_URL,
				enabled_events: [EventsEnum.CHECKOUT_SESSION_COMPLETED],
				api_version: DEFAULT_VERSION,
			});

			const product = await created("/products", { name: "Lifetime pass" });
			const price = await created("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			const benefit = await created("/benefits", {
				type: "FEATURE_FLAG",
				name: "Pro features",
				slug: "pro-features",
				properties: { flag: "pro" },
			});
			await created(`/products/${product.id}/benefits`, {
				benefit_id: benefit.id,
			});

			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			});

			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "0708000001" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			const completed = await app.waitFor(
				async () =>
					(
						await app.request<Session>(
							"GET",
							`/checkout/sessions/${session.id}`,
						)
					).json,
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			const intentId = completed.payment_intent_id;
			if (!intentId) throw new Error("the completed session has no payment");
			const succeeded = await app.request(
				"GET",
				`/payment_intents/${intentId}`,
			);
			expect(succeeded.json).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				amount: PRICE,
				test_clock_id: clock.id,
			});

			const grants = await app.waitFor(
				() =>
					app.context.internalAdapter.findBenefitGrantsByPaymentIntent(
						stripPrefix(intentId),
					),
				(rows) => rows.some((row) => row.status === BenefitGrantStatus.GRANTED),
			);
			expect(
				grants.map((grant) => [
					grant.benefit_id,
					grant.customer_id,
					grant.status,
					grant.granted_at,
				]),
			).toEqual([
				[
					benefit.id,
					customer.id,
					BenefitGrantStatus.GRANTED,
					Math.floor(START.getTime() / 1000),
				],
			]);

			const { rows: legs } = await app.database.pool.query<{
				account: string;
				direction: string;
				amount: number;
			}>(
				`select account, direction, amount from ledger_entries
				  where source_id in ($1, $2) order by account, direction`,
				[intentId, stripPrefix(intentId)],
			);
			expect(legs.length).toBeGreaterThanOrEqual(2);
			const total = (direction: string) =>
				legs
					.filter((leg) => leg.direction === direction)
					.reduce((sum, leg) => sum + leg.amount, 0);
			expect(total("DEBIT")).toBe(total("CREDIT"));
			expect(await app.ledgerViolations()).toEqual([]);

			const hooks = await app.waitFor(
				async () => app.webhooks().map((hit) => hit.type),
				(types) => types.includes(EventsEnum.CHECKOUT_SESSION_COMPLETED),
			);
			expect(
				hooks.filter((type) => type === EventsEnum.CHECKOUT_SESSION_COMPLETED),
			).toHaveLength(1);
			expect(app.safaricomCalls()).toHaveLength(0);
		}, 120_000);
	},
);
