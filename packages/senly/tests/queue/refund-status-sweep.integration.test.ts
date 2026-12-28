import { randomUUID } from "node:crypto";

import { ProviderRequestStatus } from "@senly/machines";
import { Worker } from "bullmq";
import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import { refundCheckJobId, refundSendJobId } from "@/core/queue/queues/jobs";
import { MAX_CHECK_STEPS } from "@/core/queue/workers/neutral-payment-jobs";
import { sweepStaleRefunds } from "@/core/queue/workers/worker.config";
import { createDarajaRegistry } from "@/test-support/daraja";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"refund status sweep on PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		async function processing() {
			const sale = await pay(1000);
			const { billing, ctx, database } = sale;
			const { id } = await sale.create();
			await billing.refunds.process({ id });
			const queues = ctx.internalQueues!;
			const deps = {
				context: ctx,
				internalAdapter: ctx.internalAdapter,
				queues,
			};
			const stale = async () => {
				await database.pool.query(
					"update refunds set updated_at=now()-interval '49 hours' where id=$1",
					[stripPrefix(id)],
				);
			};
			const sendId = refundSendJobId(id);
			const checkId = refundCheckJobId(id);
			const held = () =>
				sumRefundAmountHeld(ctx.internalAdapter, sale.intent.id);
			return {
				...sale,
				id,
				deps,
				stale,
				sendId,
				checkId,
				held,
				queue: queues.payment,
				sweep: () => sweepStaleRefunds(deps),
			};
		}

		test.each(["send", "check"] as const)(
			"keeps a lost %s recoverable until its original registration returns",
			async (action) => {
				const sale = await processing();
				const { id, deps, queue, sendId, checkId } = sale;
				if (action === "check") await sale.send(id);
				const jobId = action === "send" ? sendId : checkId;
				await (await queue.getJob(jobId))!.remove();
				await sale.stale();
				const before = await sale.ctx.internalAdapter.findRefundSendState(id);
				const paymentRegistry = await createDarajaRegistry();
				try {
					const result = await sweepStaleRefunds({
						...deps,
						context: { ...sale.ctx, paymentRegistry },
					});
					expect(result).toMatchObject({ reenqueued: 0, rechecked: 0 });
					expect(await queue.getJob(jobId)).toBeFalsy();
					expect(
						await sale.ctx.internalAdapter.findRefundSendState(id),
					).toEqual(before);
					expect(await sale.held()).toBe(1000);
				} finally {
					paymentRegistry.shutdown();
					await paymentRegistry.configured?.shutdown();
				}
				await sale.sweep();
				expect((await queue.getJob(jobId))?.data).toMatchObject({
					type: action === "send" ? "refund_send" : "refund_check",
					data: { refund_id: id },
				});
				if (action === "send") await sale.send(id);
				expect(await sale.answer(id, true)).toMatchObject({
					status: "SUCCEEDED",
				});
				expect(sale.calls).toHaveLength(1);
			},
			60000,
		);

		test("a missing payment receipt prevents a refund claim and leaves no work to resend", async () => {
			const sale = await pay(1000);
			await sale.database.pool.query(
				"update payment_attempts set receipt_id=null where id=$1",
				[stripPrefix(sale.intent.latest_attempt!.id)],
			);
			await expect(sale.create()).rejects.toMatchObject({
				errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
			});
			expect(
				await sale.ctx.internalAdapter.findRefundsByPaymentIntent(
					sale.intent.id,
				),
			).toHaveLength(0);
			expect(sale.calls).toHaveLength(0);
		}, 60000);

		test("two sweeps leave a delayed send in place and the queued refund settles once", async () => {
			const sale = await processing();
			const { queue, sendId, id } = sale;
			const job = await queue.getJob(sendId);
			await job!.remove();
			await queue.add("payment:refund_send", job!.data, {
				jobId: sendId,
				delay: 60000,
			});
			await sale.stale();
			await Promise.all([sale.sweep(), sale.sweep()]);
			expect(await queue.getJobState(sendId)).toBe("delayed");
			expect(
				(await queue.getJobs(["waiting", "delayed"])).filter(
					(job) => job.id === sendId,
				),
			).toHaveLength(1);
			await sale.send(id);
			expect(await sale.answer(id, true)).toMatchObject({
				status: "SUCCEEDED",
			});
			expect(sale.calls).toHaveLength(1);
		}, 60000);

		test("a failed send job can be recovered after a queue outage", async () => {
			const sale = await processing();
			const { queue, sendId, id } = sale;
			const job = await queue.getJob(sendId);
			await queue.drain(true);
			await queue.add("payment:refund_send", job!.data, {
				jobId: sendId,
				attempts: 1,
			});
			const outage = new Worker(queue.name, undefined, {
				connection: queue.opts.connection,
				prefix: queue.opts.prefix,
			});
			try {
				const token = randomUUID();
				const claimed = await outage.getNextJob(token);
				expect(claimed?.id).toBe(sendId);
				await claimed!.moveToFailed(new Error("database down"), token, false);
			} finally {
				await outage.close();
			}
			expect(await queue.getJobState(sendId)).toBe("failed");
			await sale.stale();
			expect(await sale.sweep()).toMatchObject({ reenqueued: 1, rechecked: 0 });
			expect(await queue.getJobState(sendId)).toBe("waiting");
			await sale.send(id);
			expect(await sale.answer(id, true)).toMatchObject({
				status: "SUCCEEDED",
			});
			expect(sale.calls).toHaveLength(1);
		}, 60000);

		test.each(["sent", "outcome_unknown", "answered"] as const)(
			"refund state %s recovers its check and keeps the original claim after 49 hours",
			async (status) => {
				const sale = await processing();
				const { id, queue, checkId, sendId } = sale;
				if (status !== "answered") {
					const store = sale.ctx.internalAdapter;
					const update = store.updateRefund;
					const interruption = vi
						.spyOn(store, "updateRefund")
						.mockImplementation(async (refundId, changes) => {
							if (changes.send_status === "answered")
								throw new Error("acknowledgement write failed");
							return update(refundId, changes);
						});
					try {
						await expect(sale.send(id)).rejects.toThrow(
							"acknowledgement write failed",
						);
					} finally {
						interruption.mockRestore();
					}
					await (await queue.getJob(sendId))!.remove();
					if (status === "outcome_unknown")
						await store.updateRefund(id, {
							send_status: ProviderRequestStatus.OUTCOME_UNKNOWN,
						});
				} else {
					await sale.send(id);
					await (await queue.getJob(checkId))!.remove();
				}
				expect(
					await sale.ctx.internalAdapter.findRefundSendState(id),
				).toMatchObject({ send_status: status });
				await sale.database.pool.query(
					"update refunds set sent_at=now()-interval '49 hours' where id=$1",
					[stripPrefix(id)],
				);
				await sale.stale();
				expect(await sale.sweep()).toMatchObject({
					reenqueued: 0,
					rechecked: 1,
				});
				expect(await queue.getJob(sendId)).toBeFalsy();
				expect((await queue.getJob(checkId))?.data).toMatchObject({
					type: "refund_check",
					data: { refund_id: id },
				});
				expect(await sale.held()).toBe(1000);
				expect(await sale.billing.refunds.retrieve({ id })).toMatchObject({
					status: "PROCESSING",
				});
				expect(sale.calls).toHaveLength(1);
			},
			60000,
		);

		test("exhausted checks trigger one review, hold the refund and accept a late verified answer", async () => {
			const sale = await processing();
			const { id, queue, checkId, sendId } = sale;
			await sale.send(id);
			await (await queue.getJob(checkId))!.remove();
			const last = () => sale.check(id, MAX_CHECK_STEPS - 1);
			await Promise.all([last(), last()]);
			await sale.stale();
			expect(await sale.sweep()).toMatchObject({ reenqueued: 0, rechecked: 0 });
			expect(await queue.getJob(sendId)).toBeFalsy();
			expect(await queue.getJob(checkId)).toBeFalsy();
			expect(await sale.billing.refunds.retrieve({ id })).toMatchObject({
				status: "PROCESSING",
				review_reason: "refund_checks_exhausted",
			});
			expect(await sale.held()).toBe(1000);
			expect(
				(
					await sale.database.pool.query(
						"select id from events where type='refund.review_required'",
					)
				).rowCount,
			).toBe(1);
			expect(await sale.answer(id, true)).toMatchObject({
				status: "SUCCEEDED",
				review_reason: null,
			});
			expect(sale.calls).toHaveLength(1);
		}, 60000);
	},
);
