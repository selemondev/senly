import { describe, expect, test } from "vitest";

import { handleInvoiceDunningSweep } from "@/core/queue/workers/invoices";
import { enqueueDueSubscriptionDunning } from "@/core/queue/workers/subscriptions";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const instance = resolveDunningConfig({ retryDelaysDays: [1, 3, 5, 7] });

const recordingQueues = () => {
	const added: {
		name: string;
		data: SubscriptionJobData;
		opts: { delay?: number };
	}[] = [];
	const queues = partialFake<InternalQueues>({
		subscription: partialFake<InternalQueues["subscription"]>({
			getJobState: async () => "unknown",
			remove: async () => 1,
			add: async (
				name: string,
				data: SubscriptionJobData,
				opts?: { delay?: number },
			) => {
				added.push({ name, data, opts: opts ?? {} });
				return { id: name };
			},
		}),
	});
	return { queues, added };
};

describe("enqueueDueSubscriptionDunning with per-subscription overrides", () => {
	test("each past-due subscription is queued with its own attempt limit", async () => {
		const { queues, added } = recordingQueues();
		const adapter = {
			findSubscriptionsDueForDunning: async () => [
				{
					subscription_id: "sub_small",
					invoice_id: "in_small",
					attempt_count: 0,
					next_payment_attempt: null,
					dunning: { retryDelaysDays: [1, 2] },
				},
				{
					subscription_id: "sub_large",
					invoice_id: "in_large",
					attempt_count: 0,
					next_payment_attempt: null,
					dunning: { retryDelaysDays: [5, 10, 15, 30, 30] },
				},
				{
					subscription_id: "sub_plain",
					invoice_id: "in_plain",
					attempt_count: 0,
					next_payment_attempt: null,
					dunning: null,
				},
			],
			findInvoicesDueForDunningReminder: async () => [],
		};
		await enqueueDueSubscriptionDunning(
			// SAFETY: only the two finders above are read.
			adapter as never,
			queues,
			100,
			instance,
		);
		const limits = Object.fromEntries(
			added.map((job) => {
				if (job.data.type !== "dunning") {
					throw new Error(`Expected dunning job, got ${job.data.type}`);
				}
				return [job.data.data.subscription_id, job.data.data.max_attempts];
			}),
		);
		expect(limits).toEqual({ sub_small: 2, sub_large: 5, sub_plain: 4 });
	});

	test("a reminder is scheduled at the time its subscription's lead gives", async () => {
		const { queues, added } = recordingQueues();
		const remindAt = new Date(Date.now() + 6 * HOUR_MS);
		const adapter = {
			findSubscriptionsDueForDunning: async () => [],
			findInvoicesDueForDunningReminder: async () => [
				{
					subscription_id: "sub_small",
					invoice_id: "in_small",
					attempt: 1,
					next_payment_attempt: new Date(remindAt.getTime() + 48 * HOUR_MS),
					remind_at: remindAt,
				},
			],
		};
		await enqueueDueSubscriptionDunning(
			// SAFETY: only the two finders above are read.
			adapter as never,
			queues,
			100,
			instance,
		);
		expect(added).toHaveLength(1);
		const delay = added[0]!.opts.delay!;
		expect(Math.abs(delay - 6 * HOUR_MS)).toBeLessThan(60_000);
	});
});

describe("handleInvoiceDunningSweep scan window", () => {
	const scanLeadDays = async (hasOverrides: boolean) => {
		const cutoffs: Date[] = [];
		const adapter = partialFake<InternalAdapter>({
			hasDunningOverrides: async () => hasOverrides,
			findInvoicesForDunning: async (cutoff: Date) => {
				cutoffs.push(cutoff);
				return [];
			},
		});
		const started = Date.now();
		await handleInvoiceDunningSweep(
			partialFake<PaymentContext>({ dunning: instance }),
			adapter,
			partialFake<InternalQueues>({}),
			partialFake<DBAdapter>({}),
			"2026-11-26",
		);
		return Math.round((cutoffs[0]!.getTime() - started) / DAY_MS);
	};

	test("scans only the instance lead when no subscription or product has an override", async () => {
		expect(await scanLeadDays(false)).toBe(3);
	});

	test("scans 30 days ahead when any override exists", async () => {
		expect(await scanLeadDays(true)).toBe(30);
	});
});
