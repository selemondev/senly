import { describe, expect, it } from "vitest";

import { offsetLabel } from "../src/routes/test-clocks/offset";
import { endpointUrlHint } from "../src/routes/webhooks/hints";

const endpoint = (
	url: string,
	status: "FAILED" | "SUCCEEDED" | null = null,
) => ({
	url,
	lastDelivery:
		status === null
			? null
			: { id: "whd_1", status, statusCode: null, at: "2026-01-01T00:00:00Z" },
});

describe("endpointUrlHint", () => {
	it("flags local addresses", () => {
		expect(endpointUrlHint(endpoint("https://localhost:3000/hook"))).toMatch(
			/^Local address/,
		);
		expect(endpointUrlHint(endpoint("https://192.168.1.4/hook"))).toMatch(
			/^Local address/,
		);
		expect(endpointUrlHint(endpoint("https://api.local/hook"))).toMatch(
			/^Local address/,
		);
	});

	it("flags a tunnel and warns when its last delivery failed", () => {
		const url = "https://abc.ngrok-free.app/hook";
		expect(endpointUrlHint(endpoint(url, "SUCCEEDED"))).toBe("Tunnel address");
		expect(endpointUrlHint(endpoint(url, "FAILED"))).toMatch(
			/tunnel may have expired/,
		);
	});

	it("says nothing about a public host", () => {
		expect(endpointUrlHint(endpoint("https://hooks.example.com/x"))).toBeNull();
	});
});

describe("offsetLabel", () => {
	const now = Date.parse("2026-01-01T00:00:00Z");

	it("writes the distance in the largest whole unit with a sign", () => {
		expect(offsetLabel("2026-02-04T00:00:00Z", now)).toBe("+34 days");
		expect(offsetLabel("2026-01-02T03:00:00Z", now)).toBe("+1 day");
		expect(offsetLabel("2026-01-01T05:00:00Z", now)).toBe("+5 hours");
		expect(offsetLabel("2025-12-30T00:00:00Z", now)).toBe("-2 days");
	});

	it("says none when the clock is within a minute of now", () => {
		expect(offsetLabel("2026-01-01T00:00:30Z", now)).toBe("None");
	});
});
