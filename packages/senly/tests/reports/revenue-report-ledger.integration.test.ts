import { setDefaultTimeout } from "bun:test";

import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	RefundStatus,
} from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { exportLedgerEntries } from "@/core/api/routes/ledger/index";
import {
	exportRevenueReport,
	retrieveRevenueReport,
} from "@/core/api/routes/reports/index";
import { runWithTransaction } from "@/core/context";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { postPaymentCapture } from "@/core/payments/capture";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { reportPeriods } from "@/core/reports/mrr";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { RevenueReportResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const utc = (iso: string) => Date.parse(iso) / 1000;
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});
const captureContext = partialFake<Pick<PaymentContext, "options" | "logger">>({
	options: {},
	logger: { warn: () => {} },
});

type LedgerRow = { account: string; direction: string; amount: number };
type LedgerFigures = {
	payments_collected: number;
	refunded: number;
	net_revenue: number;
	vat_collected: number;
};

const START = utc("2025-01-31T00:00:00Z");
const END = utc("2025-04-15T00:00:00Z");

describe.skipIf(skip !== null)(
	"revenue report against the ledger export (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "revenue-report-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await kit.internalAdapter.ensureInvoiceNumberSequence();
		}, 60_000);

		let seq = 0;
		const next = () => {
			seq += 1;
			return String(seq);
		};

		const seedPrice = async (unitAmount: number, tax?: number) => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
					tax,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const settleAt = async (
			sourceType: string,
			sourceId: string,
			at: string,
			table?: { name: string; column: string },
		) => {
			await kit.unguardedQuery(
				["ledger_entries"],
				"update ledger_entries set created_at = $3 where source_type = $1 and source_id = $2",
				[sourceType, stripPrefix(sourceId), new Date(at)],
			);
			if (table) {
				await kit.unguardedQuery(
					[table.name],
					`update ${table.name} set ${table.column} = $2 where id = $1`,
					[stripPrefix(sourceId), new Date(at)],
				);
			}
		};

		const seedInvoice = async (
			price: { id: string; unit_amount: number | null },
			finalizedAt: string,
		) => {
			if (price.unit_amount === null) {
				throw new Error(`price ${price.id} has no unit_amount`);
			}
			const key = next();
			const customer = await kit.internalAdapter.createCustomer({
				email: `revenue-${key}@example.com`,
				first_name: "Amina",
				phone_number: `+2547${key.padStart(8, "0")}`,
			});
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Plan",
				quantity: 1,
				unit_amount: price.unit_amount,
				currency: Currency.KES,
				price_id: price.id,
			});
			const invoice = await kit.internalAdapter.finalizeInvoice(draft.id);
			if (!invoice) throw new Error("finalize returned nothing");
			await settleAt("invoice", invoice.id, finalizedAt, {
				name: "invoices",
				column: "finalized_at",
			});
			return { customer, invoice };
		};

		const pay = async (
			seeded: { customer: { id: string }; invoice: { id: string } },
			amount: number,
			paidAt: string,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: seeded.customer.id,
				provider: "DARAJA",
				invoice_id: seeded.invoice.id,
			});
			await runWithTransaction(
				kit.adapter,
				async () => {
					const succeeded =
						await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
							intent.id,
							[PaymentIntentStatus.REQUIRES_CONFIRMATION],
							{
								status: PaymentIntentStatus.SUCCEEDED,
								completed_at: new Date(),
							},
						);
					if (!succeeded) throw new Error("intent did not succeed");
					await postPaymentCapture(
						kit.adapter,
						kit.internalAdapter,
						captureContext,
						intent,
					);
					await applySucceededPaymentToInvoice(kit.internalAdapter, succeeded, {
						apiVersion: "2026-11-26",
						requestId: "revenue-report-test",
						refundUnapplied: true,
					});
				},
				{ requireTransaction: true },
			);
			await settleAt("payment_intent", intent.id, paidAt);
			return intent;
		};

		const refund = async (
			seeded: { customer: { id: string } },
			intent: { id: string },
			amount: number,
			refundedAt: string,
		) => {
			const created = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: seeded.customer.id,
				amount,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			await runWithTransaction(
				kit.adapter,
				async () => {
					await kit.internalAdapter.updateRefundStatusIfCurrent(
						created.id,
						[RefundStatus.PROCESSING],
						{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
					);
					await postSettledRefund(kit.adapter, kit.internalAdapter, created, 0);
				},
				{ requireTransaction: true },
			);
			await settleAt("refund", created.id, refundedAt);
		};

		const seedLedger = async () => {
			const taxed100k = await seedPrice(100_000, 16);
			const taxed200k = await seedPrice(200_000, 16);
			const untaxed250k = await seedPrice(250_000);

			const first = await seedInvoice(taxed100k, "2025-01-31T00:00:00Z");
			const firstPayment = await pay(first, 116_000, "2025-02-10T00:00:00Z");
			await refund(first, firstPayment, 116_000, "2025-04-02T00:00:00Z");

			const second = await seedInvoice(untaxed250k, "2025-02-20T00:00:00Z");
			await pay(second, 250_000, "2025-02-28T00:00:00Z");

			const third = await seedInvoice(taxed200k, "2025-03-15T00:00:00Z");
			const thirdPayment = await pay(third, 232_000, "2025-03-20T00:00:00Z");
			await refund(third, thirdPayment, 58_000, "2025-03-25T00:00:00Z");

			const voided = await seedInvoice(taxed100k, "2025-03-02T00:00:00Z");
			await runWithTransaction(
				kit.adapter,
				() => kit.internalAdapter.voidInvoice(voided.invoice.id),
				{ requireTransaction: true },
			);
			await settleAt(
				"invoice_void",
				voided.invoice.id,
				"2025-03-03T00:00:00Z",
				{
					name: "invoices",
					column: "voided_at",
				},
			);

			const unpaid = await seedInvoice(taxed100k, "2025-04-05T00:00:00Z");
			await runWithTransaction(
				kit.adapter,
				() => kit.internalAdapter.markUncollectible(unpaid.invoice.id),
				{ requireTransaction: true },
			);
			await kit.unguardedQuery(
				["invoices"],
				"update invoices set marked_uncollectible_at = $2 where id = $1",
				[stripPrefix(unpaid.invoice.id), new Date("2025-04-08T00:00:00Z")],
			);
		};

		type ReportEndpoint =
			| ReturnType<typeof retrieveRevenueReport>
			| ReturnType<typeof exportRevenueReport>
			| ReturnType<typeof exportLedgerEntries>;

		const call = async (
			endpoint: ReportEndpoint,
			query: Record<string, string | number>,
		): Promise<Response> => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const direct = endpoint as DirectEndpoint;
			const response = await direct({
				method: "GET",
				query,
				context,
				request: new Request("https://merchant.example.com"),
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new Error("Expected Response");
			}
			return response;
		};

		const revenueReport = async (
			interval: "day" | "week" | "month",
			start = START,
			end = END,
		): Promise<RevenueReportResponse> => {
			const response = await call(retrieveRevenueReport(rateLimiters), {
				start,
				end,
				interval,
			});
			// SAFETY: retrieveRevenueReport returns a JSON body matching RevenueReportResponse.
			return (await response.json()) as RevenueReportResponse;
		};

		const ledgerExport = async (createdGte: number, createdLt: number) => {
			const response = await call(exportLedgerEntries(rateLimiters), {
				created_gte: createdGte,
				created_lt: createdLt,
			});
			const [header, ...rows] = (await response.text())
				.split("\r\n")
				.filter((line) => line !== "");
			const columns = header!.split(",");
			return rows.map((row): LedgerRow => {
				const fields = row.split(",");
				expect(fields).toHaveLength(columns.length);
				return {
					account: fields[columns.indexOf("account")]!,
					direction: fields[columns.indexOf("direction")]!,
					amount: Number(fields[columns.indexOf("amount")]),
				};
			});
		};

		const signed = (
			rows: LedgerRow[],
			account: string,
			direction: "DEBIT" | "CREDIT",
		) =>
			rows.reduce(
				(total, row) =>
					row.account === account && row.direction === direction
						? total + row.amount
						: total,
				0,
			);

		const fromExport = (rows: LedgerRow[]): LedgerFigures => ({
			payments_collected: signed(rows, "PROVIDER_CLEARING", "DEBIT"),
			refunded: signed(rows, "PROVIDER_CLEARING", "CREDIT"),
			net_revenue:
				signed(rows, "REVENUE", "CREDIT") - signed(rows, "REVENUE", "DEBIT"),
			vat_collected:
				signed(rows, "VAT_PAYABLE", "CREDIT") -
				signed(rows, "VAT_PAYABLE", "DEBIT"),
		});

		it("equals the ledger export for every period of the same range", async () => {
			await seedLedger();

			const report = await revenueReport("month");

			expect(report.data).toHaveLength(3);
			for (const period of report.data) {
				const expected = fromExport(
					await ledgerExport(period.period_start, period.period_end),
				);
				expect({
					payments_collected: period.payments_collected,
					refunded: period.refunded,
					net_revenue: period.net_revenue,
					vat_collected: period.vat_collected,
				}).toEqual(expected);
			}
		});

		it("equals the ledger export for the whole range and the figures a person adds up by hand", async () => {
			await seedLedger();

			const report = await revenueReport("month");
			const whole = fromExport(await ledgerExport(START, END));
			const total = (field: keyof LedgerFigures) =>
				report.data.reduce((sum, period) => sum + period[field], 0);

			expect(total("payments_collected")).toBe(whole.payments_collected);
			expect(total("refunded")).toBe(whole.refunded);
			expect(total("net_revenue")).toBe(whole.net_revenue);
			expect(total("vat_collected")).toBe(whole.vat_collected);
			expect(report.data).toMatchObject([
				{
					payments_collected: 116_000,
					refunded: 0,
					net_revenue: 350_000,
					vat_collected: 16_000,
					invoiced: 366_000,
					voided: 0,
					credit_notes: 0,
					net_invoiced: 366_000,
					uncollectible: 0,
				},
				{
					payments_collected: 482_000,
					refunded: 58_000,
					net_revenue: 150_000,
					vat_collected: 24_000,
					invoiced: 348_000,
					voided: 116_000,
					credit_notes: 0,
					net_invoiced: 232_000,
					uncollectible: 0,
				},
				{
					payments_collected: 0,
					refunded: 116_000,
					net_revenue: 0,
					vat_collected: -16_000,
					invoiced: 116_000,
					voided: 0,
					credit_notes: 0,
					net_invoiced: 116_000,
					uncollectible: 116_000,
				},
			]);
		});

		it("puts an entry made exactly at a period boundary in the period that starts there", async () => {
			await seedLedger();

			const report = await revenueReport("month");

			expect(report.data[0]!.period_end).toBe(utc("2025-02-28T00:00:00Z"));
			expect(report.data[0]!.payments_collected).toBe(116_000);
			expect(report.data[1]!.payments_collected).toBe(482_000);
		});

		it("equals the ledger export for day and week periods", async () => {
			await seedLedger();

			for (const [interval, start, end] of [
				["week", utc("2025-02-05T06:00:00Z"), utc("2025-04-10T00:00:00Z")],
				["day", utc("2025-02-26T12:00:00Z"), utc("2025-03-04T12:00:00Z")],
			] as const) {
				const report = await revenueReport(interval, start, end);

				expect(report.data.length).toBeGreaterThan(5);
				let counted = 0;
				for (const period of report.data) {
					const expected = fromExport(
						await ledgerExport(period.period_start, period.period_end),
					);
					counted += expected.payments_collected;
					expect({
						payments_collected: period.payments_collected,
						refunded: period.refunded,
						net_revenue: period.net_revenue,
						vat_collected: period.vat_collected,
					}).toEqual(expected);
				}
				expect(counted).toBeGreaterThan(0);
			}
		});

		const perPeriodReference = async (
			interval: "day" | "week" | "month",
			start: number,
			end: number,
		) => {
			const ops = getAdapterOperations(kit.adapter);
			const sums = async (
				model: "ledger_entries" | "invoices" | "credit_notes",
				groupBy: string,
				field: string,
				at: string,
				where: Array<{ field: string; value: string | null; operator?: "ne" }>,
				period: { start: number; end: number },
			) =>
				Object.fromEntries(
					(
						await ops.sumBy(model, groupBy, field, [
							...where,
							{
								field: at,
								value: new Date(period.start * 1000),
								operator: "gte",
							},
							{ field: at, value: new Date(period.end * 1000), operator: "lt" },
						])
					).map(({ key, sum }) => [key, Number(sum)]),
				);
			const total = (groups: Record<string, number>) =>
				Object.values(groups).reduce((sum, value) => sum + value, 0);
			const rows = [];
			for (const period of reportPeriods({ start, end, interval })) {
				const debits = await sums(
					"ledger_entries",
					"account",
					"amount",
					"created_at",
					[{ field: "direction", value: "DEBIT" }],
					period,
				);
				const credits = await sums(
					"ledger_entries",
					"account",
					"amount",
					"created_at",
					[{ field: "direction", value: "CREDIT" }],
					period,
				);
				const invoiced = total(
					await sums(
						"invoices",
						"currency",
						"total",
						"finalized_at",
						[],
						period,
					),
				);
				const voided =
					total(
						await sums(
							"invoices",
							"currency",
							"total",
							"voided_at",
							[{ field: "finalized_at", value: null, operator: "ne" }],
							period,
						),
					) -
					total(
						await sums(
							"invoices",
							"currency",
							"amount_credited",
							"voided_at",
							[{ field: "finalized_at", value: null, operator: "ne" }],
							period,
						),
					);
				const creditNotes =
					total(
						await sums(
							"credit_notes",
							"currency",
							"amount",
							"created_at",
							[],
							period,
						),
					) -
					total(
						await sums(
							"credit_notes",
							"currency",
							"amount",
							"voided_at",
							[],
							period,
						),
					);
				const vatCollected =
					(credits.VAT_PAYABLE ?? 0) - (debits.VAT_PAYABLE ?? 0);
				rows.push({
					period_start: period.start,
					period_end: period.end,
					currency: "KES",
					payments_collected: debits.PROVIDER_CLEARING ?? 0,
					refunded: credits.PROVIDER_CLEARING ?? 0,
					net_revenue: (credits.REVENUE ?? 0) - (debits.REVENUE ?? 0),
					vat_collected: vatCollected,
					vat_due: vatCollected,
					vat_due_cash: vatCollected,
					vat_due_accrual: 0,
					rounding_differences:
						(credits.ROUNDING_DIFFERENCES ?? 0) -
						(debits.ROUNDING_DIFFERENCES ?? 0),
					invoiced,
					voided,
					credit_notes: creditNotes,
					net_invoiced: invoiced - voided - creditNotes,
					uncollectible: total(
						await sums(
							"invoices",
							"currency",
							"amount_due",
							"marked_uncollectible_at",
							[],
							period,
						),
					),
				});
			}
			return rows;
		};

		it("matches the one-query-per-period sums for day, week and month periods that start at midnight in Nairobi", async () => {
			await seedLedger();
			const price = await seedPrice(100_000, 16);
			const before = await seedInvoice(price, "2025-03-01T20:59:59Z");
			await pay(before, 116_000, "2025-03-01T20:59:59Z");
			const after = await seedInvoice(price, "2025-03-01T21:00:00Z");
			const afterPayment = await pay(after, 116_000, "2025-03-01T21:00:00Z");
			await refund(after, afterPayment, 58_000, "2025-03-02T20:59:59Z");

			const nairobiMidnight = utc("2025-02-28T21:00:00Z");
			for (const [interval, end] of [
				["day", utc("2025-03-06T21:00:00Z")],
				["week", utc("2025-04-30T21:00:00Z")],
				["month", utc("2025-06-28T21:00:00Z")],
			] as const) {
				const report = await revenueReport(interval, nairobiMidnight, end);
				expect(report.data).toEqual(
					await perPeriodReference(interval, nairobiMidnight, end),
				);
			}

			const days = (
				await revenueReport("day", nairobiMidnight, utc("2025-03-06T21:00:00Z"))
			).data;
			expect(days[1]).toMatchObject({
				period_start: utc("2025-03-01T21:00:00Z"),
				payments_collected: 116_000,
				invoiced: 232_000,
			});
			expect(days[0]).toMatchObject({
				period_start: nairobiMidnight,
				payments_collected: 116_000,
				invoiced: 116_000,
			});
			expect(days.some((day) => day.payments_collected === 0)).toBe(true);
		});

		it("writes the same four figures in the CSV export as in the JSON report", async () => {
			await seedLedger();

			const report = await revenueReport("month");
			const response = await call(exportRevenueReport(rateLimiters), {
				start: START,
				end: END,
				interval: "month",
			});
			const [header, ...rows] = (await response.text())
				.split("\r\n")
				.filter((line) => line !== "");
			const columns = header!.split(",");

			expect(rows).toHaveLength(3);
			for (const [index, row] of rows.entries()) {
				const fields = row.split(",");
				const period = report.data[index]!;
				for (const column of [
					"payments_collected",
					"refunded",
					"net_revenue",
					"vat_collected",
				] as const) {
					expect(Number(fields[columns.indexOf(column)])).toBe(period[column]);
				}
			}
		});

		it("returns no rows for a range without any subscription, invoice or ledger entry", async () => {
			const report = await revenueReport("month");

			expect(report.data).toEqual([]);
		});
	},
);
