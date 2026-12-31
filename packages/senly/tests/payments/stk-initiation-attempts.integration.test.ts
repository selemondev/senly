import { setDefaultTimeout } from "bun:test";

import { CALLBACK_TOKEN_TTL_SECONDS } from "@senly/provider/daraja/protocol";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	attemptCheckJobId,
	enqueueAttemptSendJob,
} from "@/core/queue/queues/jobs";
import {
	handleAttemptSend,
	handleAttemptCheck,
	handleAttemptSweep,
} from "@/core/queue/workers/neutral-payment-jobs";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	type StkHarness,
	startStkHarness,
	stkCallbackBody,
} from "./attempt-dual-write/stk-harness";

const PHONE = "+254711111111";
describe.skipIf(integrationUnavailableReason() !== null)(
	"STK initiation attempts (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60000);
		let h: StkHarness;
		beforeAll(async () => {
			h = await startStkHarness("postgres:16");
		}, 300000);
		afterAll(async () => {
			await h?.teardown();
		}, 60000);
		beforeEach(async () => {
			await h.reset();
		});
		async function confirmed() {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			expect((await h.intentOf(id)).status).toBe("PROCESSING");
			return id;
		}
		async function accept(checkoutRequestId: string) {
			h.pushPlans.push({ kind: "accept", checkoutRequestId });
			await h.runInitiations();
		}
		test("a completed job does not block the second prompt to a new phone", async () => {
			const id = await confirmed();
			await accept("ws_CO_first");
			h.queryResults.set("ws_CO_first", "1032");
			await h.deliverStkCallback(stkCallbackBody("ws_CO_first", 1032, PHONE));
			await h.patch(id, { phone_number: "+254722222222" });
			await h.confirm(id);
			await accept("ws_CO_second");
			expect(h.sends).toEqual(["254711111111", "254722222222"]);
			expect((await h.attemptsOf(id)).map((a) => a.provider_reference)).toEqual(
				["ws_CO_first", "ws_CO_second"],
			);
		});
		test("enqueueing one confirmed attempt twice queues one STK push", async () => {
			const id = await confirmed();
			const job = await h.sendJob(id);
			await enqueueAttemptSendJob(h.queues, job);
			const jobs = await h.queues.payment.getJobs([
				"waiting",
				"delayed",
				"prioritized",
				"active",
			]);
			expect(
				jobs.filter((job) => job?.data.type === "attempt_send"),
			).toHaveLength(1);
			await accept("ws_CO_single");
			expect(h.sends).toHaveLength(1);
		});
		test("twelve concurrent runs of one initiation job send exactly one STK push", async () => {
			const id = await confirmed();
			const job = await h.sendJob(id);
			const release = Promise.withResolvers<void>();
			let finished = 0;
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: "ws_CO_once",
				beforeAnswer: () => release.promise,
			});
			const results = await Promise.allSettled(
				Array.from({ length: 12 }, () =>
					handleAttemptSend(job, h.deps).finally(() => {
						if (++finished === 11) release.resolve();
					}),
				),
			);
			expect(results.filter((result) => result.status === "rejected")).toEqual(
				[],
			);
			expect(h.sends).toHaveLength(1);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "PENDING", provider_reference: "ws_CO_once" },
			]);
		});
		test("a lost verification job after cancellation is recovered without another prompt", async () => {
			const id = await confirmed();
			const job = await h.sendJob(id);
			const ref = "ws_CO_LATE0123";
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: ref,
				beforeAnswer: async () => {
					await h.cancel(id);
				},
			});
			expect(await handleAttemptSend(job, h.deps)).toMatchObject({
				status: "started",
				providerReference: ref,
			});
			const jobId = attemptCheckJobId(job.attempt_id);
			const queued = await h.queues.payment.getJob(jobId);
			expect(queued).toBeDefined();
			await queued!.remove();
			await handleAttemptSweep(h.db.internal, h.queues);
			expect(await h.queues.payment.getJob(jobId)).toBeDefined();
			h.queryResults.set(ref, "1032");
			await handleAttemptCheck(job, h.deps);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "SUPERSEDED", next_check_at: null },
			]);
			expect((await h.intentOf(id)).status).toBe("CANCELED");
			expect(h.sends).toHaveLength(1);
		});
		test.each([
			["refuse", "refused"],
			["hang_up", "outcome_unknown"],
		] as const)(
			"a late %s after cancellation is reported as %s",
			async (kind, status) => {
				const id = await confirmed();
				const job = await h.sendJob(id);
				h.pushPlans.push({
					kind,
					beforeAnswer: async () => {
						await h.cancel(id);
					},
				});
				expect(await handleAttemptSend(job, h.deps)).toMatchObject({ status });
				expect((await h.intentOf(id)).status).toBe("CANCELED");
				expect(h.sends).toHaveLength(1);
			},
		);
		test("a receipt written by a concurrent callback survives the unknown-outcome record", async () => {
			const id = await confirmed();
			const job = await h.sendJob(id);
			await h.db.withConnection(async (query) => {
				await query("begin");
				const locked = Promise.withResolvers<void>();
				h.pushPlans.push({
					kind: "hang_up",
					beforeAnswer: async () => {
						await query(
							`update payment_attempts set raw=coalesce(raw,'{}'::jsonb)||'{"provider_receipt_number":"TJK1234ABC"}' where payment_intent_id=$1`,
							[stripPrefix(id)],
						);
						locked.resolve();
					},
				});
				const send = handleAttemptSend(job, h.deps);
				try {
					await locked.promise;
					await vi.waitFor(
						async () => expect(await h.db.lockWaits()).toBeGreaterThan(0),
						{ timeout: 10000, interval: 20 },
					);
				} finally {
					await query("commit");
					await send;
				}
			});
			expect(await h.attemptsOf(id)).toMatchObject([
				{
					status: "OUTCOME_UNKNOWN",
					raw: { provider_receipt_number: "TJK1234ABC" },
				},
			]);
		});
		test("an ambiguous prompt still requires review after five minutes and cannot be sent twice", async () => {
			const id = await confirmed();
			const job = await h.sendJob(id);
			h.pushPlans.push({ kind: "hang_up" });
			await handleAttemptSend(job, h.deps);
			const past = new Date(Date.now() - 10 * 60000);
			await h.db.update(
				"payment_attempts",
				{ created_at: past, sent_at: past, next_check_at: past },
				{ id: stripPrefix(job.attempt_id) },
			);
			await handleAttemptSweep(h.db.internal, h.queues);
			await handleAttemptCheck(job, h.deps);
			await handleAttemptSend(job, h.deps);
			expect(h.sends).toHaveLength(1);
			expect((await h.intentOf(id)).status).toBe("PROCESSING");
			expect(await h.attemptsOf(id)).toMatchObject([
				{
					status: "OUTCOME_UNKNOWN",
					reconciliation_required_at: expect.any(Date),
				},
			]);
		});
		test("an earlier prompt success is retained for review after both attempts fail", async () => {
			const id = await confirmed();
			for (const ref of ["ws_CO_OLD0001", "ws_CO_NEW0001"]) {
				if (ref === "ws_CO_NEW0001") await h.confirm(id);
				await accept(ref);
				h.queryResults.set(ref, "1032");
				const attempt = (await h.attemptsOf(id)).at(-1)!;
				await handleAttemptCheck(
					{ attempt_id: attempt.id, network: "mpesa" },
					h.deps,
				);
			}
			await h.db.update(
				"payment_intents",
				{ status: "FAILED" },
				{ id: stripPrefix(id) },
			);
			h.queryResults.set("ws_CO_OLD0001", "0");
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_OLD0001", 0, PHONE, "TJKOLD0001"),
			);
			const receipt =
				await h.db.internal.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					"TJKOLD0001",
				);
			expect(receipt).toMatchObject({
				status: "NEEDS_REVIEW",
				payment_intent_id: stripPrefix(id),
			});
			expect(await h.attemptsOf(id)).toMatchObject([
				{
					status: "FAILED",
					receipt_id: addPrefix("payment_receipts", receipt!.id),
				},
				{ status: "FAILED", receipt_id: null },
			]);
			expect((await h.intentOf(id)).status).toBe("FAILED");
		});
		test("a signed callback on a two-day-old intent survives a missing acknowledgment without guessing a match", async () => {
			const id = await h.createIntent(PHONE);
			await h.db.update(
				"payment_intents",
				{ created_at: new Date(Date.now() - 2 * 86400000) },
				{ id: stripPrefix(id) },
			);
			await h.confirm(id);
			h.pushPlans.push({ kind: "hang_up" });
			await h.runInitiations();
			const events = () =>
				h.db.select("provider_event_records", { provider: "daraja" });
			const count = (await events()).length;
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_UNREC", 0, PHONE, "TJKUNR0001"),
			);
			expect(await events()).toHaveLength(count + 1);
			expect(await h.attemptsOf(id)).toMatchObject([
				{
					status: "OUTCOME_UNKNOWN",
					receipt_id: null,
					reconciliation_required_at: expect.any(Date),
				},
			]);
		});
		test("only the genuine callback token permits a callback, even without an acknowledgment", async () => {
			const id = await confirmed();
			h.pushPlans.push({ kind: "hang_up" });
			await h.runInitiations();
			const event = stkCallbackBody("ws_CO_TOKEN", 0, PHONE, "TJKTOK0001");
			const genuine = h.callbackUrl();
			const forged = new URL(genuine);
			forged.searchParams.set("t", "forged");
			const events = () =>
				h.db.select("provider_event_records", { provider: "daraja" });
			const count = (await events()).length;
			expect((await h.deliverStkCallback(event, forged.toString())).ok).toBe(
				false,
			);
			try {
				vi.setSystemTime(
					new Date(Date.now() + (CALLBACK_TOKEN_TTL_SECONDS + 60) * 1000),
				);
				expect((await h.deliverStkCallback(event, genuine)).ok).toBe(false);
			} finally {
				vi.useRealTimers();
			}
			expect(await events()).toHaveLength(count);
			await h.deliverStkCallback(event);
			expect(await events()).toHaveLength(count + 1);
			expect((await h.intentOf(id)).amount_received).toBe(0);
		});
	},
);
