import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	STANDARD_HEADERS,
	sign,
	verifyWebhookFromRequest,
	WebhookVerificationError,
} from "../src/index.js";

const secret = "whsec_c2VjcmV0";
const timestamp = 1_725_000_000;
const body = JSON.stringify({ id: "evt_123", type: "invoice.paid" });

const signedRequest = async () =>
	new Request("https://receiver.example/webhooks", {
		method: "POST",
		body,
		headers: {
			[STANDARD_HEADERS.ID]: "whd_123",
			[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
			[STANDARD_HEADERS.SIGNATURE]: await sign(
				"whd_123",
				timestamp,
				body,
				secret,
			),
		},
	});

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(timestamp * 1000);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("verifyWebhookFromRequest with an unusable secret", () => {
	it("an empty secret fails with a WebhookVerificationError, as the docs promise for every failed check", async () => {
		const result = await verifyWebhookFromRequest(await signedRequest(), {
			secret: "",
		});

		expect(result.ok).toBe(false);
		expect(!result.ok && result.error).toBeInstanceOf(WebhookVerificationError);
	});

	it("a secret that is not base64 fails with a WebhookVerificationError, as the docs promise for every failed check", async () => {
		const result = await verifyWebhookFromRequest(await signedRequest(), {
			secret: "whsec_not base64!",
		});

		expect(result.ok).toBe(false);
		expect(!result.ok && result.error).toBeInstanceOf(WebhookVerificationError);
	});
});
