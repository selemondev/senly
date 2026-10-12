import { setTimeout as sleep } from "node:timers/promises";

import type { Job, JobType } from "bullmq";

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
// Delayed jobs are left alone: for clocked rows the due-event finder decides when they run.
const RUNNABLE_STATES: JobType[] = ["waiting", "prioritized", "active"];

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
 * Waits until the work an advance step started has settled: no simulated callback in flight and no
 * runnable payment, invoice or subscription job for a row on this clock.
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

	let lastCount = -1;
	let deadline = performance.now() + DRAIN_STALL_TIMEOUT_MS;
	for (;;) {
		await drainDeliveries(testClockId);
		const jobs = (
			await Promise.all(
				[
					deps.queues.payment,
					deps.queues.invoice,
					deps.queues.subscription,
				].map((queue) => queue.getJobs(RUNNABLE_STATES)),
			)
		).flat();
		let count = pendingDeliveryCount(testClockId);
		for (const job of jobs) {
			if (job && (await belongsToClock(job))) count += 1;
		}
		if (count === 0) return;
		if (count !== lastCount) {
			lastCount = count;
			deadline = performance.now() + DRAIN_STALL_TIMEOUT_MS;
		} else if (performance.now() > deadline) {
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
