import { formatDarajaPullWindowDate } from "@senly/provider/daraja/protocol";
import { CollectionMethod } from "@senly/shared";
import { Redis } from "ioredis";
import { afterEach, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { reconciliationId } from "@/core/payments/inbound/configured";
import { reconcileTransfers } from "@/core/queue/workers/transfer-reconciliation";
import { ioRedisAdapter, resetRedis } from "@/core/redis";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import {
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import {
	integrationUnavailableReason,
	isTestedMysqlImage,
} from "@/test-support/mysql-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const engine = "mysql:8.4";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	resetRedis();
});

test.skipIf(
	!isTestedMysqlImage(engine) ||
		integrationUnavailableReason() !== null ||
		redisUnavailableReason() !== null,
)(
	"MySQL 8.4 applies each recovered Paybill installment once across overlapping scans",
	async () => {
		const db = await startMigratedDatabase(engine, schemaWithout([]));
		let redis: Awaited<ReturnType<typeof createTestRedis>> | undefined;
		let client: Redis | undefined;
		let billing: ReturnType<typeof createSenly<SenlyOptions>> | undefined;
		try {
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			vi.stubEnv("NODE_ENV", "development");
			vi.stubEnv("SENLY_STUDIO", "1");
			vi.stubEnv("SENLY_SECRET", crypto.randomUUID() + crypto.randomUUID());
			const transfers: {
				transactionId: string;
				amount: string;
				trxDate: string;
				billreference: string;
				transactiontype: string;
			}[] = [];
			vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
				if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
					throw new Error("Unexpected host");
				if (init.method === "GET")
					return Response.json({ access_token: "test", expires_in: 3600 });
				if (!url.includes("pulltransactions"))
					throw new Error("Unexpected Daraja operation");
				const request = JSON.parse(String(init.body));
				const rows = transfers.filter((row) => {
					const time = formatDarajaPullWindowDate(Date.parse(row.trxDate));
					return request.StartDate <= time && time <= request.EndDate;
				});
				return Response.json(
					request.OffSetValue === "0" && rows.length
						? {
								ResponseCode: "1000",
								ResponseMessage: "Success",
								Response: [rows],
							}
						: {
								ResponseCode: "1001",
								ResponseMessage: "No transactions",
								Response: "[[]]",
							},
				);
			});
			billing = createSenly<SenlyOptions>({
				baseURL: "https://merchant.example",
				version: DEFAULT_VERSION,
				database: () => db.adapter,
				redis: ioRedisAdapter({ client }),
				providers: {
					mobile: testDarajaProvider({
						...darajaFixtureEnv(),
						DARAJA_BUSINESS_SHORT_CODE: "600000",
						DARAJA_C2B_ENABLED: "true",
						DARAJA_C2B_VERIFICATION: "pull",
					}),
				},
				mode: "test",
				telemetry: { enabled: false },
			});
			const context = await billing.$context;
			const store = context.internalAdapter;
			const customer = await store.createCustomer({
				first_name: "Amina",
				email: "paybill@example.test",
			});
			const invoice = await store.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await store.createInvoiceItem({
				invoice_id: invoice.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: 10000,
				currency: "KES",
			});
			await store.finalizeInvoice(invoice.id);
			const number = (await store.findInvoiceById(invoice.id))?.number;
			const source =
				context.paymentRegistry.configured?.observations
					.reconciliationSources[0];
			if (!source || !number)
				throw new Error("Missing Paybill source or invoice number");
			const stream = reconciliationId(source);
			const scan = () =>
				reconcileTransfers(context, stream, new AbortController().signal);
			const time = Math.floor(Date.now() / 1000) * 1000;
			const payment = {
				billreference: number,
				trxDate: new Date(time).toISOString(),
				transactiontype: "c2b-pay-bill-debit",
			};
			transfers.push({
				...payment,
				transactionId: "QKMYSQL001",
				amount: "40.00",
			});
			expect(await scan()).toMatchObject({ scanned: 1, credited: 1 });
			expect(await store.findInvoiceById(invoice.id)).toMatchObject({
				status: "OPEN",
				currency: "KES",
				amount_paid: 4000,
				amount_due: 6000,
			});
			const replay = async () => {
				await db.update(
					"provider_watch_cursors",
					{ position_order: String(time - 10000) },
					{ stream },
				);
				return scan();
			};
			expect(await replay()).toMatchObject({ scanned: 1, credited: 0 });
			transfers.push({
				...payment,
				transactionId: "QKMYSQL002",
				amount: "60.00",
			});
			expect(await replay()).toMatchObject({ scanned: 2, credited: 1 });
			expect(await replay()).toMatchObject({ scanned: 2, credited: 0 });
			expect(await store.findInvoiceById(invoice.id)).toMatchObject({
				status: "PAID",
				currency: "KES",
				amount_paid: 10000,
				amount_due: 0,
			});
			const receipts = await db.select("payment_receipts", {
				matched_invoice_id: stripPrefix(invoice.id),
				status: "SETTLED",
				currency: "KES",
			});
			expect(receipts.map((row) => row.provider_transaction_id).sort()).toEqual(
				["QKMYSQL001", "QKMYSQL002"],
			);
			expect(
				await db.select("customer_balance_transactions", {
					type: "PAYMENT_RECEIPT",
					currency: "KES",
				}),
			).toHaveLength(2);
			expect(
				await db.select("transactions", { type: "PAYMENT", currency: "KES" }),
			).toHaveLength(2);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		} finally {
			try {
				await billing?.close();
			} finally {
				client?.disconnect();
				await Promise.all([redis?.teardown(), db.teardown()]);
			}
		}
	},
	300000,
);
