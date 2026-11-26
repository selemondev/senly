import { randomUUID } from "node:crypto";

import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	CollectionMethod,
	Currency,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import {
	assertInvariants,
	type InvoiceRow,
	type LedgerLeg,
	type PaymentAttemptRow,
	type PaymentReceiptRow,
	perCurrencyConservation,
	type RevenueRecognitionSliceRow,
} from "@/core/invariants";
import { recognizeDueRevenue } from "@/core/ledger/accrual";
import { buildLedgerBalances } from "@/core/ledger/balances";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postPaymentCapture } from "@/core/payments/capture";
import { buildRevenueReport } from "@/core/reports/build";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import { createMySQLHarness } from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
const captureContext = partialFake<Pick<PaymentContext, "options" | "logger">>({
	options: partialFake<SenlyOptions>({}),
	logger: partialFake<PaymentContext["logger"]>({ warn: () => {} }),
});

interface Backend {
	readonly name: "postgres" | "mysql";
	readonly adapter: DBAdapter<SenlyOptions>;
	readonly internalAdapter: InternalAdapter;
	readonly rawQuery: (sql: string) => Promise<void>;
	readonly reset: () => Promise<void>;
}

let seededCustomerSeq = 0;

const seedPrepaidInvoice = async (
	backend: Backend,
	currency: Currency,
	amount: number,
	period: { start: Date; end: Date },
) => {
	seededCustomerSeq += 1;
	const customer = await backend.internalAdapter.createCustomer({
		email: `multi-${currency.toLowerCase()}-${randomUUID()}@example.com`,
		first_name: "Amina",
		phone_number: `+2547001${String(seededCustomerSeq).padStart(5, "0")}`,
	});
	const draft = await backend.internalAdapter.createInvoice({
		currency,
		customer_id: customer.id,
		collection_method: CollectionMethod.SEND_INVOICE,
		days_until_due: 7,
	});
	const ops = getAdapterOperations(backend.adapter);
	const rawInvoiceId = stripPrefix(draft.id);
	await ops.create("invoice_line_items", {
		invoice_id: rawInvoiceId,
		description: "Annual plan",
		quantity: 1,
		unit_amount: amount,
		amount,
		discount_amount: 0,
		tax_amount: 0,
		currency,
		period_start: period.start,
		period_end: period.end,
	});
	await ops.update("invoices", [{ field: "id", value: rawInvoiceId }], {
		subtotal: amount,
		total: amount,
		amount_due: amount,
	});
	const open = await backend.internalAdapter.finalizeInvoice(draft.id);
	if (!open) throw new Error("finalizeInvoice returned null");
	return { customer, invoice: open };
};

const readInvariantSnapshot = async (backend: Backend) => {
	const ops = getAdapterOperations(backend.adapter);
	const [entries, invoices, slices, attempts, receipts] = await Promise.all([
		ops.findAll("ledger_entries"),
		ops.findAll("invoices"),
		ops.findAll("revenue_recognition_slices"),
		ops.findAll("payment_attempts"),
		ops.findAll("payment_receipts"),
	]);
	const ledgerLegs: LedgerLeg[] = entries.map((row) => ({
		entryGroupId: String(row.entry_group_id),
		account: String(row.account),
		direction: row.direction === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
		amount: Number(row.amount),
		currency: String(row.currency),
		sourceType: String(row.source_type),
		sourceId: String(row.source_id),
		provider: row.provider ?? null,
	}));
	const invoiceRows: InvoiceRow[] = invoices.map((row) => ({
		id: String(row.id),
		subtotal: Number(row.subtotal),
		tax: Number(row.tax),
		discount: Number(row.discount),
		total: Number(row.total),
		amountPaid: Number(row.amount_paid),
		amountCredited: Number(row.amount_credited ?? 0),
		taxCredited: Number(row.tax_credited ?? 0),
		amountDue: Number(row.amount_due),
		status: String(row.status),
		currency: String(row.currency),
		finalizedAt: row.finalized_at ?? null,
		vatBasis: row.vat_basis ?? null,
	}));
	const sliceRows: RevenueRecognitionSliceRow[] = slices.map((row) => ({
		id: String(row.id),
		invoiceId: String(row.invoice_id),
		currency: String(row.currency),
	}));
	const attemptRows: PaymentAttemptRow[] = attempts.map((row) => ({
		id: String(row.id),
		paymentIntentId: String(row.payment_intent_id),
		status: String(row.status),
		receiptId: row.receipt_id ? String(row.receipt_id) : null,
	}));
	const receiptRows: PaymentReceiptRow[] = receipts.map((row) => ({
		id: String(row.id),
		paymentIntentId: row.payment_intent_id
			? String(row.payment_intent_id)
			: null,
		status: String(row.status),
	}));
	return {
		entries,
		slices,
		snapshot: {
			ledgerLegs,
			invoices: invoiceRows,
			revenueRecognitionSlices: sliceRows,
			paymentAttempts: attemptRows,
			paymentReceipts: receiptRows,
			payoutPortProviders: new Set(["DARAJA"]),
		},
	};
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"per-currency recognition slices and effective_at (PostgreSQL and MySQL)",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		let backends: Backend[];

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			const runtime = await createMySqlRuntime(
				partialFake<MySqlPool>(mysql.pool),
				{ portableSchema: senlySchema },
			);
			// SAFETY: drizzleAdapter returns a DBAdapter<SenlyOptions> when configured with SenlyOptions.
			const mysqlAdapter = drizzleAdapter(runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			const mysqlInternal = createInternalAdapter(mysqlAdapter, {
				instanceSecret: "mysql-harness-instance-secret-0123456789abcdef",
			});

			const resetMysql = async () => {
				const conn = await mysql.pool.getConnection();
				try {
					await conn.query("SET FOREIGN_KEY_CHECKS = 0");
					for (const table of [
						"ledger_entries",
						"revenue_recognition_slices",
						"payment_attempts",
						"payment_receipts",
						"transactions",
						"payment_intents",
						"invoice_line_items",
						"invoices",
						"invoice_number_sequences",
						"events",
						"customers",
					]) {
						await conn.query(`TRUNCATE TABLE \`${table}\``);
					}
					await conn.query("SET FOREIGN_KEY_CHECKS = 1");
				} finally {
					conn.release();
				}
			};

			backends = [
				{
					name: "postgres",
					adapter: pg.adapter,
					internalAdapter: pg.internalAdapter,
					rawQuery: async (sql) => {
						await pg.pool.query(sql);
					},
					reset: pg.reset,
				},
				{
					name: "mysql",
					adapter: mysqlAdapter,
					internalAdapter: mysqlInternal,
					rawQuery: async (sql) => {
						await mysql.pool.query(sql);
					},
					reset: resetMysql,
				},
			];
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		it("writes one recognition posting per currency and passes perCurrencyConservation on PostgreSQL and MySQL", async () => {
			for (const backend of backends) {
				await backend.reset();
				const start = new Date(Date.now() - 3_600_000);
				const end = new Date(start);
				end.setUTCMonth(end.getUTCMonth() + 3);

				await seedPrepaidInvoice(backend, Currency.KES, 300_000, {
					start,
					end,
				});
				await seedPrepaidInvoice(backend, Currency.KES, 600_000, {
					start,
					end,
				});
				await seedPrepaidInvoice(backend, Currency.USD, 30_000, { start, end });
				await seedPrepaidInvoice(backend, Currency.USD, 60_000, { start, end });

				const before = await readInvariantSnapshot(backend);
				expect(
					before.slices.filter((slice) => slice.currency === Currency.KES),
				).toHaveLength(4);
				expect(
					before.slices.filter((slice) => slice.currency === Currency.USD),
				).toHaveLength(4);
				expect(
					before.entries.every((entry) => entry.effective_at === null),
				).toBe(true);
				assertInvariants(before.snapshot);
				assertInvariants(before.snapshot, [perCurrencyConservation]);
				expect(await checkLedgerConservation(backend.adapter)).toEqual([]);

				const recognizeAllAt = new Date(end.getTime() + 86_400_000);
				const recognizedCount = await recognizeDueRevenue(
					backend.adapter,
					recognizeAllAt,
				);
				expect(recognizedCount, `${backend.name} recognized 8 slices`).toBe(8);

				const after = await readInvariantSnapshot(backend);
				const recognitionLegs = after.entries.filter(
					(entry) => entry.source_type === "revenue_recognition",
				);
				const groups = new Map<string, typeof recognitionLegs>();
				for (const leg of recognitionLegs) {
					const groupId = String(leg.entry_group_id);
					const bucket = groups.get(groupId);
					if (bucket) bucket.push(leg);
					else groups.set(groupId, [leg]);
				}
				expect(
					groups.size,
					`${backend.name} writes exactly one posting group per currency`,
				).toBe(2);

				const totalsByCurrency = new Map<string, number>();
				for (const legs of groups.values()) {
					const currencies = new Set(legs.map((leg) => leg.currency));
					expect(currencies.size).toBe(1);
					const currency = [...currencies][0]!;
					const revLeg = legs.find(
						(leg) =>
							leg.account === LedgerAccount.REVENUE &&
							leg.direction === LedgerDirection.CREDIT,
					);
					const defLeg = legs.find(
						(leg) =>
							leg.account === LedgerAccount.DEFERRED_REVENUE &&
							leg.direction === LedgerDirection.DEBIT,
					);
					expect(Number(revLeg?.amount)).toBe(Number(defLeg?.amount));
					totalsByCurrency.set(currency, Number(revLeg?.amount));
				}
				expect(totalsByCurrency.get(Currency.KES)).toBe(600_000);
				expect(totalsByCurrency.get(Currency.USD)).toBe(60_000);

				assertInvariants(after.snapshot);
				assertInvariants(after.snapshot, [perCurrencyConservation]);
				expect(await checkLedgerConservation(backend.adapter)).toEqual([]);
			}
		});

		it("reconciles deferred revenue per currency even when KES and USD errors cancel out", async () => {
			for (const backend of backends) {
				await backend.reset();
				const start = new Date(Date.now() - 3_600_000);
				const end = new Date(start);
				end.setUTCMonth(end.getUTCMonth() + 2);

				const kes = await seedPrepaidInvoice(backend, Currency.KES, 20_000, {
					start,
					end,
				});
				const usd = await seedPrepaidInvoice(backend, Currency.USD, 20_000, {
					start,
					end,
				});
				const ops = getAdapterOperations(backend.adapter);
				const kesSlice = (
					await ops.findAll("revenue_recognition_slices", [
						{ field: "invoice_id", value: stripPrefix(kes.invoice.id) },
					])
				)[0]!;
				const usdSlice = (
					await ops.findAll("revenue_recognition_slices", [
						{ field: "invoice_id", value: stripPrefix(usd.invoice.id) },
					])
				)[0]!;

				await ops.update(
					"revenue_recognition_slices",
					[{ field: "id", value: kesSlice.id }],
					{ amount: Number(kesSlice.amount) + 500 },
				);
				await ops.update(
					"revenue_recognition_slices",
					[{ field: "id", value: usdSlice.id }],
					{ amount: Number(usdSlice.amount) - 500 },
				);

				const deferredViolations = (
					await checkLedgerConservation(backend.adapter)
				).filter(
					(violation) =>
						violation.invariant === "I14_DEFERRED_REVENUE_SCHEDULED",
				);
				expect(
					deferredViolations.map((violation) => violation.evidence),
					`${backend.name} reports both KES and USD mismatches`,
				).toEqual([
					{
						currency: Currency.KES,
						scheduledForRecognition: 10_500,
						deferredRevenuePosted: 10_000,
					},
					{
						currency: Currency.USD,
						scheduledForRecognition: 9_500,
						deferredRevenuePosted: 10_000,
					},
				]);
			}
		});

		it("sets effective_at on captures from latest settled receipt occurred_at while existing rows keep NULL", async () => {
			for (const backend of backends) {
				await backend.reset();
				const existing = await seedPrepaidInvoice(
					backend,
					Currency.KES,
					10_000,
					{
						start: new Date("2026-01-01T00:00:00Z"),
						end: new Date("2026-02-01T00:00:00Z"),
					},
				);

				const customer = existing.customer;
				const intent = await backend.internalAdapter.createPaymentIntent({
					amount: 10_000,
					currency: Currency.KES,
					phone_number: "+254700000000",
					customer_id: customer.id,
					provider: "DARAJA",
					invoice_id: existing.invoice.id,
				});
				const earlierSec = Math.floor(
					new Date("2025-11-10T08:00:00Z").getTime() / 1000,
				);
				const latestSec = Math.floor(
					new Date("2025-11-15T14:30:00Z").getTime() / 1000,
				);
				const firstReceipt = await backend.internalAdapter.createPaymentReceipt(
					{
						provider: "DARAJA",
						provider_transaction_id: `RCPT_A_${randomUUID().slice(0, 8)}`,
						payment_reference: "INV-A",
						amount: 4_000,
						currency: Currency.KES,
						provider_transaction_time: "20251110080000",
						provider_recorded_at: earlierSec,
						receiver_account_id: "600000",
						payer_phone_number: "+254700000000",
						normalized_payer_phone_number: "+254700000000",
						payer_is_masked: false,
						payment_intent_id: intent.id,
						raw_payload: {},
						network: "mpesa",
						asset_id: "KES",
						asset_amount: "4000",
					},
				);
				const latestReceipt =
					await backend.internalAdapter.createPaymentReceipt({
						provider: "DARAJA",
						provider_transaction_id: `RCPT_B_${randomUUID().slice(0, 8)}`,
						payment_reference: "INV-B",
						amount: 6_000,
						currency: Currency.KES,
						provider_transaction_time: "20251115143000",
						provider_recorded_at: latestSec,
						receiver_account_id: "600000",
						payer_phone_number: "+254700000000",
						normalized_payer_phone_number: "+254700000000",
						payer_is_masked: false,
						payment_intent_id: intent.id,
						raw_payload: {},
						network: "mpesa",
						asset_id: "KES",
						asset_amount: "6000",
					});
				void firstReceipt;

				await backend.internalAdapter.createPaymentAttempt({
					payment_intent_id: intent.id,
					provider: "DARAJA",
					network: "mpesa",
					account: "600000",
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					amount: 10_000,
					currency: Currency.KES,
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: 10_000n,
					receipt_id: stripPrefix(latestReceipt.id),
				});

				await runWithTransaction(
					backend.adapter,
					async () => {
						await backend.internalAdapter.updatePaymentIntentStatusIfCurrent(
							intent.id,
							[PaymentIntentStatus.REQUIRES_CONFIRMATION],
							{
								status: PaymentIntentStatus.SUCCEEDED,
								completed_at: new Date(),
							},
						);
						await postPaymentCapture(
							backend.adapter,
							backend.internalAdapter,
							captureContext,
							intent,
						);
					},
					{ requireTransaction: true },
				);

				const state = await readInvariantSnapshot(backend);
				const invoiceLegs = state.entries.filter(
					(entry) => entry.source_type === "invoice",
				);
				const captureLegs = state.entries.filter(
					(entry) => entry.source_type === "payment_intent",
				);
				expect(invoiceLegs.length).toBeGreaterThan(0);
				expect(
					invoiceLegs.every((entry) => entry.effective_at === null),
					`${backend.name} existing non-capture rows keep effective_at NULL`,
				).toBe(true);
				expect(captureLegs.length).toBeGreaterThan(0);
				expect(
					captureLegs.every(
						(entry) => entry.effective_at?.getTime() === latestSec * 1000,
					),
					`${backend.name} capture sets effective_at to latest settled receipt occurred_at`,
				).toBe(true);

				await expect(
					backend.rawQuery(
						`UPDATE ledger_entries SET effective_at = CURRENT_TIMESTAMP WHERE id = '${invoiceLegs[0]!.id}'`,
					),
					`${backend.name} immutable ledger rows cannot be updated`,
				).rejects.toThrow();

				assertInvariants(state.snapshot);
				assertInvariants(state.snapshot, [perCurrencyConservation]);

				const nowSec = Math.floor(Date.now() / 1000);
				const reportStart = nowSec - 3600;
				const reportEnd = nowSec + 3600;
				const balances = await buildLedgerBalances(backend.adapter, {
					created_gte: reportStart,
					created_lt: reportEnd,
				});
				const clearing = balances.data.find(
					(row) => row.account === "PROVIDER_CLEARING",
				);
				expect(clearing?.debit).toBe(10_000);

				const revenueReport = await buildRevenueReport(
					backend.adapter,
					{ start: reportStart, end: reportEnd, interval: "day" },
					reportEnd,
				);
				expect(
					revenueReport.data.reduce(
						(sum, period) => sum + period.payments_collected,
						0,
					),
				).toBe(10_000);
			}
		});
	},
);
