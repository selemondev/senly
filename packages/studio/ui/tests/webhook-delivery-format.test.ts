import { describe, expect, it } from "vitest";

import {
	deliveryCurl,
	deliveryFailure,
} from "../src/routes/webhook-deliveries/format";

describe("deliveryCurl", () => {
	it("posts the stored headers and body and escapes single quotes", () => {
		expect(
			deliveryCurl({
				url: "https://x.test/hook",
				headers: { "content-type": "application/json", "x-note": "it's" },
				payload: { id: "evt_1" },
			}),
		).toBe(
			[
				"curl -X POST 'https://x.test/hook' \\",
				"  -H 'content-type: application/json' \\",
				"  -H 'x-note: it'\\''s' \\",
				'  --data-raw \'{"id":"evt_1"}\'',
			].join("\n"),
		);
	});
});

describe("deliveryFailure", () => {
	const base = {
		status: "FAILED",
		statusCode: null,
		error: null,
		host: "a.test",
	};

	it("returns nothing for delivered or queued deliveries", () => {
		expect(deliveryFailure({ ...base, status: "SUCCEEDED" })).toBeNull();
		expect(deliveryFailure({ ...base, status: "PENDING" })).toBeNull();
	});

	it("states a refused connection", () => {
		expect(
			deliveryFailure({
				...base,
				error: "connect ECONNREFUSED 127.0.0.1:3000",
			}),
		).toEqual({
			title: "The delivery failed",
			reason: "Connection refused: nothing is listening at a.test",
		});
	});

	it("states unknown hosts, timeouts and an unreached server", () => {
		expect(
			deliveryFailure({ ...base, error: "getaddrinfo ENOTFOUND a.test" })
				?.reason,
		).toContain("could not be found");
		expect(
			deliveryFailure({ ...base, error: "The operation timed out" })?.reason,
		).toContain("did not answer in time");
		expect(
			deliveryFailure({ ...base, error: "fetch failed" })?.reason,
		).toContain("never reached");
	});

	it("states the HTTP status code", () => {
		for (const statusCode of [401, 404, 429, 503, 302]) {
			expect(deliveryFailure({ ...base, statusCode })?.reason).toBe(
				`a.test answered ${String(statusCode)}`,
			);
		}
	});

	it("titles a retrying delivery as a failed attempt and falls back to the stored error", () => {
		expect(
			deliveryFailure({ ...base, status: "RETRYING", error: "boom" }),
		).toEqual({
			title: "The last attempt failed",
			reason: "boom",
		});
		expect(deliveryFailure(base)?.reason).toBe("No error recorded");
	});
});
