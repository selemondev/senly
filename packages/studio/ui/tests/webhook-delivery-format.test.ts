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

	it("explains a refused connection in plain words", () => {
		expect(
			deliveryFailure({
				...base,
				error: "connect ECONNREFUSED 127.0.0.1:3000",
			}),
		).toEqual({
			title: "The delivery failed",
			reason:
				"Connection refused: nothing is listening at a.test. Start the server or fix the URL.",
		});
	});

	it("explains unknown hosts, timeouts and an unreached server", () => {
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

	it("explains HTTP answers by status code", () => {
		expect(deliveryFailure({ ...base, statusCode: 401 })?.reason).toContain(
			"signature verification",
		);
		expect(deliveryFailure({ ...base, statusCode: 404 })?.reason).toContain(
			"does not exist",
		);
		expect(deliveryFailure({ ...base, statusCode: 429 })?.reason).toContain(
			"rate limiting",
		);
		expect(deliveryFailure({ ...base, statusCode: 503 })?.reason).toContain(
			"server error",
		);
		expect(deliveryFailure({ ...base, statusCode: 302 })?.reason).toContain(
			"2xx",
		);
	});

	it("titles a retrying delivery as a failed attempt and falls back to the stored error", () => {
		expect(
			deliveryFailure({ ...base, status: "RETRYING", error: "boom" }),
		).toEqual({
			title: "The last attempt failed",
			reason: "boom",
		});
		expect(deliveryFailure(base)?.reason).toBe(
			"No error message was recorded.",
		);
	});
});
