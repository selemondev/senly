import { describe, expect, test } from "vitest";

import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
describe.skipIf(refundUnavailable !== null)(
	"signed Daraja reversal result correlation",
	() => {
		const pay = darajaRefundFixture();
		test.each([
			{ ConversationID: "wrong" },
			{ OriginatorConversationID: "wrong" },
			{ ResultType: 1 },
		])("a callback with %j cannot settle the refund", async (overrides) => {
			const sale = await pay(1000);
			const id = await sale.start();
			await sale.send(id);
			await sale.deliver(true, 1, overrides);
			await sale.check(id);
			expect((await sale.billing.refunds.retrieve({ id })).status).toBe(
				"PROCESSING",
			);
			expect(
				await sumRefundAmountHeld(sale.ctx.internalAdapter, sale.intent.id),
			).toBe(1000);
		});
		test("both identifiers and the signed reference settle only the matching refund", async () => {
			const sale = await pay(1000);
			const first = await sale.start(400);
			const other = await sale.purchase(600);
			const { id: second } = await sale.billing.refunds.create(
				{ payment_intent_id: other.intent.id },
				{ idempotencyKey: crypto.randomUUID() },
			);
			await sale.billing.refunds.process({ id: second });
			await sale.send(first);
			await sale.send(second);
			await sale.deliver(true, 2);
			await sale.check(first);
			expect((await sale.billing.refunds.retrieve({ id: first })).status).toBe(
				"PROCESSING",
			);
			await sale.check(second);
			expect((await sale.billing.refunds.retrieve({ id: second })).status).toBe(
				"SUCCEEDED",
			);
		});
	},
);
