import { describe, expect, it } from "vitest";

import {
	activityEmptyText,
	activityFilterOptions,
	callbackActivityRow,
	deliveryActivityRow,
	eventActivityRow,
	filterActivity,
	mergeActivity,
} from "../src/lib/detail-activity";
import type { ActivityRow } from "../src/lib/detail-activity";

const row = (overrides: Partial<ActivityRow> & Pick<ActivityRow, "id">) =>
	({
		kind: "timeline",
		at: "2026-03-03T10:00:00.000Z",
		title: "Row",
		...overrides,
	}) satisfies ActivityRow;

describe("mergeActivity", () => {
	it("orders rows newest first and breaks ties by kind order then id", () => {
		const merged = mergeActivity([
			row({ id: "a", at: "2026-03-03T10:00:00.000Z" }),
			row({ id: "b", at: "2026-03-03T12:00:00.000Z", kind: "job" }),
			row({ id: "c", at: "2026-03-03T10:00:00.000Z", kind: "callback" }),
			row({ id: "d", at: "2026-03-03T10:00:00.000Z", kind: "timeline" }),
		]);
		expect(merged.map((entry) => entry.id)).toEqual(["b", "a", "d", "c"]);
	});

	it("drops a second row with the same kind and id but keeps the same id across kinds", () => {
		const merged = mergeActivity([
			row({ id: "x" }),
			row({ id: "x" }),
			row({ id: "x", kind: "event" }),
		]);
		expect(merged.map((entry) => entry.key)).toEqual(["timeline:x", "event:x"]);
	});

	it("returns an empty list for no rows", () => {
		expect(mergeActivity([])).toEqual([]);
	});
});

describe("activityFilterOptions", () => {
	it("offers no filter when one kind or none is present", () => {
		expect(activityFilterOptions(mergeActivity([]))).toEqual([]);
		expect(
			activityFilterOptions(
				mergeActivity([row({ id: "a" }), row({ id: "b" })]),
			),
		).toEqual([]);
	});

	it("lists All plus each present kind with its count in kind order", () => {
		const entries = mergeActivity([
			row({ id: "a", kind: "delivery" }),
			row({ id: "b", kind: "timeline" }),
			row({ id: "c", kind: "timeline" }),
		]);
		expect(activityFilterOptions(entries)).toEqual([
			{ value: "all", label: "All", count: 3 },
			{ value: "timeline", label: "Timeline", count: 2 },
			{ value: "delivery", label: "Webhook deliveries", count: 1 },
		]);
	});
});

describe("filterActivity", () => {
	it("keeps one kind or every row", () => {
		const entries = mergeActivity([
			row({ id: "a", kind: "job" }),
			row({ id: "b", kind: "event" }),
		]);
		expect(filterActivity(entries, "job").map((e) => e.id)).toEqual(["a"]);
		expect(filterActivity(entries, "all")).toHaveLength(2);
	});
});

describe("activityEmptyText", () => {
	it("names the record and the filtered kind", () => {
		expect(activityEmptyText("invoice", "all")).toContain("this invoice");
		expect(activityEmptyText("invoice", "callback")).toBe(
			"No callbacks for this invoice yet.",
		);
	});
});

describe("adapters", () => {
	it("maps an event with failed deliveries to a failed-delivery row", () => {
		expect(
			eventActivityRow({
				id: "evt_1",
				type: "invoice.paid",
				createdAt: "2026-03-03T10:00:00.000Z",
				deliveryCount: 3,
				failedDeliveries: 1,
			}),
		).toMatchObject({
			id: "evt_1",
			kind: "timeline",
			title: "invoice.paid",
			detail: "1 of 3 deliveries failed",
			status: { label: "Delivery failed", tone: "negative" },
			link: { to: "/events/$id", params: { id: "evt_1" } },
		});
	});

	it("maps a delivery to a linked row and a callback to an unlinked row", () => {
		const status = { label: "Failed", tone: "negative" as const };
		expect(
			deliveryActivityRow(
				{
					id: "whd_1",
					eventType: null,
					eventId: "evt_9",
					url: "https://x.test/hook",
					status: "FAILED",
					statusCode: 502,
					createdAt: "2026-03-03T10:00:00.000Z",
				},
				status,
			),
		).toMatchObject({
			kind: "delivery",
			title: "evt_9",
			detail: "502 from https://x.test/hook",
			link: { to: "/webhook-deliveries/$id" },
		});
		expect(
			callbackActivityRow(
				{
					id: "cb_1",
					createdAt: "2026-03-03T10:00:00.000Z",
					providerCode: "1032",
					providerReference: "ws_1",
				},
				"Payment callback",
				status,
			),
		).toMatchObject({
			kind: "callback",
			detail: "Provider code 1032",
			link: null,
		});
	});
});
