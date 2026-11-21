import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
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
	setDefaultTimeout,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	handleInvoiceAutoCharge,
	handleSubscriptionDunning,
} from "@/core/queue/workers/worker";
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

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"dunning retries on Daraja write one payment attempt per new intent on %s",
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
			await h.db.internal.createPaymentMethod({
				customer_id: customer.id,
				phone_number: PHONE,
				provider: PaymentProviders.DARAJA,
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
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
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
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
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
			return { subscriptionId, invoiceId };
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

		test("each dunning retry creates a new intent with its own failed attempt", async () => {
			const { subscriptionId, invoiceId } = await seedPastDueInvoice();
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
			await declinePrompt("ws_CO_DUN_2");

			const intents = (
				await h.db.internal.findPaymentIntentsByInvoice(invoiceId)
			).toSorted((a, b) => stripPrefix(a.id).localeCompare(stripPrefix(b.id)));
			const perIntent = await Promise.all(
				intents.map(async (intent) => ({
					status: intent.status,
					dunning_attempt: Number(
						(await h.intentRow(intent.id)).dunning_attempt,
					),
					transaction: intent.provider_transaction_id,
					attempts: (await h.attemptsOf(intent.id)).map((row) => ({
						status: row.status,
						provider_reference: row.provider_reference,
						dunning_attempt: row.dunning_attempt,
						payer_identifier: row.payer_identifier,
						last_error: row.last_error,
					})),
					last_error: intent.last_error,
				})),
			);

			expect(perIntent).toEqual([
				{
					status: PaymentIntentStatus.FAILED,
					dunning_attempt: 1,
					transaction: "ws_CO_DUN_1",
					attempts: [
						{
							status: "FAILED",
							provider_reference: "ws_CO_DUN_1",
							dunning_attempt: 1,
							payer_identifier: PHONE,
							last_error: perIntent[0]?.last_error,
						},
					],
					last_error: expect.objectContaining({ provider_code: "1032" }),
				},
				{
					status: PaymentIntentStatus.FAILED,
					dunning_attempt: 2,
					transaction: "ws_CO_DUN_2",
					attempts: [
						{
							status: "FAILED",
							provider_reference: "ws_CO_DUN_2",
							dunning_attempt: 2,
							payer_identifier: PHONE,
							last_error: perIntent[1]?.last_error,
						},
					],
					last_error: expect.objectContaining({ provider_code: "1032" }),
				},
			]);
		});
	},
);
