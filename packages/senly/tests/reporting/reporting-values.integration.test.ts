import { ApiError } from "@senly/errors";
import { Currency } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	type DocumentContext,
	renderDocumentFor,
} from "@/core/api/routes/invoices/documents";
import { enqueueInvoiceFinalizedEmail } from "@/core/invoices/finalized-email";
import { enqueueInvoicePaidEmail } from "@/core/invoices/paid-email";
import { collectPluginGraph } from "@/core/plugins/collect";
import { linkPlugins } from "@/core/plugins/link";
import { defineSenlyPlugin } from "@/core/plugins/types";
import { buildEmailContent } from "@/core/queue/workers/worker.config";
import {
	deleteReportingValue,
	findReportingValue,
	findReportingValues,
	type ReportingResource,
	type ReportingValueInput,
} from "@/core/reporting/reporting-values";
import type { PaymentContext } from "@/core/types/context";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const NEW_TABLES = ["reporting_values"];

const sampleValue = (
	overrides: Partial<ReportingValueInput> = {},
): ReportingValueInput => ({
	currency: "KES",
	amount: 100_363,
	rate: "129.50",
	source: "cbk",
	date: "2026-11-25",
	...overrides,
});

const createPluginContext = (db: MigratedDatabase) => {
	const plugin = defineSenlyPlugin({ id: "kra-reporting" });
	const graph = collectPluginGraph([plugin]);
	// SAFETY: only the fields accessed by linkPlugins, document rendering, and invoice email enqueueing are populated.
	const ctx: PaymentContext = {
		appName: "Acme",
		baseURL: "https://pay.acme.test",
		version: "2026-11-26",
		options: {
			version: "2026-11-26",
			billingTimeZone: "Africa/Nairobi",
			invoices: { seller: { name: "Acme Ltd" } },
		},
		adapter: db.adapter,
		internalAdapter: db.internal,
		runtimeEvents: {},
		plugins: [],
		logger: {
			info() {},
			warn() {},
			error() {},
			debug() {},
		},
	} as never;

	const [resolved] = linkPlugins(ctx, graph, new Map());
	return { pluginContext: resolved!.pluginContext, paymentContext: ctx };
};

const encodeUtf8 = (value: string): Uint8Array =>
	new TextEncoder().encode(value);

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"reporting_values on %s",
	(engine) => {
		let db: MigratedDatabase;
		let phoneSequence = 10_000_000;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout(NEW_TABLES));
			await db.apply(await db.plan());
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const seedFixtures = async () => {
			const seq = ++phoneSequence;
			const customerId = uuidv7();
			const invoiceId = uuidv7();
			const creditNoteId = uuidv7();
			const paymentIntentId = uuidv7();
			const refundId = uuidv7();
			const payoutId = uuidv7();
			const phone = `+2547${String(seq)}`;
			const nowDate = new Date("2026-11-25T10:00:00.000Z");

			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				last_name: "Wanjiru",
				email: `amina-${customerId}@example.test`,
				phone_number: phone,
				created_at: nowDate,
				updated_at: nowDate,
			});

			await db.insert("invoices", {
				id: invoiceId,
				number: `INV-${seq}`,
				customer_id: customerId,
				status: "OPEN",
				currency: Currency.USD,
				subtotal: 775,
				tax: 0,
				discount: 0,
				total: 775,
				amount_paid: 0,
				amount_due: 775,
				balance_applied: 0,
				amount_credited: 0,
				tax_credited: 0,
				collection_method: "SEND_INVOICE",
				customer_name: "Amina Wanjiru",
				customer_email: `amina-${customerId}@example.test`,
				customer_phone: phone,
				payment_token: `tok-${invoiceId}`,
				finalized_at: nowDate,
				due_date: new Date("2026-12-09T10:00:00.000Z"),
				created_at: nowDate,
				updated_at: nowDate,
			});

			await db.insert("invoice_line_items", {
				invoice_id: invoiceId,
				description: "Pro plan",
				quantity: 1,
				unit_amount: 775,
				amount: 775,
				currency: Currency.USD,
				discount_amount: 0,
				tax_amount: 0,
				created_at: nowDate,
			});

			await db.insert("credit_notes", {
				id: creditNoteId,
				number: `CN-${seq}`,
				invoice_id: invoiceId,
				customer_id: customerId,
				status: "ISSUED",
				outcome: "REDUCE_AMOUNT_DUE",
				reason: "OTHER",
				amount: 100,
				tax: 0,
				currency: Currency.USD,
				created_at: nowDate,
				updated_at: nowDate,
			});

			await db.insert("payment_intents", {
				id: paymentIntentId,
				customer_id: customerId,
				invoice_id: invoiceId,
				amount: 775,
				currency: Currency.USD,
				status: "SUCCEEDED",
				completed_at: nowDate,
				created_at: nowDate,
				updated_at: nowDate,
			});

			await db.insert("refunds", {
				id: refundId,
				payment_intent_id: paymentIntentId,
				customer_id: customerId,
				amount: 100,
				from_balance: false,
				currency: Currency.USD,
				reason: "REQUESTED_BY_CUSTOMER",
				status: "SUCCEEDED",
				provider: "DARAJA",
				succeeded_at: nowDate,
				created_at: nowDate,
				updated_at: nowDate,
			});

			await db.insert("payouts", {
				id: payoutId,
				customer_id: customerId,
				amount: 500,
				currency: Currency.USD,
				recipient_identifier: "254712345678",
				originator_conversation_id: `orig-${payoutId}`,
				from_balance: false,
				status: "SUCCEEDED",
				provider: "DARAJA",
				succeeded_at: nowDate,
				created_at: nowDate,
				updated_at: nowDate,
			});

			return {
				customerId,
				invoiceId,
				creditNoteId,
				paymentIntentId,
				refundId,
				payoutId,
			};
		};

		it("migrates cleanly and leaves a second plan up to date", async () => {
			const second = await db.plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
			expect(second.upToDate).toBe(true);
		});

		it("stores one reporting value per object via ctx.reporting.set and replaces it on a second call without touching the target row", async () => {
			const { pluginContext } = createPluginContext(db);
			const fixtures = await seedFixtures();

			const [invoiceBefore] = await db.select("invoices", {
				id: fixtures.invoiceId,
			});
			const first = sampleValue({
				currency: "KES",
				amount: 100_363,
				rate: "129.50",
				source: "cbk",
				date: "2026-11-25",
			});
			const stored = await pluginContext.reporting.set(
				"invoice",
				`in_${fixtures.invoiceId}`,
				first,
			);
			expect(stored).toEqual(first);

			const rowsAfterFirst = await db.select("reporting_values", {
				object_type: "invoice",
				object_id: fixtures.invoiceId,
			});
			expect(rowsAfterFirst).toHaveLength(1);

			const second = sampleValue({
				currency: "EUR",
				amount: 715,
				rate: "0.9225",
				source: "ecb",
				date: "2026-11-26",
			});
			const replaced = await pluginContext.reporting.set(
				"invoice",
				`in_${fixtures.invoiceId}`,
				second,
			);
			expect(replaced).toEqual(second);

			const rowsAfterSecond = await db.select("reporting_values", {
				object_type: "invoice",
				object_id: fixtures.invoiceId,
			});
			expect(rowsAfterSecond).toHaveLength(1);
			expect(
				await findReportingValue(
					db.adapter,
					"invoice",
					`in_${fixtures.invoiceId}`,
				),
			).toEqual(second);

			const [invoiceAfter] = await db.select("invoices", {
				id: fixtures.invoiceId,
			});
			expect(invoiceAfter).toEqual(invoiceBefore);
		});

		it("stores reporting values for all five supported resources and handles concurrent writes and deletes", async () => {
			const { pluginContext } = createPluginContext(db);
			const fixtures = await seedFixtures();

			const pairs: readonly [ReportingResource, string, string][] = [
				["invoice", `in_${fixtures.invoiceId}`, fixtures.invoiceId],
				["credit_note", `cn_${fixtures.creditNoteId}`, fixtures.creditNoteId],
				[
					"payment_intent",
					`pi_${fixtures.paymentIntentId}`,
					fixtures.paymentIntentId,
				],
				["refund", `ref_${fixtures.refundId}`, fixtures.refundId],
				["payout", `po_${fixtures.payoutId}`, fixtures.payoutId],
			];

			for (const [resource, prefixedId, rawId] of pairs) {
				const value = sampleValue({ source: `source-${resource}` });
				expect(
					await pluginContext.reporting.set(resource, prefixedId, value),
				).toEqual(value);
				expect(await findReportingValue(db.adapter, resource, rawId)).toEqual(
					value,
				);
			}

			const batch = await findReportingValues(db.adapter, "invoice", [
				`in_${fixtures.invoiceId}`,
			]);
			expect(batch.get(fixtures.invoiceId)).toEqual(
				sampleValue({ source: "source-invoice" }),
			);

			await Promise.all(
				["129.10", "129.20", "129.30", "129.40"].map((rate, index) =>
					pluginContext.reporting.set(
						"payout",
						`po_${fixtures.payoutId}`,
						sampleValue({ rate, amount: 50_000 + index }),
					),
				),
			);
			const payoutRows = await db.select("reporting_values", {
				object_type: "payout",
				object_id: fixtures.payoutId,
			});
			expect(payoutRows).toHaveLength(1);

			expect(
				await deleteReportingValue(
					db.adapter,
					"payout",
					`po_${fixtures.payoutId}`,
				),
			).toBe(true);
			expect(
				await deleteReportingValue(
					db.adapter,
					"payout",
					`po_${fixtures.payoutId}`,
				),
			).toBe(false);
			expect(
				await findReportingValue(
					db.adapter,
					"payout",
					`po_${fixtures.payoutId}`,
				),
			).toBeNull();

			await Promise.all(
				["130.10", "130.20", "130.30", "130.40"].map((rate, index) =>
					pluginContext.reporting.set(
						"payout",
						`po_${fixtures.payoutId.toUpperCase()}`,
						sampleValue({ rate, amount: 60_000 + index }),
					),
				),
			);
			const freshPayoutRows = await db.select("reporting_values", {
				object_type: "payout",
				object_id: fixtures.payoutId,
			});
			expect(freshPayoutRows).toHaveLength(1);
			expect(
				await findReportingValue(
					db.adapter,
					"payout",
					fixtures.payoutId.toUpperCase(),
				),
			).not.toBeNull();
		});

		it("refuses invalid shapes with VALIDATION_ERROR and missing targets with NOT_FOUND", async () => {
			const { pluginContext } = createPluginContext(db);
			const fixtures = await seedFixtures();

			await expect(
				pluginContext.reporting.set(
					"invoice",
					`in_${fixtures.invoiceId}`,
					sampleValue({ currency: "ZZZ" }),
				),
			).rejects.toMatchObject({
				errorCode: "VALIDATION_ERROR",
				statusCode: 400,
			});

			await expect(
				pluginContext.reporting.set(
					"invoice",
					`in_${fixtures.invoiceId}`,
					// SAFETY: test intentionally passes a numeric rate to assert runtime refusal.
					{ ...sampleValue(), rate: 129.5 } as never,
				),
			).rejects.toMatchObject({
				errorCode: "VALIDATION_ERROR",
				statusCode: 400,
			});

			const missingCases: readonly [ReportingResource, string, string][] = [
				["invoice", `in_${uuidv7()}`, "INVOICE_NOT_FOUND"],
				["credit_note", `cn_${uuidv7()}`, "CREDIT_NOTE_NOT_FOUND"],
				["payment_intent", `pi_${uuidv7()}`, "PAYMENT_INTENT_NOT_FOUND"],
				["refund", `ref_${uuidv7()}`, "REFUND_NOT_FOUND"],
				["payout", `po_${uuidv7()}`, "PAYOUT_NOT_FOUND"],
			];

			for (const [resource, missingId, expectedCode] of missingCases) {
				let caught: ApiError | null = null;
				try {
					await pluginContext.reporting.set(resource, missingId, sampleValue());
				} catch (error) {
					if (!(error instanceof ApiError)) throw error;
					caught = error;
				}
				expect(caught).toBeInstanceOf(ApiError);
				expect(caught?.errorCode).toBe(expectedCode);
				expect(caught?.statusCode).toBe(404);
			}
		});

		it("produces byte-identical invoice documents and emails with and without a reporting value", async () => {
			const { pluginContext, paymentContext } = createPluginContext(db);
			const fixtures = await seedFixtures();
			const paidInvoiceId = uuidv7();
			const nowDate = new Date("2026-11-25T10:00:00.000Z");

			await db.insert("invoices", {
				id: paidInvoiceId,
				number: `INV-PAID-${++phoneSequence}`,
				customer_id: fixtures.customerId,
				status: "PAID",
				currency: Currency.USD,
				subtotal: 775,
				tax: 0,
				discount: 0,
				total: 775,
				amount_paid: 775,
				amount_due: 0,
				balance_applied: 0,
				amount_credited: 0,
				tax_credited: 0,
				collection_method: "SEND_INVOICE",
				customer_name: "Amina Wanjiru",
				customer_email: `amina-${fixtures.customerId}@example.test`,
				customer_phone: "+254712345678",
				payment_token: `tok-${paidInvoiceId}`,
				finalized_at: nowDate,
				paid_at: nowDate,
				created_at: nowDate,
				updated_at: nowDate,
			});

			const docCtx: DocumentContext = {
				appName: paymentContext.appName,
				networkDirectory: [],
				options: paymentContext.options,
				internalAdapter: db.internal,
			};

			const captureEmail = async (
				run: (queues: InternalQueues) => Promise<void>,
			) => {
				const jobs: EmailJobData[] = [];
				// SAFETY: enqueueEmail only invokes queues.email.add.
				const queues: InternalQueues = {
					email: {
						add: async (_name: string, data: EmailJobData) => {
							jobs.push(data);
							return { id: "job_1" };
						},
					},
				} as never;
				await run(queues);
				expect(jobs).toHaveLength(1);
				const job = jobs[0]!;
				const rendered = buildEmailContent(
					job.type,
					job.data,
					"Africa/Nairobi",
				);
				return {
					job,
					subjectBytes: encodeUtf8(rendered.subject),
					htmlBytes: encodeUtf8(rendered.html),
					textBytes: encodeUtf8(rendered.text),
				};
			};

			const openBefore = await db.internal.findInvoiceById(
				`in_${fixtures.invoiceId}`,
			);
			const paidBefore = await db.internal.findInvoiceById(
				`in_${paidInvoiceId}`,
			);
			expect(openBefore).not.toBeNull();
			expect(paidBefore).not.toBeNull();

			const invoicePdfBefore = await renderDocumentFor(
				docCtx,
				openBefore!,
				"invoice",
			);
			const receiptPdfBefore = await renderDocumentFor(
				docCtx,
				paidBefore!,
				"receipt",
			);
			const finalizedEmailBefore = await captureEmail((queues) =>
				enqueueInvoiceFinalizedEmail(
					paymentContext,
					db.internal,
					queues,
					openBefore!,
				),
			);
			const paidEmailBefore = await captureEmail((queues) =>
				enqueueInvoicePaidEmail(
					{ ...paymentContext, internalQueues: queues },
					`in_${paidInvoiceId}`,
				),
			);

			await pluginContext.reporting.set(
				"invoice",
				`in_${fixtures.invoiceId}`,
				sampleValue(),
			);
			await pluginContext.reporting.set(
				"invoice",
				`in_${paidInvoiceId}`,
				sampleValue(),
			);

			const openAfter = await db.internal.findInvoiceById(
				`in_${fixtures.invoiceId}`,
			);
			const paidAfter = await db.internal.findInvoiceById(
				`in_${paidInvoiceId}`,
			);
			expect(openAfter?.reporting).not.toBeNull();
			expect(paidAfter?.reporting).not.toBeNull();
			expect({ ...openAfter, reporting: null }).toEqual(openBefore);
			expect({ ...paidAfter, reporting: null }).toEqual(paidBefore);

			const invoicePdfAfter = await renderDocumentFor(
				docCtx,
				openAfter!,
				"invoice",
			);
			const receiptPdfAfter = await renderDocumentFor(
				docCtx,
				paidAfter!,
				"receipt",
			);
			const finalizedEmailAfter = await captureEmail((queues) =>
				enqueueInvoiceFinalizedEmail(
					paymentContext,
					db.internal,
					queues,
					openAfter!,
				),
			);
			const paidEmailAfter = await captureEmail((queues) =>
				enqueueInvoicePaidEmail(
					{ ...paymentContext, internalQueues: queues },
					`in_${paidInvoiceId}`,
				),
			);

			expect(Buffer.compare(invoicePdfAfter, invoicePdfBefore)).toBe(0);
			expect(Buffer.compare(receiptPdfAfter, receiptPdfBefore)).toBe(0);
			expect(finalizedEmailAfter.job).toEqual(finalizedEmailBefore.job);
			expect(
				Buffer.compare(
					finalizedEmailAfter.subjectBytes,
					finalizedEmailBefore.subjectBytes,
				),
			).toBe(0);
			expect(
				Buffer.compare(
					finalizedEmailAfter.htmlBytes,
					finalizedEmailBefore.htmlBytes,
				),
			).toBe(0);
			expect(
				Buffer.compare(
					finalizedEmailAfter.textBytes,
					finalizedEmailBefore.textBytes,
				),
			).toBe(0);
			expect(paidEmailAfter.job).toEqual(paidEmailBefore.job);
			expect(
				Buffer.compare(
					paidEmailAfter.subjectBytes,
					paidEmailBefore.subjectBytes,
				),
			).toBe(0);
			expect(
				Buffer.compare(paidEmailAfter.htmlBytes, paidEmailBefore.htmlBytes),
			).toBe(0);
			expect(
				Buffer.compare(paidEmailAfter.textBytes, paidEmailBefore.textBytes),
			).toBe(0);
		});
	},
);
