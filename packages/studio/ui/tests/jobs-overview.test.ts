import { describe, expect, it } from "vitest";

import {
	backlogState,
	buildAttention,
	hourlyWindowStart,
	queueBacklog,
	sumHourly,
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
		expect(
			backlogState(queue("q", { counts: { waiting: 5, prioritized: 3 } })),
		).toBeUndefined();
	});
});

describe("buildAttention", () => {
	it("is empty for healthy queues", () => {
		expect(buildAttention([queue("senly-payment-process")])).toEqual([]);
	});

	it("flags a queue with backlog and no workers, linking to its waiting runs", () => {
		const [item] = buildAttention([
			queue("senly-payment-process", { workers: 0, counts: { waiting: 4 } }),
		]);
		expect(item).toMatchObject({
			queue: "senly-payment-process",
			tone: "negative",
			state: "waiting",
			text: "Payment has 4 jobs waiting and no workers.",
		});
	});

	it("does not flag zero workers when nothing waits or the worker count is unknown", () => {
		expect(buildAttention([queue("a", { workers: 0 })])).toEqual([]);
		expect(
			buildAttention([queue("b", { workers: null, counts: { waiting: 3 } })]),
		).toEqual([]);
	});

	it("reports a paused queue once, not also as stalled, linking to its paused jobs", () => {
		const items = buildAttention([
			queue("senly-email-delivery", {
				key: "email",
				paused: true,
				workers: 0,
				counts: { paused: 10 },
			}),
		]);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			tone: "warning",
			text: "Email is paused with 10 jobs waiting.",
			state: "paused",
			linkLabel: "Open paused runs",
		});
	});

	it("links a mixed backlog to the queue's runs rather than one state", () => {
		const [item] = buildAttention([
			queue("senly-payment-process", {
				workers: 0,
				counts: { waiting: 5, prioritized: 3 },
			}),
		]);
		expect(item).toMatchObject({
			text: "Payment has 8 jobs waiting and no workers.",
			linkLabel: "Open Payment runs",
		});
		expect(item?.state).toBeUndefined();
	});

	it("orders stalled, then paused, then failing across queues", () => {
		const items = buildAttention([
			queue("f", { key: "invoice", counts: { failed: 1 } }),
			queue("p", { key: "email", paused: true }),
			queue("s", { key: "webhook", workers: 0, counts: { waiting: 2 } }),
		]);
		expect(items.map((item) => item.id)).toEqual([
			"s:workers",
			"p:paused",
			"f:failed",
		]);
		expect(items[2]).toMatchObject({
			state: "failed",
			text: "Invoice has 1 failed job.",
		});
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
