import { Buffer } from "node:buffer";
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

afterEach(() => {
	vi.useRealTimers();
});

describe("webhook signing", () => {
	it("decodes prefixed and unprefixed base64 secrets", () => {
		expect(Buffer.from(extractKey(secret)).toString()).toBe("secret");
		expect(Buffer.from(extractKey("c2VjcmV0")).toString()).toBe("secret");
	});

	it("matches the stable HMAC fixture", () => {
		expect(sign("whd_123", timestamp, body, secret)).toBe(
			"v1,ZrBuu2HfhAIAZ1x8aHbUOCcJ99t/S7VKXI7jWpkgvOI=",
		);
	});

	it("creates signature headers from the current Unix timestamp", () => {
		vi.useFakeTimers();
		vi.setSystemTime(timestamp * 1000);

		expect(signPayload("whd_123", body, secret)).toEqual({
			[STANDARD_HEADERS.ID]: "whd_123",
			[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
			[STANDARD_HEADERS.SIGNATURE]:
				"v1,ZrBuu2HfhAIAZ1x8aHbUOCcJ99t/S7VKXI7jWpkgvOI=",
		});
	});

	it("combines signature and Senly delivery metadata", () => {
		vi.useFakeTimers();
		vi.setSystemTime(timestamp * 1000);

		const headers = webhookDeliveryHeaders({
			secret,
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
});
