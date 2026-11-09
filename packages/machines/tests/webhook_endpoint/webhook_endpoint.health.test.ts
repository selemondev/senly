import { describe, expect, it } from "vitest";

import type { WebhookEndpointHealthFields } from "../../src/webhook_endpoint/webhook_endpoint.health.js";
import { webhookEndpointHealth } from "../../src/webhook_endpoint/webhook_endpoint.health.js";

const NOW = new Date("2026-11-09T12:00:00Z");
const EARLIER = new Date("2026-11-09T11:00:00Z");
const LATER = new Date("2026-11-09T13:00:00Z");

const healthy: WebhookEndpointHealthFields = {
	deleted: false,
	isActive: true,
	disabledReason: null,
	failingSince: null,
	throttledUntil: null,
};

describe("webhookEndpointHealth", () => {
	it("reports an active endpoint with no failures or throttle as healthy", () => {
		expect(webhookEndpointHealth(healthy, NOW)).toEqual({ status: "healthy" });
	});

	it("reports an active endpoint with failing_since as failing", () => {
		expect(
			webhookEndpointHealth({ ...healthy, failingSince: EARLIER }, NOW),
		).toEqual({ status: "failing", since: EARLIER });
	});

	it("reports a throttle that ends after now as throttled, ahead of failing", () => {
		expect(
			webhookEndpointHealth(
				{ ...healthy, failingSince: EARLIER, throttledUntil: LATER },
				NOW,
			),
		).toEqual({ status: "throttled", until: LATER });
	});

	it("ignores a throttle that already ended", () => {
		expect(
			webhookEndpointHealth({ ...healthy, throttledUntil: EARLIER }, NOW),
		).toEqual({ status: "healthy" });
		expect(
			webhookEndpointHealth({ ...healthy, throttledUntil: NOW }, NOW),
		).toEqual({ status: "healthy" });
	});

	it("reports an inactive endpoint as disabled with its reason, ahead of throttle and failures", () => {
		expect(
			webhookEndpointHealth(
				{
					...healthy,
					isActive: false,
					disabledReason: "failing",
					failingSince: EARLIER,
					throttledUntil: LATER,
				},
				NOW,
			),
		).toEqual({ status: "disabled", reason: "failing" });
		expect(webhookEndpointHealth({ ...healthy, isActive: false }, NOW)).toEqual(
			{ status: "disabled", reason: null },
		);
	});

	it("reports a deleted endpoint as deleted, ahead of everything else", () => {
		expect(
			webhookEndpointHealth(
				{ ...healthy, deleted: true, isActive: false, disabledReason: "gone" },
				NOW,
			),
		).toEqual({ status: "deleted" });
	});
});
