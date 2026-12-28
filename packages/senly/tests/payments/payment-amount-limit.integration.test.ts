import { randomUUID } from "node:crypto";

import { DARAJA_PROVIDER_ID } from "@senly/provider/daraja";
import { Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const outcome = (error: { errorCode?: string; statusCode?: number }) =>
	`${error.statusCode} ${error.errorCode}`;

describe.skipIf(skip !== null)(
	"M-PESA per-payment amount limit (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		const paymentRegistry = createTestPaymentRegistry();

		beforeAll(async () => {
			kit = await createTestDatabase(undefined, () => paymentRegistry);
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const create = async (amount: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `limit-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
				external_id: `user_${randomUUID()}`,
			});
			return kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "254712345678",
				customer_id: customer.id,
				provider: DARAJA_PROVIDER_ID,
			});
		};

		const confirm = async (amount: number) => {
			const intent = await create(amount);
			return resolveConfirm(
				{ paymentRegistry, internalAdapter: kit.internalAdapter },
				{
					intent,
					paymentMethod: {
						provider: DARAJA_PROVIDER_ID,
						phone: "254712345678",
					},
				},
			).then((route) => `routed ${route.network.id}`, outcome);
		};

		const attempts = async () =>
			(
				await kit.pool.query<{ n: number }>(
					"select count(*)::int as n from payment_attempts",
				)
			).rows[0]!.n;

		test("a KES 250,001 payment is created and its M-PESA confirm is refused with PAYMENT_AMOUNT_EXCEEDS_LIMIT, writing no attempt", async () => {
			const before = await attempts();

			expect(await confirm(25_000_000)).toBe("routed mpesa");
			expect(await confirm(25_000_100)).toBe(
				"400 PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			);
			expect(await confirm(2_147_483_600)).toBe(
				"400 PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			);
			expect(await attempts()).toBe(before);
		});

		test("an amount off the whole-shilling step is refused before any insert", async () => {
			const before = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);

			expect(await create(25_000_001).then(() => "created", outcome)).toBe(
				"400 INVALID_AMOUNT",
			);

			const after = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);
			expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
		});
	},
);
