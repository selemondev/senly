import { randomUUID } from "node:crypto";

import { Worker } from "bullmq";
import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { refundCheckJobId } from "@/core/queue/queues/jobs";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"refund checks with PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		async function start() {
			const sale = await pay(1000);
			const refund = await sale.create();
			const id = refund.id;
			await sale.billing.refunds.process({ id });
			await sale.send(id);
			const query = async () => sale.billing.refunds.retrieve({ id });
			async function snapshot() {
				const { rows } = await sale.database.pool.query(
					`select
					 (select count(*)::int from ledger_entries where source_type='refund' and source_id=$1) as postings,
					 (select count(*)::int from events where type in ('refund.succeeded','refund.failed') and object_id=$1) as events,
					 (select count(*)::int from provider_event_records where event_type='provider.refund') as receipts,
					 (select count(*)::int from provider_event_records where provider='mobile' and status='processing') as pending`,
					[stripPrefix(id)],
				);
				return { status: (await query()).status, ...rows[0] };
			}
			async function checkJob() {
				const job = await sale.ctx.internalQueues!.payment.getJob(
					refundCheckJobId(id),
				);
				if (job?.data.type !== "refund_check")
					throw new Error("Expected a refund check");
				return job;
			}
			return { ...sale, id, query, snapshot, checkJob };
		}
		const settled = {
			status: "SUCCEEDED",
			postings: 2,
			receipts: 1,
			events: 1,
			pending: 0,
		};
		test.each([true, false])(
			"callback write failure rolls back a verified refund result (success=%s) until retry",
			async (success) => {
				const sale = await start();
				await sale.deliver(success);
				const job = await sale.checkJob();
				const store = sale.ctx.internalAdapter;

				const write = vi
					.spyOn(store, "updateProviderEventRecord")
					.mockImplementation(async () => {
						throw new Error("callback write failed");
					});
				try {
					await expect(sale.check(sale.id)).rejects.toThrow(
						"callback write failed",
					);
				} finally {
					write.mockRestore();
				}
				expect(await sale.snapshot()).toEqual({
					status: "PROCESSING",
					postings: 0,
					receipts: 0,
					events: 0,
					pending: 1,
				});
				await job.remove();
				await sale.deliver(success);
				await sale.checkJob();
				await sale.check(sale.id);
				expect(await sale.snapshot()).toEqual(
					success
						? settled
						: {
								status: "FAILED",
								postings: 0,
								receipts: 0,
								events: 1,
								pending: 0,
							},
				);
				expect(sale.calls).toHaveLength(1);
				expect(await checkLedgerConservation(sale.database.adapter)).toEqual(
					[],
				);
			},
			60000,
		);
		test("a late success gets its own check while the failed result job is still active", async () => {
			const sale = await start();
			const queue = sale.ctx.internalQueues!.payment;
			await queue.drain(true);
			await sale.deliver(false);
			const worker = new Worker(queue.name, undefined, {
				connection: queue.opts.connection,
				prefix: queue.opts.prefix,
			});
			try {
				const token = randomUUID();
				const job = await worker.getNextJob(token);
				expect(job?.id).toBe(refundCheckJobId(sale.id));
				expect(await sale.check(sale.id)).toMatchObject({ status: "failed" });
				await sale.deliver(true);
				await sale.deliver(true);
				await job!.moveToCompleted("failed", token, false);
				const waiting = (await queue.getJobs(["waiting"])).filter(
					(job) =>
						job.data.type === "refund_check" &&
						job.data.data.refund_id === sale.id,
				);
				expect(waiting).toHaveLength(1);
				await sale.check(sale.id);
				expect(await sale.snapshot()).toEqual({ ...settled, events: 2 });
				expect(sale.calls).toHaveLength(1);
			} finally {
				await worker.close();
			}
		}, 60000);
		test("concurrent checks of a replayed result post one refund and one event", async () => {
			const sale = await start();
			await sale.deliver(true);
			await sale.deliver(true);
			await Promise.all([sale.check(sale.id), sale.check(sale.id)]);
			await sale.deliver(true);
			expect(await sale.snapshot()).toEqual(settled);
			expect(await checkLedgerConservation(sale.database.adapter)).toEqual([]);
			expect(sale.calls).toHaveLength(1);
		}, 60000);
	},
);
