import { describe, expect, it } from "vitest";

import { JOB_LIST_STATES } from "../../src/lanes/jobs/contract";
import {
	backlogBreakdown,
	backlogState,
	buildAttention,
	hourlyPeak,
	hourlyWindowStart,
	overviewStats,
	queueBacklog,
	queueStatus,
	queueStatusDetail,
	sumHourly,
	throughputHours,
} from "../src/routes/jobs/queue-card";
import type { OverviewQueue } from "../src/routes/jobs/queue-card";

const queue = (
	name: string,
	patch: Partial<Omit<OverviewQueue, "counts">> & {
		counts?: Partial<OverviewQueue["counts"]>;
	} = {},
): OverviewQueue => ({
	name,
	key: patch.key ?? "payment",
	paused: patch.paused ?? false,
	workers: patch.workers === undefined ? 1 : patch.workers,
	hourly: patch.hourly ?? [],
	counts: {
		active: 0,
		waiting: 0,
		"waiting-children": 0,
		prioritized: 0,
		delayed: 0,
		paused: 0,
		completed: 0,
		failed: 0,
		...patch.counts,
	},
});

describe("queue backlog", () => {
	it("counts waiting, paused, prioritized and waiting-children but not delayed", () => {
		expect(
			queueBacklog(
				queue("q", {
					counts: {
						waiting: 2,
						paused: 4,
						prioritized: 3,
						"waiting-children": 1,
						delayed: 9,
					},
				}),
			),
		).toBe(10);
	});

	it("names a state only when it holds the whole backlog", () => {
		expect(backlogState(queue("q", { counts: { paused: 4 } }))).toBe("paused");
		expect(backlogState(queue("q", { counts: { prioritized: 3 } }))).toBe(
			"prioritized",
		);
		expect(
			backlogState(queue("q", { counts: { waiting: 5, prioritized: 3 } })),
		).toBeUndefined();
	});

	it("breaks a mixed backlog down by state and leaves a single-state backlog alone", () => {
		expect(
			backlogBreakdown(
				queue("q", {
					counts: { waiting: 5, prioritized: 3, "waiting-children": 1 },
				}),
			),
		).toBe("5 waiting, 3 prioritized, 1 waiting on children");
		expect(
			backlogBreakdown(queue("q", { counts: { prioritized: 3 } })),
		).toBeUndefined();
		expect(backlogBreakdown(queue("q"))).toBeUndefined();
	});
});

describe("buildAttention", () => {
	it("is empty for healthy queues", () => {
		expect(buildAttention([queue("senly-payment-process")])).toEqual([]);
	});

	it("groups queues with backlog and no workers into one line, each linking to its waiting runs", () => {
		const groups = buildAttention([
			queue("senly-webhook-delivery", {
				key: "webhook",
				workers: 0,
				counts: { waiting: 2 },
			}),
			queue("senly-payment-process", { workers: 0, counts: { waiting: 4 } }),
		]);
		expect(groups).toHaveLength(1);
		expect(groups[0]).toMatchObject({
			id: "stalled",
			tone: "warning",
			text: "2 queues have waiting jobs and no workers",
		});
		expect(groups[0]?.queues).toEqual([
			{
				name: "senly-webhook-delivery",
				label: "Webhook",
				state: "waiting",
				detail: "2 jobs waiting",
			},
			{
				name: "senly-payment-process",
				label: "Payment",
				state: "waiting",
				detail: "4 jobs waiting",
			},
		]);
	});

	it("uses the singular for one queue", () => {
		const [group] = buildAttention([
			queue("senly-payment-process", { workers: 0, counts: { waiting: 1 } }),
		]);
		expect(group?.text).toBe("1 queue has waiting jobs and no workers");
		expect(group?.queues[0]?.detail).toBe("1 job waiting");
	});

	it("does not flag zero workers when nothing waits or the worker count is unknown", () => {
		expect(buildAttention([queue("a", { workers: 0 })])).toEqual([]);
		expect(
			buildAttention([queue("b", { workers: null, counts: { waiting: 3 } })]),
		).toEqual([]);
	});

	it("reports a paused queue once, not also as stalled, linking to its paused jobs", () => {
		const groups = buildAttention([
			queue("senly-email-delivery", {
				key: "email",
				paused: true,
				workers: 0,
				counts: { paused: 10 },
			}),
		]);
		expect(groups).toHaveLength(1);
		expect(groups[0]).toMatchObject({
			id: "paused",
			tone: "warning",
			text: "1 queue is paused",
			queues: [{ label: "Email", state: "paused", detail: "10 jobs waiting" }],
		});
	});

	it("links a mixed backlog to the queue's runs rather than one state", () => {
		const [group] = buildAttention([
			queue("senly-payment-process", {
				workers: 0,
				counts: { waiting: 5, prioritized: 3 },
			}),
		]);
		expect(group?.queues[0]?.detail).toBe("8 jobs waiting");
		expect(group?.queues[0]?.state).toBeUndefined();
	});

	it("orders rows by severity: no workers, then failed, then paused", () => {
		const failedHour = (failed: number) => [
			{ completed: 0, failed: 0 },
			{ completed: 1, failed },
		];
		const groups = buildAttention([
			queue("f", { key: "invoice", hourly: failedHour(1) }),
			queue("p", { key: "email", paused: true }),
			queue("s", { key: "webhook", workers: 0, counts: { waiting: 2 } }),
			queue("g", { key: "payment", hourly: failedHour(12) }),
		]);
		expect(groups.map((group) => group.id)).toEqual([
			"stalled",
			"failed",
			"paused",
		]);
		expect(groups[2]?.queues[0]?.detail).toBe("no jobs waiting");
		expect(groups[1]).toMatchObject({
			tone: "negative",
			text: "2 queues have failed jobs this hour",
			queues: [
				{ label: "Invoice", state: "failed", detail: "1 job failed this hour" },
				{
					label: "Payment",
					state: "failed",
					detail: "12 jobs failed this hour",
				},
			],
		});
	});

	it("lists a queue as failed only when its badge says Failing", () => {
		const kept = queue("k", {
			key: "invoice",
			counts: { failed: 9 },
			hourly: [
				{ completed: 1, failed: 4 },
				{ completed: 1, failed: 0 },
			],
		});
		const failing = queue("n", {
			key: "payment",
			counts: { failed: 9 },
			hourly: [
				{ completed: 0, failed: 0 },
				{ completed: 1, failed: 2 },
			],
		});
		expect(queueStatus(kept)).toBe("running");
		expect(queueStatus(failing)).toBe("failing");
		expect(buildAttention([kept, failing])).toEqual([
			{
				id: "failed",
				tone: "negative",
				text: "1 queue has failed jobs this hour",
				queues: [
					{
						name: "n",
						label: "Payment",
						state: "failed",
						detail: "2 jobs failed this hour",
					},
				],
			},
		]);
	});
});

describe("queueStatus", () => {
	const failingHour = Array.from({ length: 24 }, (_, index) => ({
		completed: 1,
		failed: index === 23 ? 2 : 0,
	}));

	it("puts paused before no workers, no workers before failing", () => {
		expect(
			queueStatus(
				queue("q", {
					paused: true,
					workers: 0,
					counts: { paused: 3 },
					hourly: failingHour,
				}),
			),
		).toBe("paused");
		expect(
			queueStatus(
				queue("q", { workers: 0, counts: { waiting: 3 }, hourly: failingHour }),
			),
		).toBe("stalled");
		expect(queueStatus(queue("q", { hourly: failingHour }))).toBe("failing");
	});

	it("counts only failures in the current hour as failing", () => {
		const earlier = [...failingHour].reverse();
		expect(queueStatus(queue("q", { hourly: earlier }))).toBe("running");
	});

	it("is running with a worker or an active job, and idle otherwise", () => {
		expect(queueStatus(queue("q", { workers: 2 }))).toBe("running");
		expect(
			queueStatus(queue("q", { workers: null, counts: { active: 1 } })),
		).toBe("running");
		expect(queueStatus(queue("q", { workers: 0 }))).toBe("idle");
		expect(queueStatus(queue("q", { workers: null }))).toBe("idle");
	});

	it("explains the conditions that need a reason", () => {
		expect(
			queueStatusDetail(queue("q", { workers: 0, counts: { waiting: 3 } })),
		).toBe("3 jobs waiting");
		expect(queueStatusDetail(queue("q", { hourly: failingHour }))).toBe(
			"2 jobs failed this hour",
		);
		expect(queueStatusDetail(queue("q", { paused: true }))).toBeUndefined();
		expect(queueStatusDetail(queue("q"))).toBeUndefined();
	});
});

describe("overview totals", () => {
	const overview = (queues: OverviewQueue[]) => {
		const totals = {
			active: 0,
			waiting: 0,
			"waiting-children": 0,
			prioritized: 0,
			delayed: 0,
			paused: 0,
			completed: 0,
			failed: 0,
		};
		for (const item of queues)
			for (const state of JOB_LIST_STATES) totals[state] += item.counts[state];
		return { queues, totals, computedAt: "2026-10-13T12:34:56.000Z" };
	};

	it("folds paused into waiting and derives the 24h error rate from the hourly sums", () => {
		expect(
			overviewStats(
				overview([
					queue("a", {
						workers: 2,
						counts: { waiting: 3, delayed: 1, failed: 9, active: 1 },
						hourly: [
							{ completed: 6, failed: 1 },
							{ completed: 2, failed: 1 },
						],
					}),
					queue("b", {
						workers: null,
						paused: true,
						counts: { paused: 4 },
						hourly: [{ completed: 0, failed: 0 }],
					}),
					queue("c", { workers: 0 }),
				]),
			),
		).toEqual({
			active: 1,
			workers: 2,
			waiting: 7,
			paused: 4,
			waitingQueues: 2,
			delayed: 1,
			delayedQueues: 1,
			failed: 9,
			completed: 8,
			errorRate: 0.2,
		});
	});

	it("reports no worker count or error rate when none is known", () => {
		const stats = overviewStats(overview([queue("a", { workers: null })]));
		expect(stats.workers).toBeNull();
		expect(stats.errorRate).toBeNull();
	});

	it("counts prioritized and child-waiting jobs as waiting", () => {
		const stats = overviewStats(
			overview([
				queue("a", { counts: { prioritized: 3 } }),
				queue("b", { counts: { "waiting-children": 2 } }),
				queue("c", { counts: { delayed: 4 } }),
			]),
		);
		expect(stats.waiting).toBe(5);
		expect(stats.waitingQueues).toBe(2);
	});

	it("sums every queue per hour, lining a shorter series up with the current hour", () => {
		const hours = throughputHours(
			[
				queue("a", {
					hourly: [
						{ completed: 1, failed: 0 },
						{ completed: 2, failed: 1 },
						{ completed: 3, failed: 0 },
					],
				}),
				queue("b", { hourly: [{ completed: 10, failed: 4 }] }),
			],
			"2026-10-13T12:34:56.000Z",
		);
		expect(hours).toEqual([
			{ start: "2026-10-13T10:00:00.000Z", completed: 1, failed: 0 },
			{ start: "2026-10-13T11:00:00.000Z", completed: 2, failed: 1 },
			{ start: "2026-10-13T12:00:00.000Z", completed: 13, failed: 4 },
		]);
	});

	it("scales every sparkline to the busiest hour of any queue", () => {
		expect(
			hourlyPeak([
				queue("a", { hourly: [{ completed: 3, failed: 2 }] }),
				queue("b", { hourly: [{ completed: 7, failed: 1 }] }),
			]),
		).toBe(8);
		expect(hourlyPeak([queue("a")])).toBe(1);
	});
});

describe("hourly sums", () => {
	it("adds completed and failed across the buckets", () => {
		expect(
			sumHourly([
				{ completed: 3, failed: 1 },
				{ completed: 0, failed: 0 },
				{ completed: 7, failed: 2 },
			]),
		).toEqual({ completed: 10, failed: 3 });
	});

	it("starts the window at the oldest hourly bucket, 23 hours before the current hour", () => {
		expect(hourlyWindowStart("2026-10-13T12:34:56.000Z")).toBe(
			"2026-10-12T13:00:00.000Z",
		);
	});
});
