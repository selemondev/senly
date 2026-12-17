import { describe, expect, it } from "vitest";

import { buildHandshake } from "../src/server/handshake";
import { billingTimeZoneOf } from "../src/server/lanes";
import type { StudioInstance } from "../src/server/lanes";

const instanceWith = (billingTimeZone: string | undefined): StudioInstance => ({
	options: { billingTimeZone },
});

describe("billingTimeZoneOf", () => {
	it("returns the configured zone", () => {
		expect(billingTimeZoneOf(instanceWith("America/New_York"))).toBe(
			"America/New_York",
		);
	});

	it("returns the canonical name of a case-variant zone", () => {
		expect(billingTimeZoneOf(instanceWith("europe/london"))).toBe(
			"Europe/London",
		);
	});

	it("falls back to Africa/Nairobi when no zone is configured", () => {
		expect(billingTimeZoneOf(instanceWith(undefined))).toBe("Africa/Nairobi");
	});

	it("falls back to Africa/Nairobi when the configured zone is not a time zone", () => {
		expect(billingTimeZoneOf(instanceWith("Nowhere/Land"))).toBe(
			"Africa/Nairobi",
		);
		expect(billingTimeZoneOf(instanceWith(""))).toBe("Africa/Nairobi");
	});
});

describe("handshake billing zone", () => {
	it("reports the zone the app resolved", () => {
		const handshake = buildHandshake({
			connectorVersion: "0.0.0",
			apiVersion: "2026-11-26",
			appName: "zone-test",
			nodeEnv: "development",
			readOnly: false,
			testClocks: true,
			billingTimeZone: billingTimeZoneOf(instanceWith("America/New_York")),
		});

		expect(handshake.billingTimeZone).toBe("America/New_York");
	});
});
