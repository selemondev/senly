import { describe, expect, test } from "vitest";

import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
describe.skipIf(refundUnavailable !== null)(
	"replacement of a configured refund",
	() => {
		const pay = darajaRefundFixture();
		test.each(["R000001", "unrecognized"])(
			"an inconclusive result %s holds its amount through retries",
			async (ResultCode) => {
				const sale = await pay(1000);
				const id = await sale.start(600);
				await sale.send(id);
				await sale.deliver(false, 1, { ResultCode });
				await sale.check(id);
				await sale.check(id, 1);
				expect(await sale.billing.refunds.retrieve({ id })).toMatchObject({
					status: "PROCESSING",
				});
				expect(
					await sumRefundAmountHeld(sale.ctx.internalAdapter, sale.intent.id),
				).toBe(600);
				await expect(sale.create(500)).rejects.toMatchObject({
					errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				});
				await expect(sale.create(400)).rejects.toMatchObject({
					errorCode: "REFUND_ALREADY_IN_FLIGHT",
				});
				expect(sale.calls).toHaveLength(1);
			},
		);
		test("a verified rejection frees the amount once", async () => {
			const sale = await pay(1000);
			const id = await sale.start();
			await sale.send(id);
			expect((await sale.answer(id, false)).status).toBe("FAILED");
			expect(
				await sumRefundAmountHeld(sale.ctx.internalAdapter, sale.intent.id),
			).toBe(0);
			expect((await sale.create()).amount).toBe(1000);
			await expect(sale.create(100)).rejects.toMatchObject({
				errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
			});
		});
	},
);
