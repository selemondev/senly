import { randomUUID } from "node:crypto";

import { Currency, PaymentProviders } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"M-PESA per-payment amount limit (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const charge = async (amount: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `limit-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
				external_id: `user_${randomUUID()}`,
			});
			return kit.internalAdapter
				.createPaymentIntent({
					amount,
					currency: Currency.KES,
					phone_number: "254712345678",
					customer_id: customer.id,
					provider: PaymentProviders.DARAJA,
				})
				.then(
					(intent) => `created ${intent.amount}`,
					(error: { errorCode?: string; statusCode?: number }) =>
						`${error.statusCode} ${error.errorCode}`,
				);
		};

		test("a payment of KES 250,000 is created and KES 250,000.01 is refused before any insert", async () => {
			const before = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);

			expect(await charge(25_000_000)).toBe("created 25000000");
			expect(await charge(25_000_001)).toBe("400 PAYMENT_AMOUNT_EXCEEDS_LIMIT");
			expect(await charge(2_147_483_648)).toBe(
				"400 PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			);

			const after = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);
			expect(after.rows[0]!.n - before.rows[0]!.n).toBe(1);
		});
	},
);
