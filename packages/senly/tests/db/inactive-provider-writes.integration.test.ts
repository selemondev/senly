import { randomUUID } from "node:crypto";

import { Currency, PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const INACTIVE = "TRON";

describe.skipIf(integrationUnavailableReason() !== null)(
	"provider column writes for a catalogue provider that is not active (real Postgres)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);
		afterAll(async () => {
			await kit?.teardown();
		});
		beforeEach(async () => {
			await kit.reset();
		});

		const createIntent = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `inactive-${randomUUID()}@example.com`,
				first_name: "Wanjiku",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				customer_id: customer.id,
				amount: 2500,
				currency: Currency.USD,
			});
			return { customer, intent };
		};

		const attemptFor = (
			paymentIntentId: string,
			provider: string,
			status: "PENDING" | "FAILED" = "PENDING",
		) =>
			kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: paymentIntentId,
				provider,
				network: "tron",
				account: "TQ5NdUFGX3gWyuprH9ExFmdYwpDNTbkfVg",
				flow: "PAYER_TRANSFER",
				status,
				amount: 2500,
				currency: Currency.USD,
				asset_id: "tron:usdt",
				asset_symbol: "USDT",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: 25_000_000n,
			});

		test("the active registry does not serve the provider", () => {
			expect(createTestPaymentRegistry().has(INACTIVE)).toBe(false);
		});

		test("writes a twin attempt for an inactive provider", async () => {
			const { intent } = await createIntent();
			const first = await attemptFor(intent.id, INACTIVE, "FAILED");
			const twin = await attemptFor(intent.id, INACTIVE);
			expect([first.provider, twin.provider]).toEqual([INACTIVE, INACTIVE]);
		});

		test("writes a reversal for an inactive provider", async () => {
			const { customer, intent } = await createIntent();
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[intent.status],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 2500,
				currency: Currency.USD,
				provider: INACTIVE,
				external_reversal: {
					provider_reference: `rev-${randomUUID()}`,
					reversed_at: new Date(),
				},
			});
			expect(refund.provider).toBe(INACTIVE);
		});

		test("refuses a provider outside the catalogue", async () => {
			const { intent } = await createIntent();
			await expect(attemptFor(intent.id, "ACME")).rejects.toMatchObject({
				errorCode: "PAYMENT_PROVIDER_NOT_SUPPORTED",
			});
		});
	},
);
