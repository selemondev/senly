import { Currency, RefundStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import {
	refundCheckJobId,
	refundSendJobId,
	scheduleRefundCheckJob,
} from "@/core/queue/queues/jobs";
import { sweepStaleRefunds } from "@/core/queue/workers/worker.config";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason as mysqlUnavailable } from "@/test-support/mysql-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const { settlementRegistry } = await createSettlementFixture("wallet");

describe.each(MIGRATED_ENGINES)(
	"configured refund recovery on %s",
	(engine) => {
		it.skipIf(
			engine === "postgres:16"
				? integrationUnavailableReason() !== null
				: mysqlUnavailable() !== null,
		)(
			"the oldest recoverable refunds fill the batch even behind more than 100 blocked rows",
			async () => {
				const db = await startMigratedDatabase(engine, senlySchema, {
					paymentRegistry: () => settlementRegistry,
				});
				try {
					const store = db.internal;
					const customer = await store.createCustomer({
						email: "refund@example.test",
						first_name: "Amina",
					});
					const before = new Date("2030-02-01T00:00:00Z");
					async function stale(
						time: number,
						metadata: Record<string, string | number> | null,
						sendStatus = "not_sent",
					) {
						const intent = await store.createPaymentIntent({
							customer_id: customer.id,
							amount: 20000,
							currency: Currency.KES,
							provider: "wallet",
							phone_number: "+254700000001",
						});
						const refund = await store.createRefund({
							customer_id: customer.id,
							payment_intent_id: intent.id,
							currency: Currency.KES,
							amount: 100,
							provider: "wallet",
						});
						await db.update(
							"refunds",
							{
								status: RefundStatus.PROCESSING,
								updated_at: new Date(before.getTime() + time),
								provider_metadata:
									metadata === null ? null : JSON.stringify(metadata),
								send_status: sendStatus,
							},
							{ id: stripPrefix(refund.id) },
						);
						return refund.id;
					}
					for (let i = 0; i < 101; i++)
						await stale(-5000, { processing_attempt: i + 1 });
					await stale(-5000, null);
					await stale(-5000, { configured_refund: "" });
					await stale(-5000, { configured_refund: 7 });
					await stale(-5000, { configured_refund: "sealed" }, "exhausted");
					const check = await stale(
						-2000,
						{ configured_refund: "sealed" },
						"answered",
					);
					const send = await stale(-1000, { configured_refund: "sealed" });
					await stale(1000, { configured_refund: "sealed" });
					expect(await store.findStaleProcessingRefunds(before, 1, [])).toEqual(
						[],
					);
					expect(
						await store.findStaleProcessingRefunds(before, 1, ["other"]),
					).toEqual([]);
					expect(
						await store.findStaleProcessingRefunds(before, 1, ["wallet"]),
					).toEqual([{ id: check, action: "check" }]);
					expect(
						await store.findStaleProcessingRefunds(before, 100, ["wallet"]),
					).toEqual([
						{ id: check, action: "check" },
						{ id: send, action: "send" },
					]);
					expect(
						await store.findStaleProcessingRefunds(before, 0, ["wallet"]),
					).toEqual([]);
				} finally {
					await db.teardown();
				}
			},
			120000,
		);
	},
);

describe.skipIf(refundUnavailable !== null)(
	"configured refund jobs on PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		it("a stale refund keeps the last scheduled verification and its retry count", async () => {
			const sale = await pay(1000);
			const { billing, ctx, database } = sale;
			const queues = ctx.internalQueues!;
			const { id } = await sale.create();
			await billing.refunds.process({ id });
			await sale.send(id);
			await scheduleRefundCheckJob(
				queues,
				{ refund_id: id, attempt: 23 },
				60000,
			);
			await database.pool.query(
				"update refunds set updated_at=now()-interval '1 hour' where id=$1",
				[stripPrefix(id)],
			);
			await sweepStaleRefunds(
				{ context: ctx, internalAdapter: ctx.internalAdapter, queues },
				1,
			);
			const check = await queues.payment.getJob(refundCheckJobId(id));
			expect(check?.data).toMatchObject({
				type: "refund_check",
				data: { refund_id: id, attempt: 23 },
			});
			expect(await check?.getState()).toBe("delayed");
			expect(sale.calls).toHaveLength(1);
		}, 60000);
		it("consecutive sweeps move past queued work without repeating a reversal", async () => {
			const sale = await pay(1000);
			const { billing, ctx, database } = sale;
			const queues = ctx.internalQueues!;
			const deps = {
				context: ctx,
				internalAdapter: ctx.internalAdapter,
				queues,
			};
			const first = await sale.create();
			await billing.refunds.process({ id: first.id });
			await sale.send(first.id);
			const checkJobId = refundCheckJobId(first.id);
			await (await queues.payment.getJob(checkJobId))?.remove();
			const second = await sale.purchase(1000);
			const pending = await billing.refunds.create(
				{ payment_intent_id: second.intent.id },
				{ idempotencyKey: "second-refund" },
			);
			await billing.refunds.process({ id: pending.id });
			const sendJobId = refundSendJobId(pending.id);
			await (await queues.payment.getJob(sendJobId))!.remove();
			await database.pool.query(
				"update refunds set updated_at=now()-interval '2 hours' where id=$1",
				[stripPrefix(first.id)],
			);
			await database.pool.query(
				"update refunds set updated_at=now()-interval '1 hour' where id=$1",
				[stripPrefix(pending.id)],
			);
			expect(await sweepStaleRefunds(deps, 1)).toMatchObject({
				reenqueued: 0,
				rechecked: 1,
			});
			expect((await queues.payment.getJob(checkJobId))?.data).toMatchObject({
				type: "refund_check",
				data: { refund_id: first.id },
			});
			expect(await sweepStaleRefunds(deps, 1)).toMatchObject({
				reenqueued: 1,
				rechecked: 0,
			});
			expect((await queues.payment.getJob(sendJobId))?.data).toMatchObject({
				type: "refund_send",
				data: { refund_id: pending.id },
			});
			expect(await sweepStaleRefunds(deps, 1)).toMatchObject({
				reenqueued: 0,
				rechecked: 0,
			});
			expect(sale.calls).toHaveLength(1);
		}, 60000);
	},
);
