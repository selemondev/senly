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
});

describe("responseCodeTone", () => {
	it("tones a 2xx positive, a 4xx/5xx negative and anything else neutral", () => {
		expect(responseCodeTone(204)).toBe("positive");
		expect(responseCodeTone(502)).toBe("negative");
		expect(responseCodeTone(301)).toBe("neutral");
		expect(responseCodeTone(null)).toBe("neutral");
	});
});
