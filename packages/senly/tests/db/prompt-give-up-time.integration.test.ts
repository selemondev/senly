import { randomUUID } from "node:crypto";

import { Currency } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const PROMPT_EXPIRES_AFTER_MS = 5 * 60_000;
const PROMPT_WATCH_AFTER_MS = 24 * 60 * 60_000;

describe.skipIf(integrationUnavailableReason() !== null)(
	"PUSH_PROMPT attempt give-up time (real Postgres)",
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

		const promptAttempt = async (fields: { expires_at?: Date } = {}) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `prompt-${randomUUID()}@example.com`,
				first_name: "Njeri",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				customer_id: customer.id,
				amount: 1_000,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			return createInternalAdapter(kit.adapter, {
				instanceSecret: "pg-harness-instance-secret-0123456789abcdef",
				paymentRegistry: () => createTestPaymentRegistry(),
			}).createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "DARAJA",
				network: "mpesa",
				account: "174379",
				flow: "PUSH_PROMPT",
				status: "STARTED",
				amount: 1_000,
				currency: Currency.KES,
				asset_id: "kes",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: 1_000n,
				...fields,
			});
		};

		test("stores the Daraja prompt expiry and give-up time on a new prompt attempt", async () => {
			const attempt = await promptAttempt();
			expect(attempt.expires_at).not.toBeNull();
			expect(
				attempt.watch_until!.getTime() - attempt.expires_at!.getTime(),
			).toBe(PROMPT_WATCH_AFTER_MS - PROMPT_EXPIRES_AFTER_MS);
		});

		test("keeps a given expiry and still stores the give-up time", async () => {
			const expiresAt = new Date(Date.now() + 60_000);
			const attempt = await promptAttempt({ expires_at: expiresAt });
			expect(attempt.expires_at?.toISOString()).toBe(expiresAt.toISOString());
			expect(attempt.watch_until).not.toBeNull();
		});
	},
);
