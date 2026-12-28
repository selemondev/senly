import { setDefaultTimeout } from "bun:test";

import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	exportLedgerEntries,
	listLedgerEntries,
	retrieveLedgerBalances,
} from "@/core/api/routes/ledger/index";
import {
	exportChurnReport,
	exportMrrReport,
	exportRevenueReport,
	exportUsageRevenueReport,
	retrieveChurnReport,
	retrieveMrrReport,
	retrieveRevenueReport,
	retrieveUsageRevenueReport,
} from "@/core/api/routes/reports/index";
import { runWithTransaction } from "@/core/context";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { paymentAttemptResponse } from "@/core/db/adapters/internal/responses/billing";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { postPaymentCapture } from "@/core/payments/capture";
import {
	creditPaymentReceipt,
	findPaymentReceipt,
} from "@/core/payments/credit-payment-receipt";
import { paymentLineOptionsFor } from "@/core/payments/payment-line";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { readNetworkDirectory } from "@/core/providers/load";
import {
	churnReportResponseSchema,
	type EventResponse,
	ledgerBalanceReportResponseSchema,
	ledgerEntryListResponseSchema,
	mrrReportResponseSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	revenueReportResponseSchema,
	usageRevenueReportResponseSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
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
	logger: partialFake<PaymentContext["logger"]>({ warn: () => {} }),
});

describe.skipIf(skip !== null)(
	"per-currency reports, MRR, CSV exports, payment_line and timestamps (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			const paymentRegistry = createTestPaymentRegistry();
			kit = await createTestDatabase("2026-11-26", () => paymentRegistry);
			context = partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({
					version: "2026-11-26",
				}),
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry,
				networkDirectory: readNetworkDirectory(paymentRegistry.catalog),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});
		}, 120_000);

		afterAll(async () => {
			context?.paymentRegistry.shutdown();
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

		const call = async (
			endpoint: DirectEndpoint,
			query: Record<string, string | number> = {},
		): Promise<Response> => {
			const response = await endpoint({
				method: "GET",
				query,
				context,
				request: new Request("https://merchant.example.com"),
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new TypeError("route did not return a Response");
			}
			return response;
		};

		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const mrrRoute = retrieveMrrReport(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const churnRoute = retrieveChurnReport(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const revenueRoute = retrieveRevenueReport(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const usageRevenueRoute = retrieveUsageRevenueReport(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const exportMrrRoute = exportMrrReport(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const exportChurnRoute = exportChurnReport(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const exportRevenueRoute = exportRevenueReport(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const exportUsageRevenueRoute = exportUsageRevenueReport(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const balancesRoute = retrieveLedgerBalances(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const ledgerEntriesRoute = listLedgerEntries(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const exportLedgerRoute = exportLedgerEntries(
			rateLimiters,
		) as DirectEndpoint;

		const seedCustomer = () => {
			const key = next();
			return kit.internalAdapter.createCustomer({
				email: `multi-${key}@example.com`,
				first_name: "Amina",
				phone_number: `+2547${key.padStart(8, "0")}`,
			});
		};

		const seedPrice = async (
			currency: Currency,
			unitAmount: number,
			tax?: number,
		) => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${currency} ${next()}`,
					type: Product.SERVICE,
					tax,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const subscribeAt = async (
			customerId: string,
			priceId: string,
			since: string,
			endedAt?: string,
		) => {
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await kit.unguardedQuery(
				["subscriptions"],
				`update subscriptions set created_at = $2, updated_at = $2,
				   current_period_start = $2, billing_cycle_anchor = $2,
				   status = $3, ended_at = $4
				 where id = $1`,
				[
					stripPrefix(subscription.id),
					new Date(since),
					endedAt ? SubscriptionStatus.CANCELED : SubscriptionStatus.ACTIVE,
					endedAt ? new Date(endedAt) : null,
				],
			);
			const { rows } = await kit.pool.query<{ id: string; status: string }>(
				"select id, status from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			for (const invoice of rows) {
				if (invoice.status === "DRAFT") {
					await kit.internalAdapter.finalizeInvoice(invoice.id);
				}
				await kit.unguardedQuery(
					["invoices"],
					`update invoices set period_start = $2, created_at = $2, finalized_at = $2 where id = $1`,
					[stripPrefix(invoice.id), new Date(since)],
				);
				await kit.unguardedQuery(
					["ledger_entries"],
					`update ledger_entries set created_at = $2 where source_type = 'invoice' and source_id = $1`,
					[stripPrefix(invoice.id), new Date(since)],
				);
			}
			return subscription;
		};

		const seedAndPayInvoice = async (input: {
			customerId: string;
			currency: Currency;
			unitAmount: number;
			tax?: number;
			meterId?: string;
			quantity?: number;
			finalizedAt: string;
			paidAt: string;
			occurredAt?: string;
		}) => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Invoice Product ${next()}`,
					type: Product.SERVICE,
					tax: input.tax,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: input.unitAmount,
					currency: input.currency,
					type: Price.ONE_TIME,
				}),
			);
			const draft = await kit.internalAdapter.createInvoice({
				currency: input.currency,
				customer_id: input.customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Service",
				quantity: input.quantity ?? 1,
				unit_amount: input.unitAmount,
				currency: input.currency,
				price_id: price.id,
			});
			const finalized = await kit.internalAdapter.finalizeInvoice(draft.id);
			if (!finalized) throw new Error("finalize returned null");
			if (input.meterId) {
				await kit.unguardedQuery(
					["invoice_line_items"],
					"update invoice_line_items set meter_id = $2 where invoice_id = $1",
					[stripPrefix(finalized.id), stripPrefix(input.meterId)],
				);
			}
			await kit.unguardedQuery(
				["invoices"],
				"update invoices set finalized_at = $2, created_at = $2 where id = $1",
				[stripPrefix(finalized.id), new Date(input.finalizedAt)],
			);
			await kit.unguardedQuery(
				["ledger_entries"],
				"update ledger_entries set created_at = $2 where source_type = 'invoice' and source_id = $1",
				[stripPrefix(finalized.id), new Date(input.finalizedAt)],
			);

			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: finalized.total,
				currency: input.currency,
				phone_number: "+254700000000",
				customer_id: input.customerId,
				provider: "daraja",
				invoice_id: finalized.id,
			});

			const receiptOccurred = new Date(input.occurredAt ?? input.paidAt);
			const receipt = await kit.internalAdapter.createPaymentReceipt({
				provider: "daraja",
				network: "mpesa",
				asset_id: input.currency,
				asset_amount: String(finalized.total),
				currency: input.currency,
				provider_transaction_id: `RCPT${next().padStart(6, "0")}`,
				payment_reference: finalized.number ?? "INV",
				amount: finalized.total,
				provider_transaction_time: "20260115100000",
				occurred_at: Math.floor(receiptOccurred.getTime() / 1000),
				account: "174379",
				payer_phone_number: "+254700000000",
				payer_is_masked: false,
				raw: {},
				payment_intent_id: intent.id,
				matched_invoice_id: finalized.id,
				status: "SETTLED",
			});
			await kit.unguardedQuery(
				["payment_receipts"],
				"update payment_receipts set settled_at = $2 where id = $1",
				[stripPrefix(receipt.id), new Date(input.paidAt)],
			);

			await runWithTransaction(
				kit.adapter,
				async () => {
					const succeeded =
						await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
							intent.id,
							[PaymentIntentStatus.REQUIRES_CONFIRMATION],
							{
								status: PaymentIntentStatus.SUCCEEDED,
								completed_at: new Date(input.paidAt),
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
						requestId: "per-currency-reports-test",
						refundUnapplied: true,
					});
				},
				{ requireTransaction: true },
			);
			await kit.unguardedQuery(
				["ledger_entries"],
				"update ledger_entries set created_at = $2 where source_type = 'payment_intent' and source_id = $1",
				[stripPrefix(intent.id), new Date(input.paidAt)],
			);
			return { invoice: finalized, intent, receipt };
		};

		it("AC1 & AC3: KES + USD fixtures produce one row per (period, currency) with no cross-currency sums and currency column on every CSV export", async () => {
			const customer = await seedCustomer();
			const meter = await kit.internalAdapter.createMeter({
				name: "API Calls",
				slug: "api_calls",
				event_name: "api.call",
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			});

			await seedAndPayInvoice({
				customerId: customer.id,
				currency: Currency.KES,
				unitAmount: 100_000,
				tax: 16,
				meterId: meter.id,
				quantity: 2,
				finalizedAt: "2026-01-10T10:00:00Z",
				paidAt: "2026-01-12T10:00:00Z",
			});
			await seedAndPayInvoice({
				customerId: customer.id,
				currency: Currency.USD,
				unitAmount: 1_000,
				meterId: meter.id,
				quantity: 4,
				finalizedAt: "2026-01-15T10:00:00Z",
				paidAt: "2026-01-16T10:00:00Z",
			});
			await seedAndPayInvoice({
				customerId: customer.id,
				currency: Currency.USD,
				unitAmount: 2_500,
				meterId: meter.id,
				quantity: 3,
				finalizedAt: "2026-02-05T10:00:00Z",
				paidAt: "2026-02-06T10:00:00Z",
			});

			const query = {
				start: utc("2026-01-01T00:00:00Z"),
				end: utc("2026-03-01T00:00:00Z"),
				interval: "month",
			};

			const rawRevenue = await (await call(revenueRoute, query)).json();
			expect(rawRevenue).not.toHaveProperty("currency");
			const revenue = revenueReportResponseSchema.parse(rawRevenue);
			expect(revenue.data).toHaveLength(4);
			expect(
				revenue.data.map((row) => [row.period_start, row.currency]),
			).toEqual([
				[utc("2026-01-01T00:00:00Z"), "KES"],
				[utc("2026-01-01T00:00:00Z"), "USD"],
				[utc("2026-02-01T00:00:00Z"), "KES"],
				[utc("2026-02-01T00:00:00Z"), "USD"],
			]);
			expect(revenue.data[0]).toMatchObject({
				currency: "KES",
				payments_collected: 232_000,
				net_revenue: 200_000,
				vat_collected: 32_000,
				vat_due: 32_000,
				vat_due_cash: 32_000,
				vat_due_accrual: 0,
				invoiced: 232_000,
			});
			expect(revenue.data[1]).toMatchObject({
				currency: "USD",
				payments_collected: 4_000,
				net_revenue: 4_000,
				vat_collected: 0,
				invoiced: 4_000,
			});
			expect(revenue.data[2]).toMatchObject({
				currency: "KES",
				payments_collected: 0,
				net_revenue: 0,
				invoiced: 0,
			});
			expect(revenue.data[3]).toMatchObject({
				currency: "USD",
				payments_collected: 7_500,
				net_revenue: 7_500,
				vat_collected: 0,
				invoiced: 7_500,
			});
			const crossCurrencyJanSum = 232_000 + 4_000;
			const crossCurrencyTotalSum = 232_000 + 4_000 + 7_500;
			expect(
				revenue.data.every(
					(row) =>
						row.payments_collected !== crossCurrencyJanSum &&
						row.payments_collected !== crossCurrencyTotalSum &&
						row.invoiced !== crossCurrencyJanSum &&
						row.invoiced !== crossCurrencyTotalSum,
				),
			).toBe(true);

			const rawUsage = await (await call(usageRevenueRoute, query)).json();
			expect(rawUsage).not.toHaveProperty("currency");
			const usage = usageRevenueReportResponseSchema.parse(rawUsage);
			expect(usage.data).toEqual([
				{
					period_start: utc("2026-01-01T00:00:00Z"),
					period_end: utc("2026-02-01T00:00:00Z"),
					currency: "KES",
					meter_id: meter.id,
					meter_name: "API Calls",
					billed_units: 2,
					billed_amount: 200_000,
				},
				{
					period_start: utc("2026-01-01T00:00:00Z"),
					period_end: utc("2026-02-01T00:00:00Z"),
					currency: "USD",
					meter_id: meter.id,
					meter_name: "API Calls",
					billed_units: 4,
					billed_amount: 4_000,
				},
				{
					period_start: utc("2026-02-01T00:00:00Z"),
					period_end: utc("2026-03-01T00:00:00Z"),
					currency: "USD",
					meter_id: meter.id,
					meter_name: "API Calls",
					billed_units: 3,
					billed_amount: 7_500,
				},
			]);

			const rawBalances = await (
				await call(balancesRoute, {
					created_gte: query.start,
					created_lt: query.end,
				})
			).json();
			expect(rawBalances).not.toHaveProperty("currency");
			const balances = ledgerBalanceReportResponseSchema.parse(rawBalances);
			expect(
				balances.data.find(
					(row) =>
						row.account === "PROVIDER_CLEARING" && row.currency === "KES",
				)?.debit,
			).toBe(232_000);
			expect(
				balances.data.find(
					(row) =>
						row.account === "PROVIDER_CLEARING" && row.currency === "USD",
				)?.debit,
			).toBe(11_500);

			for (const [endpoint, routeQuery] of [
				[exportMrrRoute, query],
				[exportChurnRoute, query],
				[exportRevenueRoute, query],
				[exportUsageRevenueRoute, query],
				[
					exportLedgerRoute,
					{ created_gte: query.start, created_lt: query.end },
				],
			] as const) {
				const csv = await (await call(endpoint, routeQuery)).text();
				const header = csv.split("\r\n")[0]!.split(",");
				expect(header).toContain("currency");
				expect(csv).toContain("KES");
				expect(csv).toContain("USD");
			}
		});

		it("AC2: cancelling a KES plan and starting a USD plan records churn on KES and new MRR on USD", async () => {
			const customer = await seedCustomer();
			const kesPlan = await seedPrice(Currency.KES, 200_000);
			const usdPlan = await seedPrice(Currency.USD, 5_000);

			await subscribeAt(
				customer.id,
				kesPlan.id,
				"2026-01-05T00:00:00Z",
				"2026-02-15T00:00:00Z",
			);
			await subscribeAt(customer.id, usdPlan.id, "2026-02-15T00:00:00Z");

			const query = {
				start: utc("2026-02-01T00:00:00Z"),
				end: utc("2026-03-01T00:00:00Z"),
				interval: "month",
			};

			const rawMrr = await (await call(mrrRoute, query)).json();
			expect(rawMrr).not.toHaveProperty("currency");
			const mrr = mrrReportResponseSchema.parse(rawMrr);
			expect(mrr.data).toEqual([
				{
					period_start: utc("2026-02-01T00:00:00Z"),
					period_end: utc("2026-03-01T00:00:00Z"),
					currency: "KES",
					mrr: 0,
					arr: 0,
					starting_mrr: 200_000,
					new_mrr: 0,
					expansion_mrr: 0,
					contraction_mrr: 0,
					churned_mrr: 200_000,
					net_new_mrr: -200_000,
					active_customers: 0,
					new_customers: 0,
				},
				{
					period_start: utc("2026-02-01T00:00:00Z"),
					period_end: utc("2026-03-01T00:00:00Z"),
					currency: "USD",
					mrr: 5_000,
					arr: 60_000,
					starting_mrr: 0,
					new_mrr: 5_000,
					expansion_mrr: 0,
					contraction_mrr: 0,
					churned_mrr: 0,
					net_new_mrr: 5_000,
					active_customers: 1,
					new_customers: 1,
				},
			]);

			const rawChurn = await (await call(churnRoute, query)).json();
			expect(rawChurn).not.toHaveProperty("currency");
			const churn = churnReportResponseSchema.parse(rawChurn);
			expect(churn.data).toEqual([
				{
					period_start: utc("2026-02-01T00:00:00Z"),
					period_end: utc("2026-03-01T00:00:00Z"),
					currency: "KES",
					customers_at_start: 1,
					churned_customers: 1,
					customer_churn_rate: 1,
					starting_mrr: 200_000,
					churned_mrr: 200_000,
					contraction_mrr: 0,
					expansion_mrr: 0,
					mrr_churn_rate: 1,
					net_mrr_churn_rate: 1,
				},
				{
					period_start: utc("2026-02-01T00:00:00Z"),
					period_end: utc("2026-03-01T00:00:00Z"),
					currency: "USD",
					customers_at_start: 0,
					churned_customers: 0,
					customer_churn_rate: 0,
					starting_mrr: 0,
					churned_mrr: 0,
					contraction_mrr: 0,
					expansion_mrr: 0,
					mrr_churn_rate: 0,
					net_mrr_churn_rate: 0,
				},
			]);
		});

		it("AC4: KES 1,500 M-PESA receipt and attempt expose payment_line and timestamps, and ledger entries expose effective_at", async () => {
			const customer = await seedCustomer();
			const occurredIso = "2026-02-10T09:59:50Z";
			const paidIso = "2026-02-10T10:00:00Z";
			const { intent } = await seedAndPayInvoice({
				customerId: customer.id,
				currency: Currency.KES,
				unitAmount: 150_000,
				finalizedAt: "2026-02-10T09:55:00Z",
				paidAt: paidIso,
				occurredAt: occurredIso,
			});

			const mpesaReceipt = await kit.internalAdapter.createPaymentReceipt({
				provider: "daraja",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
				currency: Currency.KES,
				provider_transaction_id: "SGH7X2K9QZ",
				payment_reference: "INV-000042",
				amount: 150_000,
				provider_transaction_time: "20260210125950",
				occurred_at: utc(occurredIso),
				account: "174379",
				payer_phone_number: "+254712345678",
				payer_is_masked: false,
				raw: {},
				status: "SETTLED",
			});
			await kit.unguardedQuery(
				["payment_receipts"],
				"update payment_receipts set settled_at = $2 where id = $1",
				[stripPrefix(mpesaReceipt.id), new Date(paidIso)],
			);

			const receiptView = await findPaymentReceipt(
				kit.adapter,
				addPrefix("payment_receipts", mpesaReceipt.id),
				{
					networkDirectory: context.networkDirectory,
					networkMeta: (provider, network) =>
						context.paymentRegistry.networkMeta(provider, network),
				},
			);
			expect(receiptView).not.toBeNull();
			expect(receiptView?.payment_line).toEqual({
				text: "M-PESA SGH7X2K9QZ",
				explorer_url: null,
			});
			expect(receiptView?.occurred_at).toBe(utc(occurredIso));
			expect(receiptView?.recorded_at).toBe(receiptView?.created_at);
			expect(receiptView?.settled_at).toBe(utc(paidIso));

			const attempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "daraja",
				network: "mpesa",
				account: "174379",
				flow: "PUSH_PROMPT",
				status: "SUCCEEDED",
				amount: 150_000,
				currency: Currency.KES,
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 150_000n,
				raw: { provider_receipt_number: "SGH7X2K9QZ" },
			});
			const attemptView = paymentAttemptResponse(
				attempt,
				context.paymentRegistry,
			);
			expect(attemptView.payment_line).toEqual({
				text: "M-PESA SGH7X2K9QZ",
				explorer_url: null,
			});

			const entries = ledgerEntryListResponseSchema.parse(
				await (await call(ledgerEntriesRoute, { limit: 100 })).json(),
			);
			const captureLeg = entries.data.find(
				(entry) =>
					entry.source_type === "payment_intent" &&
					entry.account === "PROVIDER_CLEARING",
			);
			expect(captureLeg?.effective_at).toBe(utc(occurredIso));
			const invoiceLeg = entries.data.find(
				(entry) => entry.source_type === "invoice",
			);
			expect(invoiceLeg?.effective_at).toBe(invoiceLeg?.created_at);
		});

		it("preserves receipt references and custom networkMeta/explorer_url across creditPaymentReceipt and lifecycle events", async () => {
			const customer = await seedCustomer();
			const customRegistry = new ProviderRegistry(
				null,
				{},
				undefined,
				context.paymentRegistry.catalog,
			);
			customRegistry.register({
				id: "daraja",
				describe: () => ({
					networks: [
						{
							id: "mpesa",
							slug: "mpesa",
							name: "M-PESA Custom",
							family: "mpesa",
							methodType: "mobile_money",
							testnet: true,
							payer: { type: "phone", prefixes: ["254"] },
							accounts: ["174379"],
							acceptsUnsolicited: true,
							expectedWaitSeconds: { min: 10, max: 60 },
							explorerName: "M-PESA Explorer",
							explorerTxTemplate: "https://explorer.example.test/tx/{tx}",
							flow: "PUSH_PROMPT",
							assets: [
								{
									id: "KES",
									symbol: "KES",
									decimals: 2,
									unit: "KES",
									step: 100n,
									min: 100n,
									max: null,
								},
							],
						},
					],
					refunds: "provider",
					partialRefunds: true,
					timing: {
						checksAfterMs: [30_000],
						checkEveryMs: 60_000,
						hintChecksAfterMs: [30_000],
						unknownOutcomeFailAfterMs: 300_000,
						silentQueryAfterMs: 1_800_000,
						promptExpiresAfterMs: 300_000,
						promptWatchAfterMs: 86_400_000,
						receiptChecksAfterMs: {
							PUSH_PROMPT: [0],
							UNSOLICITED: [0],
						},
					},
				}),
				errors: {
					codes: {
						collect: new Map<string, string>(),
						refund: new Map<string, string>(),
						payout: new Map<string, string>(),
						balance: new Map<string, string>(),
					},
					fallback: "unknown_error",
				},
				check: async () => ({
					outcome: "passed",
					code: null,
					results: [],
					latestTime: null,
				}),
				collect: {
					normalizePayer: (_network, value) => value,
					prepare: () => ({
						kind: "prepared",
						amount: 150_000n,
						account: "174379",
						matchKeys: ["ref"],
						nextAction: { type: "approve_on_phone" },
					}),
					send: async () => ({ kind: "started", providerReference: "ws_1" }),
					query: async () => ({ status: "pending", raw: {} }),
					lookup: async () => ({ status: "not_found" }),
				},
				inbound: {
					routes: {},
					verify: async () => "trusted",
				},
			});

			const lifecycleEvents: EventResponse[] = [];
			const adapterWithRegistry = createInternalAdapter(kit.adapter, {
				apiVersion: "2026-11-26",
				paymentRegistry: () => customRegistry,
				paymentErrorRegistry: () => customRegistry,
				onInternalEventCreated: async (evt) => {
					lifecycleEvents.push(evt);
				},
			});

			const receipt = await adapterWithRegistry.createPaymentReceipt({
				provider: "daraja",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
				currency: Currency.KES,
				provider_transaction_id: "CRD7X2K9QZ",
				payment_reference: "ACC-101",
				amount: 150_000,
				provider_transaction_time: "20260210125950",
				occurred_at: utc("2026-02-10T09:59:50Z"),
				account: "174379",
				payer_phone_number: "+254712345678",
				normalized_payer_phone_number: "+254712345678",
				payer_is_masked: false,
				raw: {},
			});

			const credit = await creditPaymentReceipt(
				adapterWithRegistry,
				kit.adapter,
				{
					receiptId: addPrefix("payment_receipts", receipt.id),
					customerId: customer.id,
				},
				{
					apiVersion: "2026-11-26",
					requestId: "req_credit_payment_line",
					paymentRegistry: customRegistry,
				},
			);

			const expectedLine = {
				text: "M-PESA Custom CRD7X2K9QZ",
				explorer_url: "https://explorer.example.test/tx/CRD7X2K9QZ",
			};
			expect(credit.receipt.payment_line).toEqual(expectedLine);
			expect(credit.paymentIntent.latest_attempt?.payment_line).toEqual(
				expectedLine,
			);

			const fetchedReceipt = await findPaymentReceipt(
				kit.adapter,
				credit.receipt.id,
				paymentLineOptionsFor(customRegistry),
			);
			expect(fetchedReceipt?.payment_line).toEqual(expectedLine);

			const intentSucceeded = credit.events.find(
				(evt) => evt.type === "payment_intent.succeeded",
			);
			expect(intentSucceeded?.data).toMatchObject({
				payment_intent: {
					latest_attempt: {
						payment_line: expectedLine,
					},
				},
			});

			const receiptSettled = lifecycleEvents.find(
				(evt) => evt.type === "payment_receipt.settled",
			);
			expect(receiptSettled?.data).toMatchObject({
				payment_receipt: {
					payment_line: expectedLine,
				},
			});
		});
	},
);
