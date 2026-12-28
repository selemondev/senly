import { AuditActor } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { runWithTransaction } from "@/core/context";
import { cancelUnsentPaymentIntentInTransaction } from "@/core/invoices/void-invoice";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import { sweepPrompts } from "./sweep-prompts";

describe.skipIf(integrationUnavailableReason() !== null)(
	"payment check bookkeeping on PostgreSQL and Redis",
	() => {
		const { merchant, sent, poll } = sweepPrompts();
		async function cancel(
			id: string,
			reason: "payment_superseded" | "invoice_voided",
		) {
			const h = merchant();
			const live = await h.intentOf(id);
			await runWithTransaction(
				h.db.adapter,
				() =>
					cancelUnsentPaymentIntentInTransaction(
						h.context,
						live,
						{
							apiVersion: DEFAULT_VERSION,
							audit: { actor_type: AuditActor.API },
						},
						reason,
					),
				{ requireTransaction: true },
			);
		}
		test("a failed query records its check and leaves the next page free", async () => {
			const h = merchant();
			const a = await sent("ws_CO_oldest", 30);
			const b = await sent("ws_CO_middle", 25);
			const c = await sent("ws_CO_newest", 20);
			for (const ref of ["ws_CO_oldest", "ws_CO_middle"])
				h.queryResults.set(ref, new Error("provider unavailable"));
			expect(await poll(2)).toMatchObject({ due: 2, errors: 2 });
			const rows = await Promise.all(
				[a, b, c].map((row) => h.db.internal.findPaymentAttempt(row.attemptId)),
			);
			expect(rows.map((row) => row?.checked_at)).toEqual([
				expect.any(Date),
				expect.any(Date),
				null,
			]);
			h.queried.length = 0;
			expect(await poll(2)).toMatchObject({ due: 1, errors: 0 });
			expect(h.queried).toEqual(["ws_CO_newest"]);
		});
		test("checking a pending prompt leaves the payment intent timestamp alone", async () => {
			const h = merchant();
			const { id, attemptId } = await sent("ws_CO_quiet", 45);
			const read = async () =>
				(
					await h.db.query(
						"select updated_at::text from payment_intents where latest_attempt_id = (select id from payment_attempts where provider_reference = 'ws_CO_quiet')",
					)
				).rows;
			const before = await read();
			expect(before).toHaveLength(1);
			expect(await poll()).toMatchObject({ due: 1, errors: 0 });
			expect(
				(await h.db.internal.findPaymentAttempt(attemptId))?.checked_at,
			).toBeInstanceOf(Date);
			expect((await h.intentOf(id)).status).toBe("PROCESSING");
			expect(await read()).toEqual(before);
		});
		test("a replaced prompt remains eligible for one day, a voided invoice does not", async () => {
			const h = merchant();
			const recent = await sent("ws_CO_replaced");
			const voided = await sent("ws_CO_voided");
			await h.db.internal.updatePaymentAttemptStatusIfCurrent(
				voided.attemptId,
				["PENDING"],
				{
					status: "PENDING",
					reconciliation_required_at: new Date(Date.now() - 3600000),
				},
			);
			await cancel(recent.id, "payment_superseded");
			await cancel(voided.id, "invoice_voided");
			await h.queues.payment.obliterate({ force: true });
			expect(await poll()).toMatchObject({ due: 1, errors: 0 });
			expect(h.queried).toEqual(["ws_CO_replaced"]);
			const checked = await h.db.internal.findPaymentAttempt(recent.attemptId);
			expect(checked).toMatchObject({
				status: "SUPERSEDED",
				checked_at: expect.any(Date),
				next_check_at: expect.any(Date),
			});
			const dueAfter = (hours: number) =>
				h.db.internal.findDuePaymentAttemptChecks(
					new Date(Date.now() + hours * 3600000),
					100,
				);
			expect(await dueAfter(23)).toMatchObject([{ id: recent.attemptId }]);
			expect(await dueAfter(25)).toEqual([]);
		});
		test("an aborted check leaves its payment due without recording a provider call", async () => {
			const h = merchant();
			const { attemptId } = await sent("ws_CO_shutdown");
			const job = { attempt_id: attemptId, network: "mpesa" };
			await expect(
				handleAttemptCheck(job, { ...h.deps, signal: AbortSignal.abort() }),
			).rejects.toThrow();
			expect(h.queried).toEqual([]);
			expect(
				await h.db.internal.findDuePaymentAttemptChecks(new Date(), 10),
			).toMatchObject([{ id: attemptId, checked_at: null }]);
		});
		test("the reconciliation list includes payments marked by a replaced attempt", async () => {
			const h = merchant();
			const replaced = await sent("ws_CO_reconcile");
			const unmarked = await sent("ws_CO_other");
			await cancel(replaced.id, "payment_superseded");
			const page = await h.db.internal.listPaymentIntents(
				10,
				undefined,
				undefined,
				{ reconciliation: true },
			);
			expect(page.data.map((intent) => intent.id)).toEqual([replaced.id]);
			const direct = await h.createIntent("+254722222222");
			await h.db.internal.updatePaymentIntent(direct, {
				reconciliation_required_at: new Date(),
			});
			const first = await h.db.internal.listPaymentIntents(
				1,
				undefined,
				undefined,
				{ reconciliation: true },
			);
			expect(first.has_more).toBe(true);
			const second = await h.db.internal.listPaymentIntents(
				1,
				first.data[0]!.id,
				undefined,
				{ reconciliation: true },
			);
			expect(second.has_more).toBe(false);
			expect(
				[...first.data, ...second.data].map((row) => row.id).sort(),
			).toEqual([replaced.id, direct].sort());
			const other = await h.intentOf(unmarked.id);
			const filtered = await h.db.internal.listPaymentIntents(
				10,
				undefined,
				undefined,
				{ reconciliation: true, customer_id: other.customer_id },
			);
			expect(filtered.data).toEqual([]);
		});
		test("a failed replacement check records the result and schedules no more checks", async () => {
			const h = merchant();
			const { id, attemptId } = await sent("ws_CO_declined");
			await cancel(id, "payment_superseded");
			h.queryResults.set("ws_CO_declined", "1032");
			expect(await poll()).toMatchObject({ due: 1, errors: 0 });
			expect((await h.intentOf(id)).status).toBe("CANCELED");
			expect(await h.db.internal.findPaymentAttempt(attemptId)).toMatchObject({
				checked_at: expect.any(Date),
				next_check_at: null,
			});
			expect(
				await h.queues.payment.getJobs(["waiting", "delayed", "prioritized"]),
			).toEqual([]);
		});
	},
);
