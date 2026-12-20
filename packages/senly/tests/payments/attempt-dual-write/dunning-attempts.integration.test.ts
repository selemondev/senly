import { setDefaultTimeout } from "bun:test";

import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { handleSubscriptionDunning } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type {
	InvoiceJobData,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import type { StkHarness } from "./stk-harness";
import { AMOUNT, startStkHarness, stkCallbackBody } from "./stk-harness";

const PHONE = "+254722333444";
const PAYER_IDENTIFIER = "254722333444";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"customer retries on Daraja write one payment attempt per confirmation on %s",
	(engine) => {
		setDefaultTimeout(60_000);
		let h: StkHarness;

		beforeAll(async () => {
			h = await startStkHarness(engine, "attempt-dunning");
		}, 300_000);

		afterAll(async () => {
			await h?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await h.reset();
		});

		const seedPastDueInvoice = async () => {
			const customer = await h.createCustomer(PHONE);
			const method = await h.db.internal.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: PHONE },
				provider: "DARAJA",
			});
			const product = await h.db.internal.createProduct(
				productCreateRequestSchema.parse({
					name: `Pro plan ${Date.now()}`,
					type: Product.SERVICE,
				}),
			);
			const price = await h.db.internal.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await h.db.internal.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			await h.db.update(
				"subscriptions",
				{
					status: SubscriptionStatus.ACTIVE,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: null,
				},
				{ id: subscriptionId },
			);
			const [invoice] = await h.db.select("invoices", {
				subscription_id: subscriptionId,
			});
			const invoiceId = String(invoice!.id);
			await h.db.update(
				"invoices",
				{
					status: "OPEN",
					collection_method: CollectionMethod.SEND_INVOICE,
					subtotal: AMOUNT,
					total: AMOUNT,
					amount_due: AMOUNT,
					auto_advance: true,
					finalized_at: new Date(),
					updated_at: new Date(),
					number: `INV-DW-${engine.replace(/\W/g, "")}`,
				},
				{ id: invoiceId },
			);
			return { subscriptionId, invoiceId, methodId: method.id };
		};

		const runAutoCharges = async (invoiceId: string) => {
			for (const job of await h.queues.invoice.getJobs([
				"waiting",
				"delayed",
			])) {
				if (
					job.data.type !== "auto_charge" ||
					stripPrefix(job.data.data.invoice_id) !== invoiceId
				) {
					continue;
				}
				await job.remove();
				await handleInvoiceAutoCharge(
					h.context,
					job,
					h.db.internal,
					h.queues,
					h.db.adapter,
				);
			}
		};

		const declinePrompt = async (checkoutRequestId: string) => {
			h.pushPlans.push({ kind: "accept", checkoutRequestId });
			await h.runInitiations();
			h.queryResults.set(checkoutRequestId, "1032");
			await h.deliverStkCallback(
				stkCallbackBody(checkoutRequestId, 1032, PHONE),
			);
		};

		test("only customer confirmations open attempts on the invoice intent", async () => {
			const { subscriptionId, invoiceId, methodId } =
				await seedPastDueInvoice();
			await handleInvoiceAutoCharge(
				h.context,
				// SAFETY: the auto-charge handler reads only the job id and data.
				{
					id: `auto-charge-${invoiceId}`,
					data: { type: "auto_charge", data: { invoice_id: invoiceId } },
				} as Job<InvoiceJobData>,
				h.db.internal,
				h.queues,
				h.db.adapter,
			);
			expect(
				await h.db.internal.findPaymentIntentsByInvoice(invoiceId),
			).toEqual([]);
			await h.payOpenInvoice(addPrefix("invoices", invoiceId), methodId);
			await declinePrompt("ws_CO_DUN_1");

			await handleSubscriptionDunning(
				h.context,
				// SAFETY: the dunning handler reads only the job id and data.
				{
					id: `dunning-${invoiceId}-2`,
					data: {
						type: "dunning",
						data: {
							subscription_id: subscriptionId,
							invoice_id: invoiceId,
							attempt: 2,
							max_attempts: 4,
						},
					},
				} as Job<SubscriptionJobData>,
				h.db.internal,
				h.queues,
				h.db.adapter,
				DEFAULT_VERSION,
			);
			await runAutoCharges(invoiceId);
			const [pending] =
				await h.db.internal.findPaymentIntentsByInvoice(invoiceId);
			expect(await h.attemptsOf(pending!.id)).toHaveLength(1);
			await h.payOpenInvoice(addPrefix("invoices", invoiceId), methodId);
			await declinePrompt("ws_CO_DUN_2");

			const intents = (
				await h.db.internal.findPaymentIntentsByInvoice(invoiceId)
			).toSorted((a, b) => stripPrefix(a.id).localeCompare(stripPrefix(b.id)));
			const perIntent = await Promise.all(
				intents.map(async (intent) => {
					const attempts = await h.attemptsOf(intent.id);
					return {
						status: intent.status,
						transaction: attempts.at(-1)?.provider_reference ?? null,
						attempts: attempts.map((row) => ({
							status: row.status,
							provider_reference: row.provider_reference,
							dunning_attempt: row.dunning_attempt,
							payer_identifier: row.payer_identifier,
							last_error: row.last_error,
						})),
						last_error: intent.latest_attempt?.last_error ?? null,
					};
				}),
			);

			expect(perIntent).toEqual([
				{
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					transaction: "ws_CO_DUN_2",
					attempts: [
						{
							status: "FAILED",
							provider_reference: "ws_CO_DUN_1",
							dunning_attempt: null,
							payer_identifier: PAYER_IDENTIFIER,
							last_error: expect.objectContaining({ provider_code: "1032" }),
						},
						{
							status: "FAILED",
							provider_reference: "ws_CO_DUN_2",
							dunning_attempt: null,
							payer_identifier: PAYER_IDENTIFIER,
							last_error: expect.objectContaining({ provider_code: "1032" }),
						},
					],
					last_error: expect.objectContaining({ provider_code: "1032" }),
				},
			]);
		});
	},
);
