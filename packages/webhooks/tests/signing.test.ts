import { WebHookTrigger } from "@senly/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	extractKey,
	SENLY_HEADERS,
	STANDARD_HEADERS,
	sign,
	signPayload,
	webhookDeliveryHeaders,
} from "../src/index.js";

const secret = "whsec_c2VjcmV0";
const body = JSON.stringify({ type: "payment.succeeded" });
const timestamp = 1_725_000_000;
const textDecoder = new TextDecoder();

afterEach(() => {
	vi.useRealTimers();
});

describe("webhook signing", () => {
	it("decodes prefixed and unprefixed base64 secrets", () => {
		expect(textDecoder.decode(extractKey(secret))).toBe("secret");
		expect(textDecoder.decode(extractKey("c2VjcmV0"))).toBe("secret");
	});

	it("matches the stable HMAC fixture", async () => {
		await expect(sign("whd_123", timestamp, body, secret)).resolves.toBe(
			"v1,ZrBuu2HfhAIAZ1x8aHbUOCcJ99t/S7VKXI7jWpkgvOI=",
		);
	});

	it("creates signature headers from the current Unix timestamp", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(timestamp * 1000);

		await expect(signPayload("whd_123", body, secret)).resolves.toEqual({
			[STANDARD_HEADERS.ID]: "whd_123",
			[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
			[STANDARD_HEADERS.SIGNATURE]:
				"v1,ZrBuu2HfhAIAZ1x8aHbUOCcJ99t/S7VKXI7jWpkgvOI=",
		});
	});

	it("combines signature and Senly delivery metadata", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(timestamp * 1000);

		const headers = await webhookDeliveryHeaders({
			secrets: [secret],
			deliveryId: "whd_123",
			body,
			eventType: "payment.succeeded",
			apiVersion: "2026-08-30",
			trigger: WebHookTrigger.RETRY,
			attempt: 3,
			endpointId: "we_123",
		});

		expect(headers).toMatchObject({
			"Content-Type": "application/json",
			"User-Agent": "Senly-Webhook/whd_123",
			[STANDARD_HEADERS.ID]: "whd_123",
			[SENLY_HEADERS.EVENT_TYPE]: "payment.succeeded",
			[SENLY_HEADERS.API_VERSION]: "2026-08-30",
			[SENLY_HEADERS.TRIGGER]: WebHookTrigger.RETRY,
			[SENLY_HEADERS.ATTEMPT]: "3",
			[SENLY_HEADERS.ENDPOINT_ID]: "we_123",
		});
	});

	it("signs with every secret, space separated, so a receiver can verify with either", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(timestamp * 1000);
		const previous = "whsec_cHJldmlvdXM=";

		const headers = await webhookDeliveryHeaders({
			secrets: [secret, previous],
			deliveryId: "whd_123",
			body,
			eventType: "payment.succeeded",
			apiVersion: "2026-08-30",
			trigger: WebHookTrigger.RETRY,
			attempt: 1,
			endpointId: "we_123",
		});

		expect(headers[STANDARD_HEADERS.SIGNATURE].split(" ")).toEqual([
			await sign("whd_123", timestamp, body, secret),
			await sign("whd_123", timestamp, body, previous),
		]);
	});

	it("refuses to deliver without any secret", async () => {
		await expect(
			webhookDeliveryHeaders({
				secrets: [],
				deliveryId: "whd_123",
				body,
				eventType: "payment.succeeded",
				apiVersion: "2026-08-30",
				trigger: WebHookTrigger.RETRY,
				attempt: 1,
				endpointId: "we_123",
			}),
		).rejects.toThrow("at least one signing secret");
	});

	it("rejects empty or dotted message ids to prevent signing-input collisions", async () => {
		for (const badId of ["", "a.1725000000", "whd.123"]) {
			await expect(sign(badId, timestamp, body, secret)).rejects.toMatchObject({
				name: "WebhookVerificationError",
				code: "VERIFICATION_FAILED",
			});
		}
	});
});
