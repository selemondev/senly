import { KENYAN_PHONE_PATTERN } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"payer phone on a paybill receipt kept as balance (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			stubDarajaCollectEnv();
			context = {
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "c2b-test-instance-secret-0123456789",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_balance_phone",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		test("a paybill receipt credited to a customer's balance stores the payer phone as +254 followed by 9 digits", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `balance-phone-${Date.now()}@example.com`,
				first_name: "Akinyi",
			});
			await recoverPulledC2BTransaction({ context } as never, {
				transaction_id: "QKPHONE001",
				trx_date: "",
				transaction_at: Date.now() - 60_000,
				msisdn: "254712345678",
				transaction_type: "Pay Bill",
				bill_ref_number: "NOMATCH",
				amount: 50_000,
			});
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_receipts where provider_transaction_id = $1",
				["QKPHONE001"],
			);

			const credit = await creditPaymentReceipt(
				kit.internalAdapter,
				kit.adapter,
				{ receiptId: rows[0]!.id, customerId: customer.id },
				{ apiVersion: DEFAULT_VERSION, requestId: "req_credit" },
			);

			const payer = await kit.internalAdapter.findPaymentIntentPayer(
				credit.paymentIntent.id,
			);
			expect(payer?.phone_number).toMatch(KENYAN_PHONE_PATTERN);
		});
	},
);
