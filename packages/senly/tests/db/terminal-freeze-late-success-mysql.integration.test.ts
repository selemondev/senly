import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Currency, PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	test,
	setDefaultTimeout,
} from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason,
} from "@/test-support/mysql-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"payment intent late success under the MySQL terminal-freeze trigger",
	() => {
		setDefaultTimeout(60_000);
		let mysql: MySQLHarness;
		let internal: InternalAdapter;

		beforeAll(async () => {
			mysql = await createMySQLHarness();
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			const runtime = await createMySqlRuntime(
				// SAFETY: mysql2's promise Pool is the driver createMySqlRuntime wraps.
				mysql.pool as unknown as MySqlPool,
				{ portableSchema: senlySchema },
			);
			// SAFETY: the adapter only reads `version` from options.
			const options = { version: DEFAULT_VERSION } as unknown as SenlyOptions;
			const adapter = drizzleAdapter(runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			internal = createInternalAdapter(adapter);
		}, 240_000);

		afterAll(async () => {
			await mysql?.teardown();
		});

		test("a canceled payment intent can still be marked SUCCEEDED when M-PESA reports a late success", async () => {
			const customer = await internal.createCustomer({
				email: `freeze-mysql-${Date.now()}@example.com`,
				first_name: "Achieng",
				phone_number: "+254712345678",
			});
			const intent = await internal.createPaymentIntent({
				amount: 3000,
				currency: Currency.KES,
				phone_number: "+254712345678",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const canceled = await internal.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.CANCELED, canceled_at: new Date() },
			);
			expect(canceled?.status).toBe(PaymentIntentStatus.CANCELED);

			const outcome = await internal
				.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.CANCELED],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						provider_transaction_id: "ws_CO_late_mysql",
						completed_at: new Date(),
					},
				)
				.then(
					(row) => row?.status ?? "no row",
					(error: Error) => String(error.cause ?? error),
				);

			expect(outcome).toBe(PaymentIntentStatus.SUCCEEDED);
		});

		test("a succeeded payment intent still accepts the M-PESA receipt number found after it settled", async () => {
			const customer = await internal.createCustomer({
				email: `freeze-mysql-receipt-${Date.now()}@example.com`,
				first_name: "Achieng",
				phone_number: "+254712345679",
			});
			const intent = await internal.createPaymentIntent({
				amount: 3000,
				currency: Currency.KES,
				phone_number: "+254712345679",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const succeeded = await internal.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: "ws_CO_query_mysql",
					provider_metadata: { checkout_request_id: "ws_CO_query_mysql" },
					completed_at: new Date(),
				},
			);
			expect(succeeded?.status).toBe(PaymentIntentStatus.SUCCEEDED);

			const outcome = await internal
				.updatePaymentIntent(intent.id, {
					provider_metadata: {
						checkout_request_id: "ws_CO_query_mysql",
						provider_receipt_number: "QKMYSQL001",
					},
				})
				.then(
					async () => {
						const attempt = (
							await internal.findLatestPaymentAttempts([intent.id])
						).get(intent.id);
						const metadata = attempt?.raw;
						return String(
							typeof metadata === "object" &&
								metadata !== null &&
								"provider_receipt_number" in metadata
								? metadata.provider_receipt_number
								: undefined,
						);
					},
					(error: Error) => String(error.cause ?? error),
				);

			expect(outcome).toBe("QKMYSQL001");
		});
	},
);
