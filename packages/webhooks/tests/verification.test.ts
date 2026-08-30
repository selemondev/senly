import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	STANDARD_HEADERS,
	sign,
	verify,
	verifyWebhookFromRequest,
	WebhookVerificationError,
} from "../src/index.js";

const secret = "whsec_c2VjcmV0";
const timestamp = 1_725_000_000;
const body = JSON.stringify({
	type: "payment.succeeded",
	data: { id: "pi_123" },
});

const signedHeaders = (
	overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> => ({
	[STANDARD_HEADERS.ID]: "whd_123",
	[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
	[STANDARD_HEADERS.SIGNATURE]: sign("whd_123", timestamp, body, secret),
	...overrides,
});

const expectVerificationError = (
	callback: () => void,
	code: WebhookVerificationError["code"],
) => {
	try {
		callback();
	} catch (error) {
		expect(error).toBeInstanceOf(WebhookVerificationError);
		expect(error).toMatchObject({ code });
		return;
	}

	throw new Error(`Expected webhook verification to fail with ${code}`);
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(timestamp * 1000);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("verify", () => {
	it("accepts a valid signature", () => {
		expect(() => verify(body, signedHeaders(), secret)).not.toThrow();
	});

	it("accepts any matching v1 signature during secret rotation", () => {
		const validSignature = sign("whd_123", timestamp, body, secret);
		const headers = signedHeaders({
			[STANDARD_HEADERS.SIGNATURE]: `v1,aW52YWxpZA== ${validSignature}`,
		});

		expect(() => verify(body, headers, secret)).not.toThrow();
	});

	it("rejects missing signature headers", () => {
		expectVerificationError(
			() =>
				verify(
					body,
					signedHeaders({ [STANDARD_HEADERS.ID]: undefined }),
					secret,
				),
			"MISSING_HEADERS",
		);
	});

	it("rejects malformed timestamps", () => {
		expectVerificationError(
			() =>
				verify(
					body,
					signedHeaders({ [STANDARD_HEADERS.TIMESTAMP]: "not-a-number" }),
					secret,
				),
			"INVALID_TIMESTAMP",
		);
	});

	it("rejects timestamps outside the tolerance window", () => {
		expectVerificationError(
			() =>
				verify(
					body,
					signedHeaders({
						[STANDARD_HEADERS.TIMESTAMP]: String(timestamp - 301),
					}),
					secret,
					300,
				),
			"TIMESTAMP_TOO_OLD",
		);
		expectVerificationError(
			() =>
				verify(
					body,
					signedHeaders({
						[STANDARD_HEADERS.TIMESTAMP]: String(timestamp + 301),
					}),
					secret,
					300,
				),
			"TIMESTAMP_TOO_NEW",
		);
	});

	it("rejects signatures for a different body", () => {
		expectVerificationError(
			() => verify(`${body} `, signedHeaders(), secret),
			"SIGNATURE_MISMATCH",
		);
	});
});

describe("verifyWebhookFromRequest", () => {
	it("returns the parsed event and leaves the original request body readable", async () => {
		const request = new Request("https://receiver.example/webhooks", {
			method: "POST",
			headers: signedHeaders() as Record<string, string>,
			body,
		});

		const result = await verifyWebhookFromRequest<{
			type: string;
			data: { id: string };
		}>(request, { secret });

		expect(result).toMatchObject({
			ok: true,
			body,
			event: { type: "payment.succeeded", data: { id: "pi_123" } },
			id: "whd_123",
			timestamp,
		});
		expect(request.bodyUsed).toBe(false);
		expect(await request.text()).toBe(body);
	});

	it("returns verification failures without throwing", async () => {
		const result = await verifyWebhookFromRequest(
			new Request("https://receiver.example/webhooks", {
				method: "POST",
				headers: {
					...(signedHeaders() as Record<string, string>),
					[STANDARD_HEADERS.SIGNATURE]: "v1,aW52YWxpZA==",
				},
				body,
			}),
			{ secret },
		);

		expect(result).toMatchObject({
			ok: false,
			error: { code: "SIGNATURE_MISMATCH" },
		});
	});

	it("returns JSON parsing failures after successful verification", async () => {
		const invalidBody = "not-json";
		const headers = signedHeaders({
			[STANDARD_HEADERS.SIGNATURE]: sign(
				"whd_123",
				timestamp,
				invalidBody,
				secret,
			),
		});
		const result = await verifyWebhookFromRequest(
			new Request("https://receiver.example/webhooks", {
				method: "POST",
				headers: headers as Record<string, string>,
				body: invalidBody,
			}),
			{ secret },
		);

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toBeInstanceOf(SyntaxError);
	});
});
