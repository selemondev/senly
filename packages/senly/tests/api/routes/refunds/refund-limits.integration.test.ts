import { randomUUID } from "node:crypto";

import { describe, test, expect } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { refundSendJobId } from "@/core/queue/queues/jobs";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"Refund limits with PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		type Sale = Awaited<ReturnType<typeof pay>>;
		async function history(
			{ database, intent }: Sale,
			count: number,
			amount: number,
		) {
			await database.pool.query(
				`insert into refunds (currency,id,payment_intent_id,customer_id,amount,provider,status,succeeded_at,updated_at)
       select 'KES',gen_random_uuid(),$1,$2,$3,'mobile','SUCCEEDED',now(),now() from generate_series(1,$4::int)`,
				[
					stripPrefix(intent.id),
					stripPrefix(intent.customer_id),
					amount,
					count,
				],
			);
		}
		async function finish(sale: Sale, id: string, success: boolean) {
			await sale.billing.refunds.process({ id });
			await sale.send(id);
			const answer = await sale.answer(id, success);
			expect(answer.status).toBe(success ? "SUCCEEDED" : "FAILED");
		}
		test("a confirmed failure can be retried while its amount still fits", async () => {
			const sale = await pay(1000);
			const { id } = await sale.create(600);
			await finish(sale, id, false);
			await finish(sale, id, true);
			expect(sale.calls).toMatchObject([
				{ Amount: 6, TransactionID: "ABC1234567" },
				{ Amount: 6, TransactionID: "ABC1234567" },
			]);
			expect((await sale.create()).amount).toBe(400);
		}, 60000);
		test("a replacement refund prevents retry of the original failed request", async () => {
			const sale = await pay(1000);
			const first = await sale.create(1000);
			await finish(sale, first.id, false);
			const replacement = await sale.create(1000);
			await finish(sale, replacement.id, true);
			await expect(
				sale.billing.refunds.process({ id: first.id }),
			).rejects.toMatchObject({
				errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				statusCode: 409,
			});
			expect(
				(await sale.billing.refunds.retrieve({ id: first.id })).status,
			).toBe("FAILED");
			expect(
				await sale.ctx.internalQueues!.payment.getJob(
					refundSendJobId(first.id),
				),
			).toBeUndefined();
			expect(sale.calls).toHaveLength(2);
		}, 60000);
		test("replaying a completed refund returns the original claim without sending again", async () => {
			const sale = await pay(2000);
			const key = randomUUID();
			const original = await sale.create(undefined, key);
			await finish(sale, original.id, true);
			const replay = await sale.create(undefined, key);
			expect(replay.id).toBe(original.id);
			expect(sale.calls).toHaveLength(1);
			expect(
				(
					await sale.database.pool.query(
						"select amount::int,currency from refunds",
					)
				).rows,
			).toEqual([{ amount: 2000, currency: "KES" }]);
		}, 60000);
		test("the refundable balance includes every claim past the first 100", async () => {
			const sale = await pay(10100);
			await history(sale, 101, 100);
			await expect(sale.create(100)).rejects.toMatchObject({
				errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				statusCode: 409,
			});
			expect(
				(
					await sale.database.pool.query(
						"select count(*)::int as records,sum(amount)::int as total from refunds where currency='KES'",
					)
				).rows,
			).toEqual([{ records: 101, total: 10100 }]);
			expect(sale.calls).toEqual([]);
		}, 60000);
		test("a refund that no longer fits the balance never leaves the worker", async () => {
			const sale = await pay(1000);
			const { id } = await sale.create(1000);
			await sale.billing.refunds.process({ id });
			await history(sale, 1, 1000);
			expect(await sale.send(id)).toMatchObject({ status: "failed" });
			expect(sale.calls).toHaveLength(0);
			expect(await sale.billing.refunds.retrieve({ id })).toMatchObject({
				status: "FAILED",
				last_error: { code: "refund_exceeds_refundable" },
			});
			expect(
				await sale.ctx.internalAdapter.findRefundSendState(id),
			).toMatchObject({ send_status: "not_sent", sent_at: null });
			expect(
				(
					await sale.database.pool.query(
						"select id from events where type='refund.failed' and object_id=$1",
						[stripPrefix(id)],
					)
				).rowCount,
			).toBe(1);
		}, 60000);
	},
);
