import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import {
	deliveryColumns,
	responseCodeTone,
} from "../src/components/delivery-columns";

const ROW = {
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

describe("deliveryColumns", () => {
	it("leads with the ID, drops the column that equals the page's scope and keeps a P1 primary link", () => {
		expect(deliveryColumns("all").map((c) => c.id)).toEqual([
			"id",
			"event",
			"status",
			"code",
			"endpoint",
			"attempts",
			"duration",
			"next-retry",
			"created",
		]);
		expect(deliveryColumns("endpoint").map((c) => c.id)).not.toContain(
			"endpoint",
		);
		const event = deliveryColumns("event");
		expect(event.map((c) => c.id)).not.toContain("event");
		expect(event[0]?.id).toBe("id");
		expect(event[1]?.id).toBe("endpoint");
		expect(event[1]?.priority).toBe(1);
	});

	it("shows the next retry time only while retrying, so a delivered row never repeats a timestamp", () => {
		const nextRetry = deliveryColumns("all").find((c) => c.id === "next-retry");
		expect(nextRetry?.header).toBe("Next retry");
		const retrying = nextRetry?.cell({
			...ROW,
			status: "RETRYING",
			nextRetryAt: "2026-01-05T09:03:00.000Z",
		}) as ReactElement<{ iso?: string; className?: string }>;
		expect(retrying.props.iso).toBe("2026-01-05T09:03:00.000Z");
		const delivered = nextRetry?.cell({
			...ROW,
			status: "SUCCEEDED",
			statusCode: 200,
			deliveredAt: "2026-01-05T09:00:00.000Z",
		}) as ReactElement<{ iso?: string; className?: string }>;
		expect(delivered.props.className).toBe("domain-cell__empty");
	});

	it("hides Endpoint before Attempts on the all-deliveries list, so P1 and P2 fit a 1024 window", () => {
		const priority = (id: string): number | undefined =>
			deliveryColumns("all").find((c) => c.id === id)?.priority;
		expect(priority("endpoint")).toBe(3);
		expect(priority("attempts")).toBe(2);
	});

	it("keeps the ID, the label and the status at P1 in every scope, so a phone fits", () => {
		const p1 = (scope: "all" | "endpoint" | "event"): string[] =>
			deliveryColumns(scope)
				.filter((c) => c.priority === 1)
				.map((c) => c.id);
		expect(p1("all")).toEqual(["id", "event", "status"]);
		expect(p1("endpoint")).toEqual(["id", "event", "status"]);
		expect(p1("event")).toEqual(["id", "endpoint", "status"]);
	});

	it("shows the response code as a plain number, a dash when no response came back", () => {
		const code = deliveryColumns("all").find((c) => c.id === "code");
		expect(code?.kind).toBe("count");
		expect(code?.cell(ROW)).toBe("502");
		const none = code?.cell({ ...ROW, statusCode: null }) as ReactElement<{
			className?: string;
		}>;
		expect(none.props.className).toBe("domain-cell__empty");
	});

	it("marks a delivery link as opened from the list only on the Deliveries list", () => {
		// The back link walks history only from the Deliveries list; elsewhere it would land on the wrong page.
		const linkState = (scope: "all" | "endpoint" | "event"): unknown => {
			const cell = deliveryColumns(scope)[1]?.cell(ROW) as ReactElement<{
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
	it("tones a 2xx positive, a 4xx warning, a 5xx negative and anything else neutral", () => {
		expect(responseCodeTone(204)).toBe("positive");
		expect(responseCodeTone(404)).toBe("warning");
		expect(responseCodeTone(502)).toBe("negative");
		expect(responseCodeTone(301)).toBe("neutral");
		expect(responseCodeTone(null)).toBe("neutral");
	});
});
