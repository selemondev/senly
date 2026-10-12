import { setTimeout as sleep } from "node:timers/promises";

import type { Job, JobType, Queue } from "bullmq";

import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	drainDeliveries,
	pendingDeliveryCount,
} from "@/core/providers/daraja/simulator";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

const DRAIN_POLL_MS = 25;
// A large backlog drains at the queues' rate limits; polling it every 25 ms only adds Redis load.
const BACKLOG_POLL_MS = 250;
const BACKLOG_SIZE = 100;
// Measured from the last time the clock's queued work changed, so a large but moving backlog never
// times out; reaching it means no worker is consuming the queues.
const DRAIN_STALL_TIMEOUT_MS = 120_000;
// Scheduled delayed jobs are left alone: for clocked rows the due-event finder decides when they run.
const RUNNABLE_STATES: JobType[] = ["waiting", "prioritized", "active"];
// A retry waiting out its backoff is still the step's work. Backoffs last minutes at most, so the
// scan of the delayed set stops at this horizon instead of reading every scheduled job.
const RETRY_SCAN_HORIZON_MS = 10 * 60_000;
const RETRY_SCAN_PAGE = 100;

const retryingJobs = async (queue: Queue): Promise<Job[]> => {
	const horizon = realClock.now().getTime() + RETRY_SCAN_HORIZON_MS;
	const retrying: Job[] = [];
	for (let start = 0; ; start += RETRY_SCAN_PAGE) {
		const page = await queue.getDelayed(start, start + RETRY_SCAN_PAGE - 1);
		for (const job of page) {
			if (!job) continue;
			// `timestamp + delay` is never later than the job's real due time, so stopping here is safe.
			if (job.timestamp + job.delay > horizon) return retrying;
			if (job.attemptsMade > 0) retrying.push(job);
		}
		if (page.length < RETRY_SCAN_PAGE) return retrying;
	}
};

const ROW_FIELDS = [
	"payment_intent_id",
	"refund_id",
	"invoice_id",
	"subscription_id",
] as const;
type RowField = (typeof ROW_FIELDS)[number];

const findRowClockId = async (
	internalAdapter: InternalAdapter,
	field: RowField,
	id: string,
): Promise<string | null> => {
	switch (field) {
		case "payment_intent_id":
			return (
				(await internalAdapter.findPaymentIntentById(id))?.test_clock_id ?? null
			);
		case "refund_id":
			return (await internalAdapter.findRefundById(id))?.test_clock_id ?? null;
		case "invoice_id":
			return (await internalAdapter.findInvoiceById(id))?.test_clock_id ?? null;
		case "subscription_id":
			return (
				(await internalAdapter.findSubscriptionById(id))?.test_clock_id ?? null
			);
	}
};

/**
 * Waits until the work an advance step started has settled: no simulated callback in flight (in any
 * process) and no runnable or retrying payment, invoice or subscription job for a row on this clock.
 */
export const drainTestClock = async (
	deps: { internalAdapter: InternalAdapter; queues: InternalQueues },
	testClockId: string,
): Promise<void> => {
	const clockKey = stripPrefix(testClockId);
	// A row's test_clock_id is set on create and never changes, so lookups are cached for the drain.
	const clockByRow = new Map<string, string | null>();
	const belongsToClock = async (job: Job): Promise<boolean> => {
		const payload: unknown = job.data?.data;
		if (!payload || typeof payload !== "object") return false;
		for (const field of ROW_FIELDS) {
			const id = (payload as Partial<Record<RowField, unknown>>)[field];
			if (typeof id !== "string") continue;
			const key = `${field}:${id}`;
			if (!clockByRow.has(key)) {
				const rowClockId = await findRowClockId(
					deps.internalAdapter,
					field,
					id,
				);
				clockByRow.set(key, rowClockId && stripPrefix(rowClockId));
			}
			return clockByRow.get(key) === clockKey;
		}
		return false;
	};

	const queues = [
		deps.queues.payment,
		deps.queues.invoice,
		deps.queues.subscription,
	];
	let lastCount = -1;
	let emptyPolls = 0;
	let deadline = performance.now() + DRAIN_STALL_TIMEOUT_MS;
	for (;;) {
		await drainDeliveries(testClockId);
		const [runnable, retrying] = await Promise.all([
			Promise.all(queues.map((queue) => queue.getJobs(RUNNABLE_STATES))),
			Promise.all(queues.map(retryingJobs)),
		]);
		let count = await pendingDeliveryCount(deps.queues, testClockId);
		for (const job of runnable.flat()) {
			if (job && (await belongsToClock(job))) count += 1;
		}
		let lastRetryAt = 0;
		for (const job of retrying.flat()) {
			if (!(await belongsToClock(job))) continue;
			count += 1;
			lastRetryAt = Math.max(
				lastRetryAt,
				(job.processedOn ?? job.timestamp) + job.delay,
			);
		}
		if (count === 0) {
			// A job finishing in one queue enqueues its follow-up in another between two reads, so one
			// empty poll does not prove the step settled.
			emptyPolls += 1;
			if (emptyPolls === 2) return;
			await sleep(DRAIN_POLL_MS);
			continue;
		}
		emptyPolls = 0;
		if (count !== lastCount) {
			lastCount = count;
			deadline = performance.now() + DRAIN_STALL_TIMEOUT_MS;
		}
		// Waiting out a backoff is not a stall; the window starts once the retry is due.
		const retryWaitMs = lastRetryAt - realClock.now().getTime();
		if (retryWaitMs > 0) {
			deadline = Math.max(
				deadline,
				performance.now() + retryWaitMs + DRAIN_STALL_TIMEOUT_MS,
			);
		}
		if (performance.now() > deadline) {
			throw Object.assign(
				new Error(
					`Test clock ${testClockId} has had ${count} queued jobs with no progress for ${DRAIN_STALL_TIMEOUT_MS / 1000}s. Check that the Senly workers are running, then advance again.`,
				),
				{ code: "TEST_CLOCK_DRAIN_TIMEOUT" },
			);
		}
		await sleep(count > BACKLOG_SIZE ? BACKLOG_POLL_MS : DRAIN_POLL_MS);
	}
};
