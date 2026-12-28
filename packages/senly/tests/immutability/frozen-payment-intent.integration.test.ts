import { setDefaultTimeout } from "bun:test";

import {
	BenefitGrantStatus,
	BenefitType,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import { describe, expect, test } from "vitest";

import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { refundSendJobId } from "@/core/queue/queues/jobs";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"a succeeded payment intent under the freeze trigger (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		const pay = darajaRefundFixture();
		type Sale = Awaited<ReturnType<typeof pay>>;

		const grantLicense = async ({ ctx, intent }: Sale) => {
			const benefit = await ctx.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: "License",
				slug: "purchase-license",
				properties: {},
			});
			await grantBenefitsForPurchase(ctx, {
				customerId: intent.customer_id,
				benefitIds: [benefit.id],
				paymentIntentId: intent.id,
			});
		};
		const grantStatuses = async ({ ctx, intent }: Sale) =>
			(
				await ctx.internalAdapter.findBenefitGrantsByPaymentIntent(intent.id)
			).map((grant) => grant.status);

		test("processing a refund queues its reversal", async () => {
			const sale = await pay(10_000);
			const pending = await sale.create();
			const processed = await sale.billing.refunds.process({ id: pending.id });
			expect(processed.status).toBe(RefundStatus.PROCESSING);
			expect(
				await sale.ctx.internalQueues!.payment.getJob(
					refundSendJobId(pending.id),
				),
			).toMatchObject({
				name: "payment:refund_send",
				data: { type: "refund_send", data: { refund_id: pending.id } },
			});
			const stored = await sale.ctx.internalAdapter.findPaymentIntentById(
				sale.intent.id,
			);
			expect(stored?.status).toBe(PaymentIntentStatus.SUCCEEDED);
		});
		test("a purchase grants its benefits", async () => {
			const sale = await pay(10_000);
			await grantLicense(sale);
			expect(await grantStatuses(sale)).toEqual([BenefitGrantStatus.GRANTED]);
		});
		test("a full refund revokes the benefits of the purchase", async () => {
			const sale = await pay(10_000);
			await grantLicense(sale);
			const refund = await sale.create();
			await sale.billing.refunds.process({ id: refund.id });
			await sale.send(refund.id);
			expect((await sale.answer(refund.id, true)).status).toBe(
				RefundStatus.SUCCEEDED,
			);
			expect(await grantStatuses(sale)).toEqual([BenefitGrantStatus.REVOKED]);
			expect(
				(await sale.ctx.internalAdapter.findPaymentIntentById(sale.intent.id))
					?.status,
			).toBe(PaymentIntentStatus.SUCCEEDED);
		});
	},
);
