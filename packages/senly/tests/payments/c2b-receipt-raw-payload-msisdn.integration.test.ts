import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { settleC2BConfirmationBody } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { confirmedBy } from "@/test-support/settle-check";

const skip = integrationUnavailableReason();
const SUBSCRIBER = "712345678";

describe.skipIf(skip !== null)(
	"personal data kept in a settled paybill receipt (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			stubDarajaCollectEnv();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						// SAFETY: ioRedisAdapter takes an ioredis client matching its structural interface.
						client: raw as never,
						keyPrefix: `c2b-pii-${Date.now()}:`,
					}),
				},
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
				requestId: "req_c2b_pii",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		test("a settled paybill receipt keeps no full payer MSISDN inside raw", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-pii-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+254${SUBSCRIBER}`,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = 10000, total = 10000, amount_due = 10000,
				       number = 'PII-000001', finalized_at = now(), updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id)],
			);
			const body: C2BCallbackBody = {
				TransactionType: "Pay Bill",
				TransID: "QKPII00001",
				TransTime: "20261105120000",
				TransAmount: "100",
				BusinessShortCode: "600000",
				BillRefNumber: "PII-000001",
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: `254${SUBSCRIBER}`,
				FirstName: "Wanjiru",
				MiddleName: "Akinyi",
				LastName: "Otieno",
			};

			// SAFETY: settleC2BConfirmationBody reads only ctx.context and ctx.body from the endpoint context.
			await settleC2BConfirmationBody(
				{ context, body } as never,
				body,
				confirmedBy("transaction_status"),
			);

			const { rows } = await kit.pool.query<{
				matched: boolean;
				raw: unknown;
			}>(
				"select matched_invoice_id is not null as matched, raw from payment_receipts where provider_transaction_id = 'QKPII00001'",
			);
			expect(rows.map((row) => row.matched)).toEqual([true]);
			const stored = JSON.stringify(rows[0]!.raw);
			expect(
				stored.match(new RegExp(`[^"]*${SUBSCRIBER}[^"]*`, "g")) ?? [],
			).toEqual([]);
		}, 60_000);
	},
);
