import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import { refundSendJobId } from "@/core/queue/queues/jobs";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)("configured reversal jobs", () => {
	const pay = darajaRefundFixture();
	async function setup() {
		const sale = await pay(1000);
		const id = await sale.start();
		const send = () => handleRefundSend({ refund_id: id }, sale.deps);
		const read = () => sale.billing.refunds.retrieve({ id });
		const held = () =>
			sumRefundAmountHeld(sale.ctx.internalAdapter, sale.intent.id);
		const audit = async () => {
			const { rows } = await sale.database.pool.query(
				`select
(select count(*)::int from events where object_id=$1 and type='refund.succeeded') as successes,
(select count(*)::int from ledger_entries where source_type='refund' and source_id=$1) as postings`,
				[stripPrefix(id)],
			);
			return rows[0];
		};
		return { ...sale, id, sendOnce: send, read, held, audit };
	}
	test("twelve concurrent sends and duplicate results initiate and settle only once", async () => {
		const sale = await setup();
		await Promise.all(Array.from({ length: 12 }, sale.sendOnce));
		expect(sale.calls).toMatchObject([
			{ Amount: 10, TransactionID: sale.receipt },
		]);
		await sale.answer(sale.id, true);
		await sale.answer(sale.id, true);
		expect(await sale.audit()).toEqual({ successes: 1, postings: 2 });
		expect(await checkLedgerConservation(sale.ctx.adapter)).toEqual([]);
	});
	test.each([
		"server_error",
		"lost_response",
		"invalid_ack",
		"unauthorized",
	] as const)(
		"a %s never releases or replays dispatched money",
		async (failure) => {
			const sale = await setup();
			sale.transport.reply = () => {
				switch (failure) {
					case "server_error":
						return new Response("Unavailable", { status: 503 });
					case "lost_response":
						throw new Error("lost");
					case "invalid_ack":
						return Response.json({ ResponseCode: "0" });
					case "unauthorized":
						return Response.json({ errorCode: "404.001.03" }, { status: 401 });
				}
			};
			await sale.send(sale.id);
			await sale.sendOnce();
			await sale.check(sale.id, 100);
			expect((await sale.read()).status).toBe("PROCESSING");
			expect(await sale.held()).toBe(1000);
			expect(sale.calls).toHaveLength(1);
			expect(await sale.audit()).toEqual({ successes: 0, postings: 0 });
			await expect(
				sale.billing.refunds.cancel({ id: sale.id }),
			).rejects.toMatchObject({ statusCode: 409 });
		},
	);
	test.each([true, false])(
		"concurrent metadata survives the provider response (ack=%s)",
		async (ack) => {
			const sale = await setup();
			sale.transport.beforeReply = async () => {
				await sale.ctx.internalAdapter.updateRefund(sale.id, {
					metadata: { note: "preserved" },
				});
				if (!ack) throw new Error("outage");
			};
			await sale.send(sale.id);
			const record = await sale.read();
			expect(record.metadata).toMatchObject({ note: "preserved" });
			expect(record.provider_reference).toBe(ack ? "originator-1" : null);
			await sale.sendOnce();
			expect(sale.calls).toHaveLength(1);
		},
	);
	test("a confirmed failure can be retried with a new reference without losing the original decision", async () => {
		const sale = await setup();
		await sale.send(sale.id);
		expect(await sale.answer(sale.id, false)).toMatchObject({
			status: "FAILED",
			provider_reference: "originator-1",
		});
		expect(await sale.held()).toBe(0);
		await sale.billing.refunds.process({ id: sale.id });
		await sale.send(sale.id);
		expect(sale.calls).toHaveLength(2);
		expect((await sale.read()).provider_reference).toBe("originator-2");
		await sale.answer(sale.id, true, 2);
		expect(await sale.audit()).toEqual({ successes: 1, postings: 2 });
	});
	test("a failed enqueue keeps the authorized refund recoverable and unsent", async () => {
		const sale = await pay(1000);
		const { id } = await sale.create();
		const queue = sale.deps.queues.payment;
		const failure = vi
			.spyOn(queue, "add")
			.mockRejectedValueOnce(new Error("queue unavailable"));
		try {
			await sale.billing.refunds.process({ id });
		} finally {
			failure.mockRestore();
		}
		expect(await queue.getJob(refundSendJobId(id))).toBeUndefined();
		expect((await sale.billing.refunds.retrieve({ id })).status).toBe(
			"PROCESSING",
		);
		expect(sale.calls).toHaveLength(0);
		await handleRefundSend({ refund_id: id }, sale.deps);
		expect((await sale.answer(id, true)).status).toBe("SUCCEEDED");
		expect(sale.calls).toHaveLength(1);
	});
	test.each([true, false])(
		"a late success and replacement in either order record both results with review (first=%s)",
		async (first) => {
			const sale = await setup();
			await sale.send(sale.id);
			await sale.answer(sale.id, false);
			const second = await sale.start();
			await sale.send(second);
			const order = first ? [sale.id, second] : [second, sale.id];
			for (const id of order)
				await sale.answer(id, true, id === sale.id ? 1 : 2);
			const { rows } = await sale.database.pool.query(
				"select status,amount::int,currency,review_reason from refunds order by review_reason nulls first",
			);
			expect(rows).toEqual([
				{
					status: "SUCCEEDED",
					amount: 1000,
					currency: "KES",
					review_reason: null,
				},
				{
					status: "SUCCEEDED",
					amount: 1000,
					currency: "KES",
					review_reason: "late_success_exceeds_refundable",
				},
			]);
			expect(await sale.audit()).toEqual({ successes: 1, postings: 2 });
			expect(sale.calls).toHaveLength(2);
		},
	);
	test("an ambiguous duplicate response must not fabricate success from an earlier reversal", async () => {
		const sale = await setup();
		await sale.send(sale.id);
		await sale.answer(sale.id, false);
		const second = await sale.start();
		await sale.send(second);
		await sale.deliver(false, 2, { ResultCode: "R000001" });
		await sale.check(second);
		expect((await sale.billing.refunds.retrieve({ id: second })).status).toBe(
			"PROCESSING",
		);
		expect(await sale.held()).toBe(1000);
		await sale.answer(sale.id, true, 1);
		expect(await sale.audit()).toEqual({ successes: 1, postings: 2 });
		expect((await sale.billing.refunds.retrieve({ id: second })).status).toBe(
			"PROCESSING",
		);
	});
});
