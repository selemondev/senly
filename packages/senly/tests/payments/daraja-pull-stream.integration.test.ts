import { setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";

import { ProviderWatchCursorStatus } from "@senly/machines";
import { CollectionMethod, Currency } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import {
	receiveDarajaC2BConfirmation,
	recoverPulledC2BTransaction,
} from "@/core/api/routes/providers/daraja-c2b";
import type { ProviderWatchCursorKey } from "@/core/db/adapters/internal/provider-watch-cursors";
import { stripPrefix } from "@/core/db/utils";
import { networkCurrency } from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	sweepWindowStreamPull,
	verifyC2BConfirmation,
} from "@/core/payments/pull-sweeper";
import {
	DARAJA_NETWORK_ID,
	DARAJA_PROVIDER_ID,
	DARAJA_PULL_BOUNDARY_BUFFER_MS,
	DARAJA_PULL_HISTORY_MS,
	DARAJA_PULL_MAX_WINDOW_MS,
	DARAJA_PULL_OVERLAP_MS,
	DARAJA_PULL_STREAM_ID,
} from "@/core/providers/daraja";
import { DarajaProviderError } from "@/core/providers/daraja/client";
import { formatDarajaPullWindowDate } from "@/core/providers/daraja/time";
import type {
	C2BCallbackBody,
	PullTransactionsRequest,
	PullTransactionsResponse,
} from "@/core/providers/daraja/types";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type {
	GenericEndpointContext,
	PaymentContext,
} from "@/core/types/context";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestDarajaAdapter,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";

const SHORT_CODE = "600000";
const SAFARICOM_IP = "196.201.214.200";
const PAYER_PHONE = "254700000001";
const BASE_NOW_MS = Date.UTC(2026, 10, 20, 12, 0, 0);

const CURSOR_KEY: ProviderWatchCursorKey = {
	provider: DARAJA_PROVIDER_ID,
	network: DARAJA_NETWORK_ID,
	account: SHORT_CODE,
	stream: DARAJA_PULL_STREAM_ID,
};

const PULL_SETTINGS = {
	...TEST_DARAJA_SETTINGS,
	collect: {
		...TEST_DARAJA_SETTINGS.collect,
		businessShortCode: SHORT_CODE,
	},
	pull: {
		nominatedNumber: "254700000099",
		lookbackHours: 2,
	},
};

const pullRow = (
	transactionId: string,
	billRef: string,
	amountShillings: string,
	trxDate: string,
) => ({
	transactionId,
	trxDate,
	msisdn: PAYER_PHONE,
	sender: "Wanjiru",
	transactiontype: "c2b-pay-bill-debit",
	billreference: billRef,
	amount: amountShillings,
	organizationname: "Test Org",
});

const emptyPullResponse = (): PullTransactionsResponse => ({
	ResponseRefID: "pull-empty",
	ResponseCode: "1001",
	ResponseMessage: "No transactions",
	Response: "[[]]",
});

const rowsPullResponse = (
	rows: ReturnType<typeof pullRow>[],
): PullTransactionsResponse => ({
	ResponseRefID: "pull-rows",
	ResponseCode: "1000",
	ResponseMessage: "Success",
	Response: [rows],
});

const FAST_CALL_OPTIONS = {
	settings: {
		retries: 1,
		retryBaseDelayMs: 1,
		retryMaxDelayMs: 5,
	},
};

const resetDatabase = async (db: MigratedDatabase): Promise<void> => {
	if (db.dialect === "postgres") {
		await db.withConnection(async (query) => {
			const { rows: tableRows } = await query(
				"select tablename from pg_tables where schemaname = current_schema() and tablename not in ('senly_migrations', 'senly_tables')",
			);
			if (tableRows.length === 0) return;
			const { rows: triggerRows } = await query(
				`select c.relname as table_name, t.tgname as trigger_name
				 from pg_trigger t
				 join pg_class c on c.oid = t.tgrelid
				 join pg_namespace n on n.oid = c.relnamespace
				 where n.nspname = current_schema() and not t.tgisinternal`,
			);
			const tables = tableRows
				.map((row) => `"${String(row.tablename)}"`)
				.join(", ");
			const disabled: { tableName: string; triggerName: string }[] = [];
			try {
				for (const row of triggerRows) {
					const tableName = String(row.table_name);
					const triggerName = String(row.trigger_name);
					await query(
						`alter table "${tableName}" disable trigger "${triggerName}"`,
					);
					disabled.push({ tableName, triggerName });
				}
				await query(`truncate table ${tables} restart identity cascade`);
			} finally {
				for (const { tableName, triggerName } of disabled) {
					await query(
						`alter table "${tableName}" enable always trigger "${triggerName}"`,
					);
				}
			}
		});
		return;
	}
	await db.withConnection(async (query) => {
		const { rows } = await query(
			"select table_name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE'",
		);
		const names = rows
			.map((row) => String(row.table_name ?? row.TABLE_NAME))
			.filter((name) => name !== "senly_migrations" && name !== "senly_tables");
		await query("set foreign_key_checks = 0");
		try {
			for (const name of names) {
				await query(`truncate table \`${name}\``);
			}
		} finally {
			await query("set foreign_key_checks = 1");
		}
	});
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"Daraja Pull window stream on %s",
	(engine) => {
		setDefaultTimeout(120_000);
		let db: MigratedDatabase;
		const registries: ProviderRegistry[] = [];
		const queuedPayloads: PaymentJobData[] = [];

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await resetDatabase(db);
			queuedPayloads.length = 0;
			stubDarajaCollectEnv(SHORT_CODE);
			vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "254700000099");
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "");
		});

		afterEach(() => {
			for (const registry of registries.splice(0)) registry.shutdown();
			vi.unstubAllEnvs();
		});

		const createRuntime = (
			pullTransactions: (
				request: PullTransactionsRequest,
			) => Promise<PullTransactionsResponse>,
			internalAdapter: PaymentContext["internalAdapter"] = db.internal,
		) => {
			const adapter = createTestDarajaAdapter(
				{ pullTransactions: async (request) => pullTransactions(request) },
				PULL_SETTINGS,
			);
			const registry = new ProviderRegistry(null, FAST_CALL_OPTIONS).register(
				adapter,
			);
			registries.push(registry);
			const internalQueues = partialFake<InternalQueues>({
				payment: {
					add: async (name: string, data: PaymentJobData) => {
						queuedPayloads.push(data);
						return { id: name };
					},
					getJob: async () => undefined,
				},
			});
			const context = partialFake<PaymentContext>({
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: {
						get: async () => null,
						set: async () => {},
					},
				},
				secret: "daraja-pull-stream-test-secret-0123456789",
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: db.adapter,
				internalAdapter,
				paymentRegistry: registry,
				internalQueues,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
			const endpointContext = partialFake<GenericEndpointContext>({ context });
			const runSweep = (
				nowMs: number,
				onRecover?: (txId: string) => Promise<void>,
			) => {
				const stream = adapter.observe!.streams()[0]!;
				const network = adapter.describe().networks[0]!;
				const currency = networkCurrency(network)!;
				return sweepWindowStreamPull({
					context,
					provider: adapter.id,
					stream,
					account: network.accounts[0]!,
					asset: network.assets[0]!,
					currency,
					now: new Date(nowMs),
					calls: registry.callsFor(adapter),
					recover: async (tx) => {
						await onRecover?.(tx.transaction_id);
						return recoverPulledC2BTransaction(endpointContext, tx);
					},
				});
			};
			return { adapter, registry, context, endpointContext, runSweep };
		};

		let seq = 0;
		const seedOpenInvoice = async (total: number) => {
			seq += 1;
			const customer = await db.internal.createCustomer({
				email: `pull-stream-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const invoice = await db.internal.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const rawId = stripPrefix(invoice.id);
			const number = `INV-${rawId.replace(/-/g, "").slice(-12).toUpperCase()}`;
			const now = new Date();
			await db.update(
				"invoices",
				{
					status: "OPEN",
					subtotal: total,
					total,
					amount_due: total,
					finalized_at: now,
					updated_at: now,
					number,
				},
				{ id: rawId },
			);
			return { id: rawId, number };
		};

		const invoiceStatus = async (invoiceId: string) => {
			const rows = await db.select("invoices", { id: invoiceId });
			return String(rows[0]!.status);
		};

		const settlementCounts = async () => {
			const receipts = await db.query(
				"select count(*) as total from payment_receipts",
			);
			const transactions = await db.query(
				"select count(*) as total from transactions",
			);
			const clearing = await db.query(
				"select count(*) as total from ledger_entries where account = 'PROVIDER_CLEARING'",
			);
			return {
				receipts: Number(receipts.rows[0]?.total ?? 0),
				transactions: Number(transactions.rows[0]?.total ?? 0),
				clearing: Number(clearing.rows[0]?.total ?? 0),
			};
		};

		const postC2BConfirmation = (
			context: PaymentContext,
			body: C2BCallbackBody,
		) => {
			// SAFETY: better-call endpoint call signature accepts a direct { context, request } object in tests.
			const endpoint = receiveDarajaC2BConfirmation() as DirectEndpoint;
			return endpoint({
				context,
				request: new Request(
					"https://merchant.example.com/providers/daraja/c2b/confirmation",
					{
						method: "POST",
						headers: {
							"x-real-ip": SAFARICOM_IP,
							"content-type": "application/json",
							"user-agent": "Safaricom-Daraja/1.0",
						},
						body: JSON.stringify(body),
					},
				),
			});
		};

		test("first read with no cursor starts 48 hours back and no earlier, and clamps stale cursors to 48 hours", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const requests: PullTransactionsRequest[] = [];
			const { runSweep } = createRuntime(async (request) => {
				requests.push(request);
				if ((request.offset ?? 0) === 0) {
					return rowsPullResponse([
						pullRow(
							"QKFIRST001",
							invoice.number,
							"50.00",
							"2026-11-20T11:30:00Z",
						),
					]);
				}
				return emptyPullResponse();
			});

			const first = await runSweep(BASE_NOW_MS);
			expect(first.status).toBe("advanced");
			const firstChunkEnd =
				BASE_NOW_MS - DARAJA_PULL_HISTORY_MS + DARAJA_PULL_MAX_WINDOW_MS;
			expect(requests[0]).toMatchObject({
				short_code: SHORT_CODE,
				start_date: formatDarajaPullWindowDate(
					BASE_NOW_MS - DARAJA_PULL_HISTORY_MS + DARAJA_PULL_BOUNDARY_BUFFER_MS,
				),
				end_date: formatDarajaPullWindowDate(firstChunkEnd),
				offset: 0,
			});
			expect(requests.at(-1)).toMatchObject({
				short_code: SHORT_CODE,
				end_date: formatDarajaPullWindowDate(BASE_NOW_MS),
			});
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await settlementCounts()).toEqual({
				receipts: 1,
				transactions: 1,
				clearing: 1,
			});

			const cursor = await db.internal.findProviderWatchCursor(CURSOR_KEY);
			expect(cursor?.status).toBe(ProviderWatchCursorStatus.ACTIVE);
			expect(cursor?.position).toEqual({
				order: BigInt(BASE_NOW_MS),
				token: formatDarajaPullWindowDate(BASE_NOW_MS),
			});

			const { rows: callbacks } = await db.query(
				"select route, kind, outcome, body, provider_event_record_id from provider_callbacks",
			);
			expect(callbacks).toHaveLength(1);
			expect(callbacks[0]).toMatchObject({
				route: "pull",
				kind: "pull",
				outcome: "processed",
				body: { from: "****001" },
			});
			expect(callbacks[0]!.provider_event_record_id).toBeTruthy();

			const laterMs = BASE_NOW_MS + DARAJA_PULL_HISTORY_MS + 24 * 60 * 60_000;
			requests.length = 0;
			const clamped = await runSweep(laterMs);
			expect(clamped.status).toBe("advanced");
			expect(requests[0]).toMatchObject({
				start_date: formatDarajaPullWindowDate(
					laterMs - DARAJA_PULL_HISTORY_MS + DARAJA_PULL_BOUNDARY_BUFFER_MS,
				),
				end_date: formatDarajaPullWindowDate(
					laterMs - DARAJA_PULL_HISTORY_MS + DARAJA_PULL_MAX_WINDOW_MS,
				),
			});
			expect(requests.at(-1)).toMatchObject({
				end_date: formatDarajaPullWindowDate(laterMs),
			});
		});

		test("after a restart, the next Pull read starts at the stored cursor position and advances only after storing facts", async () => {
			const firstInvoice = await seedOpenInvoice(3_000);
			const secondInvoice = await seedOpenInvoice(4_000);
			const t1 = BASE_NOW_MS;
			const t2 = BASE_NOW_MS + 10 * 60_000;

			const beforeRestart = createRuntime(async (request) =>
				(request.offset ?? 0) === 0
					? rowsPullResponse([
							pullRow(
								"QKRESTART1",
								firstInvoice.number,
								"30.00",
								"2026-11-20T11:55:00Z",
							),
						])
					: emptyPullResponse(),
			);
			const run1 = await beforeRestart.runSweep(t1);
			expect(run1.status).toBe("advanced");
			beforeRestart.registry.shutdown();

			const restartRequests: PullTransactionsRequest[] = [];
			let cursorDuringRecover: bigint | null = null;
			const afterRestart = createRuntime(async (request) => {
				restartRequests.push(request);
				return (request.offset ?? 0) === 0
					? rowsPullResponse([
							pullRow(
								"QKRESTART2",
								secondInvoice.number,
								"40.00",
								"2026-11-20T12:05:00Z",
							),
						])
					: emptyPullResponse();
			});

			const run2 = await afterRestart.runSweep(t2, async () => {
				cursorDuringRecover =
					(await db.internal.findProviderWatchCursor(CURSOR_KEY))?.position
						.order ?? null;
			});

			expect(run2.status).toBe("advanced");
			expect(restartRequests[0]).toMatchObject({
				start_date: formatDarajaPullWindowDate(t1 - DARAJA_PULL_OVERLAP_MS),
				end_date: formatDarajaPullWindowDate(t2),
			});
			expect(cursorDuringRecover).toBe(BigInt(t1));

			const storedAfter = await db.internal.findProviderWatchCursor(CURSOR_KEY);
			expect(storedAfter?.position).toEqual({
				order: BigInt(t2),
				token: formatDarajaPullWindowDate(t2),
			});
			expect(await invoiceStatus(firstInvoice.id)).toBe("PAID");
			expect(await invoiceStatus(secondInvoice.id)).toBe("PAID");
			expect(await settlementCounts()).toEqual({
				receipts: 2,
				transactions: 2,
				clearing: 2,
			});
		});

		test("a payment arriving through Pull first and then C2B callback settles once via inbound deduplication", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const lastChunkEnd = formatDarajaPullWindowDate(BASE_NOW_MS);
			const { context, runSweep } = createRuntime(async (request) =>
				request.end_date === lastChunkEnd && (request.offset ?? 0) === 0
					? rowsPullResponse([
							pullRow(
								"QKDEDUP001",
								invoice.number,
								"50.00",
								"2026-11-20T11:50:00Z",
							),
						])
					: emptyPullResponse(),
			);

			const pulled = await runSweep(BASE_NOW_MS);
			expect(pulled.status).toBe("advanced");
			if (pulled.status === "advanced") {
				expect(pulled.summary).toMatchObject({
					transactions: 1,
					recovered: 1,
					duplicates: 0,
				});
			}

			await postC2BConfirmation(context, {
				TransactionType: "Pay Bill",
				TransID: "QKDEDUP001",
				TransTime: "20261120145000",
				TransAmount: "50.00",
				BusinessShortCode: SHORT_CODE,
				BillRefNumber: invoice.number,
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: createHash("sha256").update(PAYER_PHONE).digest("hex"),
				FirstName: "Wanjiru",
				MiddleName: "",
				LastName: "",
			});

			expect(queuedPayloads).toEqual([]);
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await settlementCounts()).toEqual({
				receipts: 1,
				transactions: 1,
				clearing: 1,
			});

			const { rows: callbacks } = await db.query(
				"select route, outcome, provider_event_record_id from provider_callbacks order by created_at, id",
			);
			expect(callbacks).toEqual([
				{
					route: "pull",
					outcome: "processed",
					provider_event_record_id: expect.any(String),
				},
				{
					route: "/providers/daraja/c2b/confirmation",
					outcome: "duplicate",
					provider_event_record_id: callbacks[0]!.provider_event_record_id,
				},
			]);
		});

		test("a payment arriving through C2B callback first and then Pull settles once", async () => {
			const invoice = await seedOpenInvoice(6_000);
			const row = pullRow(
				"QKDEDUP002",
				invoice.number,
				"60.00",
				"2026-11-20T11:52:00Z",
			);
			const lastChunkEnd = formatDarajaPullWindowDate(BASE_NOW_MS);
			const { context, endpointContext, runSweep } = createRuntime(
				async (request) =>
					request.end_date === lastChunkEnd && (request.offset ?? 0) === 0
						? rowsPullResponse([row])
						: emptyPullResponse(),
			);

			await postC2BConfirmation(context, {
				TransactionType: "Pay Bill",
				TransID: "QKDEDUP002",
				TransTime: "20261120145200",
				TransAmount: "60.00",
				BusinessShortCode: SHORT_CODE,
				BillRefNumber: invoice.number,
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: PAYER_PHONE,
				FirstName: "Wanjiru",
				MiddleName: "",
				LastName: "",
			});

			expect(queuedPayloads).toHaveLength(1);
			const queued = queuedPayloads[0];
			expect(queued?.type).toBe("receipt_verify");
			if (queued?.type !== "receipt_verify") {
				throw new Error("Expected a receipt_verify job");
			}

			const verified = await verifyC2BConfirmation(
				{
					transaction_id: "QKDEDUP002",
					transaction_time: "20261120145200",
					amount: 6_000,
					business_short_code: SHORT_CODE,
					bill_ref_number: invoice.number,
					attempt: queued.data.attempt ?? 0,
				},
				{
					nowMs: BASE_NOW_MS,
					pullPage: async (_window, offset) =>
						offset === 0
							? {
									response_code: "1000",
									empty: false,
									total_returned: 1,
									transactions: [
										{
											transaction_id: "QKDEDUP002",
											trx_date: "2026-11-20T11:52:00Z",
											transaction_at: Date.parse("2026-11-20T11:52:00Z"),
											msisdn: PAYER_PHONE,
											transaction_type: "c2b-pay-bill-debit",
											bill_ref_number: invoice.number,
											amount: 6_000,
										},
									],
								}
							: {
									response_code: "1001",
									empty: true,
									total_returned: 0,
									transactions: [],
								},
					recover: (tx) => recoverPulledC2BTransaction(endpointContext, tx),
					reschedule: async () => {},
				},
			);
			expect(verified).toBe("recovered");

			const pulled = await runSweep(BASE_NOW_MS);
			expect(pulled.status).toBe("advanced");
			if (pulled.status === "advanced") {
				expect(pulled.summary).toMatchObject({
					transactions: 1,
					recovered: 0,
					duplicates: 1,
				});
			}
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await settlementCounts()).toEqual({
				receipts: 1,
				transactions: 1,
				clearing: 1,
			});
		});

		test("a failed read moves the cursor to FAILING without advancing and the next good read moves it back to ACTIVE", async () => {
			const invoice = await seedOpenInvoice(7_000);
			const t1 = BASE_NOW_MS;
			const t2 = BASE_NOW_MS + 10 * 60_000;
			const t3 = BASE_NOW_MS + 20 * 60_000;

			let mode: "empty" | "fail" | "deliver" = "empty";
			const requests: PullTransactionsRequest[] = [];
			const { runSweep } = createRuntime(async (request) => {
				requests.push(request);
				if (mode === "fail") {
					throw new TypeError("fetch failed");
				}
				if (mode === "deliver" && (request.offset ?? 0) === 0) {
					return rowsPullResponse([
						pullRow(
							"QKRECOVER1",
							invoice.number,
							"70.00",
							"2026-11-20T12:05:00Z",
						),
					]);
				}
				return emptyPullResponse();
			});

			const initial = await runSweep(t1);
			expect(initial.status).toBe("advanced");
			expect(
				(await db.internal.findProviderWatchCursor(CURSOR_KEY))?.status,
			).toBe(ProviderWatchCursorStatus.ACTIVE);

			mode = "fail";
			const failed = await runSweep(t2);
			expect(failed.status).toBe("failed");
			const failingCursor =
				await db.internal.findProviderWatchCursor(CURSOR_KEY);
			expect(failingCursor?.status).toBe(ProviderWatchCursorStatus.FAILING);
			expect(failingCursor?.position).toEqual({
				order: BigInt(t1),
				token: formatDarajaPullWindowDate(t1),
			});

			requests.length = 0;
			mode = "deliver";
			const recovered = await runSweep(t3);
			expect(recovered.status).toBe("advanced");
			expect(requests[0]).toMatchObject({
				start_date: formatDarajaPullWindowDate(t1 - DARAJA_PULL_OVERLAP_MS),
				end_date: formatDarajaPullWindowDate(t3),
			});

			const activeCursor =
				await db.internal.findProviderWatchCursor(CURSOR_KEY);
			expect(activeCursor?.status).toBe(ProviderWatchCursorStatus.ACTIVE);
			expect(activeCursor?.position).toEqual({
				order: BigInt(t3),
				token: formatDarajaPullWindowDate(t3),
			});
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await settlementCounts()).toEqual({
				receipts: 1,
				transactions: 1,
				clearing: 1,
			});
		});

		test("a failed first read creates a FAILING cursor and the next good read recovers it to ACTIVE", async () => {
			let shouldFail = true;
			const { runSweep } = createRuntime(async () => {
				if (shouldFail) throw new TypeError("network down");
				return emptyPullResponse();
			});

			const t1 = BASE_NOW_MS;
			const t2 = BASE_NOW_MS + 5 * 60_000;
			const first = await runSweep(t1);
			expect(first.status).toBe("failed");
			const failingCursor =
				await db.internal.findProviderWatchCursor(CURSOR_KEY);
			expect(failingCursor?.status).toBe(ProviderWatchCursorStatus.FAILING);
			expect(failingCursor?.position.order).toBe(
				BigInt(t1 - DARAJA_PULL_HISTORY_MS),
			);

			shouldFail = false;
			const second = await runSweep(t2);
			expect(second.status).toBe("advanced");
			const activeCursor =
				await db.internal.findProviderWatchCursor(CURSOR_KEY);
			expect(activeCursor?.status).toBe(ProviderWatchCursorStatus.ACTIVE);
			expect(activeCursor?.position).toEqual({
				order: BigInt(t2),
				token: formatDarajaPullWindowDate(t2),
			});
		});

		const BUSY_PAGES = 45;
		const MATCHED_OFFSET = 30;
		const MATCHED_RECEIPT = "QKBUSY030";

		interface BusyFeedState {
			windowEndMs: number | null;
			throttleFromOffset: number | null;
		}

		const busyFeed =
			(
				invoiceNumber: string,
				requests: PullTransactionsRequest[],
				state: BusyFeedState,
			) =>
			async (
				request: PullTransactionsRequest,
			): Promise<PullTransactionsResponse> => {
				requests.push(request);
				const offset = request.offset ?? 0;
				if (
					state.windowEndMs === null ||
					request.end_date !== formatDarajaPullWindowDate(state.windowEndMs) ||
					offset >= BUSY_PAGES
				) {
					return emptyPullResponse();
				}
				if (
					state.throttleFromOffset !== null &&
					offset >= state.throttleFromOffset
				) {
					DarajaProviderError("429", 429);
				}
				const matched = offset === MATCHED_OFFSET;
				return rowsPullResponse([
					pullRow(
						`QKBUSY${String(offset).padStart(3, "0")}`,
						matched ? invoiceNumber : `UNKNOWN-${offset}`,
						matched ? "50.00" : "10.00",
						"2026-11-20T12:05:00Z",
					),
				]);
			};

		const receiptCopies = async () => {
			const matched = await db.query(
				`select count(*) as total from payment_receipts where provider_transaction_id = '${MATCHED_RECEIPT}'`,
			);
			const repeated = await db.query(
				"select provider_transaction_id from payment_receipts group by provider_transaction_id having count(*) > 1",
			);
			return {
				matched: Number(matched.rows[0]?.total ?? 0),
				repeated: repeated.rows.length,
			};
		};

		test("a window of more than 20 Pull pages recovers the receipt on page 31 exactly once", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const t1 = BASE_NOW_MS;
			const t2 = BASE_NOW_MS + 10 * 60_000;
			const requests: PullTransactionsRequest[] = [];
			const state: BusyFeedState = {
				windowEndMs: null,
				throttleFromOffset: null,
			};
			const { runSweep } = createRuntime(
				busyFeed(invoice.number, requests, state),
			);
			expect((await runSweep(t1)).status).toBe("advanced");

			requests.length = 0;
			state.windowEndMs = t2;
			expect((await runSweep(t2)).status).toBe("advanced");

			expect(requests.map((request) => request.offset)).toEqual(
				Array.from({ length: BUSY_PAGES + 1 }, (_, i) => i),
			);
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await receiptCopies()).toEqual({ matched: 1, repeated: 0 });
			const { transactions, clearing } = await settlementCounts();
			expect({ transactions, clearing }).toEqual({
				transactions: 1,
				clearing: 1,
			});
			expect(
				(await db.internal.findProviderWatchCursor(CURSOR_KEY))?.position,
			).toEqual({ order: BigInt(t2), token: formatDarajaPullWindowDate(t2) });
		});

		test("a sweep that crashes after storing a chunk resumes at the last stored Pull offset and records each receipt once", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const t1 = BASE_NOW_MS;
			const t2 = BASE_NOW_MS + 10 * 60_000;
			const t3 = BASE_NOW_MS + 20 * 60_000;
			const requests: PullTransactionsRequest[] = [];
			const state: BusyFeedState = {
				windowEndMs: null,
				throttleFromOffset: null,
			};
			let advancesBeforeCrash: number | null = null;
			const crashingInternal: PaymentContext["internalAdapter"] = {
				...db.internal,
				advanceProviderWatchCursor: async (key, position) => {
					if (advancesBeforeCrash !== null) {
						advancesBeforeCrash -= 1;
						if (advancesBeforeCrash === 0) {
							advancesBeforeCrash = null;
							throw new Error("worker killed");
						}
					}
					return db.internal.advanceProviderWatchCursor(key, position);
				},
			};
			const { runSweep } = createRuntime(
				busyFeed(invoice.number, requests, state),
				crashingInternal,
			);
			expect((await runSweep(t1)).status).toBe("advanced");

			state.windowEndMs = t2;
			advancesBeforeCrash = 2;
			await expect(runSweep(t2)).rejects.toThrow("worker killed");
			const queryStartMs = t1 - DARAJA_PULL_OVERLAP_MS;
			expect(
				(await db.internal.findProviderWatchCursor(CURSOR_KEY))?.position,
			).toEqual({
				order: BigInt(t1),
				token: `pull-resume:${queryStartMs}:${t2}:20:20`,
			});
			expect(await receiptCopies()).toEqual({ matched: 1, repeated: 0 });

			requests.length = 0;
			expect((await runSweep(t3)).status).toBe("advanced");

			expect(requests[0]).toMatchObject({
				start_date: formatDarajaPullWindowDate(queryStartMs),
				end_date: formatDarajaPullWindowDate(t2),
				offset: 20,
			});
			expect(requests.map((request) => request.offset)).toEqual([
				...Array.from({ length: BUSY_PAGES - 19 }, (_, i) => i + 20),
				0,
			]);
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await receiptCopies()).toEqual({ matched: 1, repeated: 0 });
			const { transactions, clearing } = await settlementCounts();
			expect({ transactions, clearing }).toEqual({
				transactions: 1,
				clearing: 1,
			});
		});

		test("a rate-limited Pull read stops at the last stored offset and the next read resumes there", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const t1 = BASE_NOW_MS;
			const t2 = BASE_NOW_MS + 10 * 60_000;
			const t3 = BASE_NOW_MS + 20 * 60_000;
			const requests: PullTransactionsRequest[] = [];
			const state: BusyFeedState = {
				windowEndMs: null,
				throttleFromOffset: null,
			};
			const { runSweep } = createRuntime(
				busyFeed(invoice.number, requests, state),
			);
			expect((await runSweep(t1)).status).toBe("advanced");

			state.windowEndMs = t2;
			state.throttleFromOffset = 25;
			const throttled = await runSweep(t2);
			expect(throttled.status).toBe("failed");
			const failing = await db.internal.findProviderWatchCursor(CURSOR_KEY);
			expect(failing?.status).toBe(ProviderWatchCursorStatus.FAILING);
			expect(failing?.position).toEqual({
				order: BigInt(t1),
				token: `pull-resume:${t1 - DARAJA_PULL_OVERLAP_MS}:${t2}:20:20`,
			});

			requests.length = 0;
			state.throttleFromOffset = null;
			expect((await runSweep(t3)).status).toBe("advanced");
			expect(requests[0]?.offset).toBe(20);
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await receiptCopies()).toEqual({ matched: 1, repeated: 0 });
		});
	},
);
