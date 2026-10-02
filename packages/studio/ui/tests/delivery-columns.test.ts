import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import {
	deliveryColumns,
	deliveryWhen,
	responseCodeTone,
} from "../src/components/delivery-columns";

describe("deliveryWhen", () => {
	it("shows the retry time while retrying and the success time once delivered", () => {
		expect(
			deliveryWhen({
				status: "RETRYING",
				nextRetryAt: "2026-01-05T09:03:00.000Z",
				deliveredAt: null,
			}),
		).toEqual({ kind: "retry", at: "2026-01-05T09:03:00.000Z" });
		expect(
			deliveryWhen({
				status: "SUCCEEDED",
				nextRetryAt: null,
				deliveredAt: "2026-01-05T09:00:00.000Z",
			}),
		).toEqual({ kind: "delivered", at: "2026-01-05T09:00:00.000Z" });
		expect(
			deliveryWhen({ status: "FAILED", nextRetryAt: null, deliveredAt: null }),
		).toBeNull();
	});
});

describe("deliveryColumns", () => {
	it("drops the column that equals the page's scope and keeps a P1 primary link", () => {
		expect(deliveryColumns("all").map((c) => c.id)).toEqual([
			"event",
			"endpoint",
			"status",
			"code",
			"attempts",
			"duration",
			"when",
			"created",
		]);
		expect(deliveryColumns("endpoint").map((c) => c.id)).not.toContain(
			"endpoint",
		);
		const event = deliveryColumns("event");
		expect(event.map((c) => c.id)).not.toContain("event");
		expect(event[0]?.id).toBe("endpoint");
		expect(event[0]?.priority).toBe(1);
	});

	it("hides Endpoint before Attempts on the all-deliveries list, so P1 and P2 fit a 1024 window", () => {
		const priority = (id: string): number | undefined =>
			deliveryColumns("all").find((c) => c.id === id)?.priority;
		expect(priority("endpoint")).toBe(3);
		expect(priority("attempts")).toBe(2);
	});

	it("keeps three columns at P1 in every scope, so a narrow card fits", () => {
		const p1 = (scope: "all" | "endpoint" | "event"): string[] =>
			deliveryColumns(scope)
				.filter((c) => c.priority === 1)
				.map((c) => c.id);
		expect(p1("all")).toEqual(["event", "status", "code"]);
		expect(p1("endpoint")).toEqual(["event", "status", "code"]);
		expect(p1("event")).toEqual(["endpoint", "status", "code"]);
	});

	it("marks a delivery link as opened from the list only on the Deliveries list", () => {
		const row = {
			id: "whd_1",
			endpointId: "we_1",
			eventId: "evt_1",
			eventType: "invoice.paid",
			url: "https://hooks.test/a",
			status: "FAILED",
			attempts: 5,
			statusCode: 502,
			responseTimeMs: 30_000,
			deliveredAt: null,
			nextRetryAt: null,
			trigger: "SYSTEM",
			createdAt: "2026-01-05T09:00:00.000Z",
		} as const;
		// The delivery page's back link walks history back only when it was
		// opened from the Deliveries list; from an event or endpoint page that
		// would land the reader on the wrong page.
		const linkState = (scope: "all" | "endpoint" | "event"): unknown => {
			const cell = deliveryColumns(scope)[0]?.cell(row) as ReactElement<{
				state?: unknown;
			}>;
			return cell.props.state;
		};
		expect(linkState("all")).toEqual({ from: "list" });
		expect(linkState("endpoint")).toBeUndefined();
		expect(linkState("event")).toBeUndefined();
	});
});

describe("responseCodeTone", () => {
	it("tones a 2xx positive, a 4xx/5xx negative and anything else neutral", () => {
		expect(responseCodeTone(204)).toBe("positive");
		expect(responseCodeTone(502)).toBe("negative");
		expect(responseCodeTone(301)).toBe("neutral");
		expect(responseCodeTone(null)).toBe("neutral");
	});
});
