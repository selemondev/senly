import { describe, expect, it } from "vitest";

import { reportRelayNotice } from "@/core/plugins/tunnel/notices";

const arrivedAt = Date.parse("2026-11-13T09:15:02.000Z");

describe("reportRelayNotice", () => {
	it("reports a replayed callback with the time it first arrived", () => {
		const report = reportRelayNotice({
			event: "callback.replayed",
			arrivedAt,
			path: "/api/senly/payment_intents/callback",
			method: "POST",
			ip: "196.201.214.200",
			kind: "stk",
		});

		expect(report).toEqual({
			type: "tunnel.callback_replayed",
			level: "info",
			message:
				"Replayed callback /api/senly/payment_intents/callback that first arrived at 2026-11-13T09:15:02.000Z.",
			timestamp: undefined,
			data: {
				arrivedAt: "2026-11-13T09:15:02.000Z",
				path: "/api/senly/payment_intents/callback",
				method: "POST",
				ip: "196.201.214.200",
				kind: "stk",
			},
		});
	});

	it("reports a refused callback as a warning with the source IP and path", () => {
		const report = reportRelayNotice({
			event: "callback.refused",
			arrivedAt,
			path: "/cb",
			ip: "203.0.113.5",
		});

		expect(report.level).toBe("warn");
		expect(report.type).toBe("tunnel.callback_refused");
		expect(report.timestamp).toBe(arrivedAt);
		expect(report.message).toBe(
			"Refused callback /cb from 203.0.113.5 at 2026-11-13T09:15:02.000Z. This callback does not allow that source IP.",
		);
	});

	it("reports an expired callback as a warning", () => {
		const report = reportRelayNotice({
			event: "callback.expired",
			arrivedAt,
			path: "/cb",
		});

		expect(report.level).toBe("warn");
		expect(report.message).toBe(
			"Dropped callback /cb that arrived at 2026-11-13T09:15:02.000Z. It was older than 7 days.",
		);
	});

	it("reports a callback dropped from a full queue as a warning", () => {
		const report = reportRelayNotice({
			event: "callback.dropped",
			arrivedAt,
			path: "/cb",
		});

		expect(report.level).toBe("warn");
		expect(report.type).toBe("tunnel.callback_dropped");
		expect(report.message).toBe(
			"Refused callback /cb at 2026-11-13T09:15:02.000Z with HTTP 503. The queue was full.",
		);
	});

	it("reports a queued callback and a page request that arrived while the app was down", () => {
		expect(
			reportRelayNotice({ event: "callback.queued", arrivedAt, path: "/cb" })
				.message,
		).toBe(
			"Queued callback /cb that arrived at 2026-11-13T09:15:02.000Z while the app was not running. It will replay when the app connects.",
		);
		expect(
			reportRelayNotice({
				event: "page.while_down",
				arrivedAt,
				path: "/pay",
				method: "GET",
			}).message,
		).toBe(
			"GET /pay arrived at 2026-11-13T09:15:02.000Z while the app was not running.",
		);
	});
});
