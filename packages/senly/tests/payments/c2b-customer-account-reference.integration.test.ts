import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { settleC2BConfirmationBody } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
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

describe.skipIf(skip !== null)(
	"Paybill top-up by customer account reference (real PostgreSQL + Redis)",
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
						// SAFETY: ioRedisAdapter takes an ioredis client matching its internal adapter contract.
						client: raw as never,
						keyPrefix: `c2b-topup-${Date.now()}:`,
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
				requestId: "req_c2b_topup",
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

		beforeEach(async () => {
			await kit.reset();
			await raw.flushdb();
		});

		const seedCustomer = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `topup-${Date.now()}@example.com`,
				first_name: "Wanjiru",
			});
			return {
				id: stripPrefix(customer.id),
				reference: customer.account_reference!,
			};
		};

		const paybill = (
			transId: string,
			billRef: string,
			transAmount: string,
		): C2BCallbackBody => ({
			TransactionType: "Pay Bill",
			TransID: transId,
			TransTime: "20261105120000",
			TransAmount: transAmount,
			BusinessShortCode: "600000",
			BillRefNumber: billRef,
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: "254700000001",
			FirstName: "Wanjiru",
			MiddleName: "",
			LastName: "",
		});

		const settle = (body: C2BCallbackBody) =>
			// SAFETY: settleC2BConfirmationBody reads only ctx.context and ctx.body from the endpoint context.
			settleC2BConfirmationBody(
				{ context, body } as never,
				body,
				confirmedBy("transaction_status"),
			);

		const moneyState = async (customerId: string) => {
			const { rows } = await kit.pool.query<{
				balance: number;
				receipts: number;
				receipt_credits: number;
				transactions: number;
			}>(
				`select
				   coalesce((select balance::int from customer_balances where customer_id = $1 and currency = 'KES'), 0) as balance,
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from customer_balance_transactions
				      where type = 'PAYMENT_RECEIPT') as receipt_credits,
				   (select count(*)::int from transactions) as transactions`,
				[customerId],
			);
			return rows[0]!;
		};

		test("a new customer has a reference that is unique and stored in upper case", async () => {
			const first = await seedCustomer();
			const second = await seedCustomer();

			expect(first.reference).toMatch(/^ACC-[A-HJ-NP-Z2-9]{8}$/);
			expect(second.reference).not.toBe(first.reference);
		});

		test("a payment that names the reference credits the balance", async () => {
			const customer = await seedCustomer();

			expect(
				await settle(paybill("QKTOPUP001", customer.reference, "500")),
			).toBe("recovered");

			expect(await moneyState(customer.id)).toEqual({
				balance: 50_000,
				receipts: 1,
				receipt_credits: 1,
				transactions: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a payment that names the reference in lower case credits the balance", async () => {
			const customer = await seedCustomer();

			await settle(
				paybill("QKTOPUP002", customer.reference.toLowerCase(), "250"),
			);

			expect((await moneyState(customer.id)).balance).toBe(25_000);
		}, 60_000);

		test("20 concurrent deliveries of one confirmation credit the balance once", async () => {
			const customer = await seedCustomer();
			const body = paybill("QKTOPUP003", customer.reference, "500");

			const results = await Promise.allSettled(
				Array.from({ length: 20 }, () => settle({ ...body })),
			);

			expect(results.filter((r) => r.status === "rejected")).toEqual([]);
			expect(await moneyState(customer.id)).toEqual({
				balance: 50_000,
				receipts: 1,
				receipt_credits: 1,
				transactions: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("credits KES 250,000 and keeps KES 250,001 as an unmatched receipt", async () => {
			const customer = await seedCustomer();

			await settle(paybill("QKTOPUP004", customer.reference, "250000"));
			expect(
				await settle(paybill("QKTOPUP005", customer.reference, "250001")),
			).toBe("unmatched");

			expect(await moneyState(customer.id)).toMatchObject({
				balance: 25_000_000,
				receipts: 2,
				receipt_credits: 1,
			});
		}, 60_000);

		test("an unknown reference stays an unmatched receipt", async () => {
			const customer = await seedCustomer();

			expect(await settle(paybill("QKTOPUP006", "ACC-ZZZZZZZZ", "500"))).toBe(
				"unmatched",
			);

			expect(await moneyState(customer.id)).toMatchObject({
				balance: 0,
				receipts: 1,
				receipt_credits: 0,
			});
		}, 60_000);
	},
);
