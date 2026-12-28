import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import type { Job } from "bullmq";
import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { InvoiceJobData } from "@/core/types/queues.interface";
import { integrationUnavailableReason } from "@/test-support/pg-harness";
import { redisUnavailableReason } from "@/test-support/redis-harness";

import { promptMerchant, AMOUNT } from "./attempt-dual-write/configured-stk";
describe.skipIf(
	(integrationUnavailableReason() ?? redisUnavailableReason()) !== null,
)("M-PESA paybill prompt attempts with PostgreSQL and Redis", () => {
	const merchant = promptMerchant("postgres:16", "600123");
	const seedAutoChargeInvoice = async () => {
		const { db: kit, createCustomer } = merchant();
		const customer = await createCustomer("+254708374150");
		await kit.internal.createPaymentMethod({
			customer_id: customer.id,
			payer: { type: "phone", value: "+254708374150" },
			provider: "daraja",
		});
		const product = await kit.internal.createProduct(
			productCreateRequestSchema.parse({
				name: "Pro plan",
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internal.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: AMOUNT,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		const subscription = await kit.internal.createSubscription({
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});
		const subscriptionId = stripPrefix(subscription.id);
		await kit.update(
			"subscriptions",
			{
				status: "ACTIVE",
				collection_method: "SEND_INVOICE",
				days_until_due: null,
			},
			{ id: subscriptionId },
		);
		const [invoice] = await kit.select("invoices", {
			subscription_id: subscriptionId,
		});
		const invoiceId = String(invoice!.id);
		await kit.update(
			"invoices",
			{
				status: "OPEN",
				collection_method: "SEND_INVOICE",
				due_date: null,
				subtotal: AMOUNT,
				total: AMOUNT,
				amount_due: AMOUNT,
				finalized_at: new Date(),
				updated_at: new Date(),
				number: "INV-AA-123",
			},
			{ id: invoiceId },
		);
		return invoiceId;
	};
	test("an API confirm stores the paybill on the attempt and the verified receipt", async () => {
		await merchant().settle("intent", "+254708374149", "TKPAYBIL01");
	}, 60000);
	test("a background invoice job cannot start a phone payment with the merchant paybill", async () => {
		const { context, queues, db: kit } = merchant();
		const invoiceId = await seedAutoChargeInvoice();

		await handleInvoiceAutoCharge(
			context,
			// SAFETY: the auto-charge handler reads only job.id and job.data.
			{
				id: `ac-${invoiceId}`,
				data: { type: "auto_charge", data: { invoice_id: invoiceId } },
			} as Job<InvoiceJobData>,
			kit.internal,
			queues,
			kit.adapter,
		);

		expect(await kit.internal.findPaymentIntentsByInvoice(invoiceId)).toEqual(
			[],
		);
	});
});
