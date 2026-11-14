import { describe, expect, it } from "vitest";

import {
	webhookEndpointListRowSchema,
	webhookEndpointSummarySchema,
} from "../../src/lanes/domain/contract";
import { endpointStatus } from "../src/routes/webhooks/endpoint";

const NOW = new Date("2026-01-05T12:00:00.000Z");

const active = {
	isActive: true,
	disabledReason: null,
	failingSince: null,
	throttledUntil: null,
} as const;

describe("endpointStatus", () => {
	it("shows an active endpoint with no failures as Active", () => {
		expect(endpointStatus(active, "list", NOW)).toEqual({
			label: "Active",
			tone: "positive",
		});
	});

	it("warns about an active endpoint whose deliveries are failing", () => {
		const failing = { ...active, failingSince: "2026-01-04T09:00:00.000Z" };
		expect(endpointStatus(failing, "list", NOW)).toEqual({
			label: "Active · failing",
			tone: "warning",
		});
		expect(endpointStatus(failing, "detail", NOW).label).toMatch(
			/^Active · failing since /,
		);
	});

	it("warns about a throttle that has not ended and ignores one that has", () => {
		expect(
			endpointStatus(
				{ ...active, throttledUntil: "2026-01-05T12:05:00.000Z" },
				"list",
				NOW,
			),
		).toEqual({ label: "Active · throttled", tone: "warning" });
		expect(
			endpointStatus(
				{ ...active, throttledUntil: "2026-01-05T12:05:00.000Z" },
				"detail",
				NOW,
			).label,
		).toMatch(/^Active · throttled until /);
		expect(
			endpointStatus(
				{ ...active, throttledUntil: "2026-01-05T11:55:00.000Z" },
				"list",
				NOW,
			),
		).toEqual({ label: "Active", tone: "positive" });
	});

	it("names the reason a disabled endpoint stopped", () => {
		const disabled = { ...active, isActive: false };
		expect(
			endpointStatus({ ...disabled, disabledReason: "gone" }, "list", NOW),
		).toEqual({ label: "Disabled · 410 Gone", tone: "negative" });
		expect(
			endpointStatus({ ...disabled, disabledReason: "failing" }, "list", NOW),
		).toEqual({ label: "Disabled · failing", tone: "negative" });
		expect(
			endpointStatus({ ...disabled, disabledReason: "manual" }, "list", NOW),
		).toEqual({ label: "Inactive", tone: "neutral" });
	});

	it("keeps throttledUntil on a list row, so the list badge can show a throttle", () => {
		expect(Object.keys(webhookEndpointSummarySchema.shape)).toContain(
			"throttledUntil",
		);
	});

	it("keeps sharedSecret on a list row, so the list can mark instance-secret endpoints", () => {
		expect(Object.keys(webhookEndpointListRowSchema.shape)).toContain(
			"sharedSecret",
		);
	});
});
