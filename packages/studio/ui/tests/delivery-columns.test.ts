import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { CountCell, EmptyCell } from "../src/components/cells";
import {
	deliveryColumns,
	responseCodeTone,
} from "../src/components/delivery-columns";

type DeliveryLinkState = { from: string };

const expectElement = <Props extends object = object>(
	node: ReactNode,
): ReactElement<Props> => {
	if (!isValidElement<Props>(node)) {
		throw new Error("expected a React element");
	}
	return node;
};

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
	it("leads with the time, drops the column that equals the page's scope and keeps a P1 primary link", () => {
		expect(deliveryColumns("all").map((c) => c.id)).toEqual([
			"created",
			"status",
			"code",
			"event",
			"endpoint",
			"attempts",
			"duration",
			"next-retry",
			"event-id",
			"id",
		]);
		expect(deliveryColumns("endpoint").map((c) => c.id)).not.toContain(
			"endpoint",
		);
		const event = deliveryColumns("event");
		expect(event.map((c) => c.id)).not.toContain("event");
		expect(event[0]?.id).toBe("created");
		const endpoint = event.find((c) => c.id === "endpoint");
		expect(endpoint?.priority).toBe(1);
	});

	it("shows the next retry time only while retrying, so a delivered row never repeats a timestamp", () => {
		const nextRetry = deliveryColumns("all").find((c) => c.id === "next-retry");
		expect(nextRetry?.header).toBe("Next retry");
		const retrying = expectElement<{ iso?: string }>(
			nextRetry?.cell({
				...ROW,
				status: "RETRYING",
				nextRetryAt: "2026-01-05T09:03:00.000Z",
			}),
		);
		expect(retrying.props.iso).toBe("2026-01-05T09:03:00.000Z");
		const delivered = expectElement(
			nextRetry?.cell({
				...ROW,
				status: "SUCCEEDED",
				statusCode: 200,
				deliveredAt: "2026-01-05T09:00:00.000Z",
			}),
		);
		expect(delivered.type).toBe(EmptyCell);
	});

	it("hides Endpoint before Attempts on the all-deliveries list, so P1 and P2 fit a 1024 window", () => {
		const priority = (id: string): number | undefined =>
			deliveryColumns("all").find((c) => c.id === id)?.priority;
		expect(priority("endpoint")).toBe(3);
		expect(priority("attempts")).toBe(2);
	});

	it("keeps the time, the label and the status at P1 in every scope, so a phone fits", () => {
		const p1 = (scope: "all" | "endpoint" | "event"): string[] =>
			deliveryColumns(scope)
				.filter((c) => c.priority === 1)
				.map((c) => c.id);
		expect(p1("all")).toEqual(["created", "status", "event"]);
		expect(p1("endpoint")).toEqual(["created", "status", "event"]);
		expect(p1("event")).toEqual(["created", "status", "endpoint"]);
	});

	it("shows the response code as a plain number, a dash when no response came back", () => {
		const code = deliveryColumns("all").find((c) => c.id === "code");
		expect(code?.kind).toBe("count");
		const shown = expectElement<{ value: number | null }>(code?.cell(ROW));
		expect(shown.type).toBe(CountCell);
		expect(shown.props.value).toBe(502);
		const none = expectElement<{ value: number | null }>(
			code?.cell({ ...ROW, statusCode: null }),
		);
		expect(none.props.value).toBeNull();
	});

	it("marks a delivery link as opened from the list only on the Deliveries list", () => {
		const linkState = (
			scope: "all" | "endpoint" | "event",
		): DeliveryLinkState | undefined => {
			const link = scope === "event" ? "endpoint" : "event";
			const cell = expectElement<{ state?: DeliveryLinkState }>(
				deliveryColumns(scope)
					.find((c) => c.id === link)
					?.cell(ROW),
			);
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
