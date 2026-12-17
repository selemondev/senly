import type { ErrorContext } from "@senly/errors";
import { Currency, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");

type Session = { id: string; public_token: string };
type ErrorBody = {
	error: { code: string; message: string; context?: ErrorContext };
};

describe.skipIf(skip !== null)(
	"applying a promotion code to a checkout session (real PostgreSQL + Redis)",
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

		const openSession = async () => {
			seq += 1;
			const clock = await app.clock(`promo enumeration ${seq}`, START);
			const customer = await app.customer(
				clock.id,
				`25471400${String(seq).padStart(4, "0")}`,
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
			const expiredCode = `OLD${seq}${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
			await created("/discounts", {
				code: expiredCode,
				type: "FIXED_AMOUNT",
				amount_off: 10_000,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
				expires_at: Math.floor((START.getTime() - 86_400_000) / 1000),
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
			return { session, expiredCode };
		};

		const applyCode = (token: string, code: string) =>
			app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${token}/discount`,
				{ code },
			);

		it("answers an unknown code and a code that fails a rule with the same status, code and context", async () => {
			const { session, expiredCode } = await openSession();

			const unknown = await applyCode(session.public_token, "NOSUCHCODE");
			const refused = await applyCode(session.public_token, expiredCode);

			expect(unknown.status).toBe(422);
			expect({
				status: refused.status,
				code: refused.json.error.code,
				context: refused.json.error.context,
			}).toEqual({
				status: unknown.status,
				code: unknown.json.error.code,
				context: unknown.json.error.context,
			});
			expect(JSON.stringify(unknown.json)).not.toContain("NOSUCHCODE");
			expect(JSON.stringify(refused.json)).not.toContain(expiredCode);
			expect(refused.json.error.message).toBe(unknown.json.error.message);
		}, 120_000);

		it("limits the code attempts for one session and leaves other sessions unaffected", async () => {
			const { session } = await openSession();
			const other = await openSession();

			const statuses: number[] = [];
			for (let attempt = 0; attempt < 12; attempt += 1) {
				statuses.push(
					(await applyCode(session.public_token, `GUESS${attempt}`)).status,
				);
			}
			const otherAttempt = await applyCode(other.session.public_token, "GUESS");

			expect({
				first: statuses.slice(0, 10),
				rest: statuses.slice(10),
				other: otherAttempt.status,
			}).toEqual({
				first: Array.from({ length: 10 }, () => 422),
				rest: [429, 429],
				other: 422,
			});
		}, 120_000);
	},
);
