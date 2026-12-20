import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	WebhookVerificationError,
	STANDARD_HEADERS,
	sign,
	verify,
	verifyWebhookFromRequest,
} from "../src/index.js";

const secret = "whsec_c2VjcmV0";
const timestamp = 1_725_000_000;
const body = JSON.stringify({
	type: "payment.succeeded",
	data: { id: "pi_123" },
});

async function signedHeaders(
	overrides?: Record<string, string>,
): Promise<Record<string, string>>;
async function signedHeaders(
	overrides: Record<string, string | undefined>,
): Promise<Record<string, string | undefined>>;
async function signedHeaders(
	overrides: Record<string, string | undefined> = {},
): Promise<Record<string, string | undefined>> {
	return {
		[STANDARD_HEADERS.ID]: "whd_123",
		[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
		[STANDARD_HEADERS.SIGNATURE]: await sign(
			"whd_123",
			timestamp,
			body,
			secret,
		),
		...overrides,
	};
}

const expectVerificationError = async (
	callback: () => Promise<void>,
	code: WebhookVerificationError["code"],
) => {
	await expect(callback()).rejects.toMatchObject({
		name: "WebhookVerificationError",
		code,
	});
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(timestamp * 1000);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("verify", () => {
	it("accepts a valid signature", async () => {
		const headers = await signedHeaders();
		await expect(verify(body, headers, secret)).resolves.toBeUndefined();
	});

	it("accepts any matching v1 signature during secret rotation", async () => {
		const validSignature = await sign("whd_123", timestamp, body, secret);
		const headers = await signedHeaders({
			[STANDARD_HEADERS.SIGNATURE]: `v1,aW52YWxpZA== ${validSignature}`,
		});

		await expect(verify(body, headers, secret)).resolves.toBeUndefined();
	});

	it("rejects missing signature headers", async () => {
		const headers = await signedHeaders({
			[STANDARD_HEADERS.ID]: undefined,
		});
		await expectVerificationError(
			() => verify(body, headers, secret),
			"MISSING_HEADERS",
		);
	});

	it("rejects dotted webhook-id headers", async () => {
		const headers = await signedHeaders({
			[STANDARD_HEADERS.ID]: "a.1725000000",
		});
		await expectVerificationError(
			() => verify(body, headers, secret),
			"VERIFICATION_FAILED",
		);
	});

	it("rejects malformed timestamps", async () => {
		const headers = await signedHeaders({
			[STANDARD_HEADERS.TIMESTAMP]: "not-a-number",
		});
		await expectVerificationError(
			() => verify(body, headers, secret),
			"INVALID_TIMESTAMP",
		);
	});

	it("rejects timestamps outside the tolerance window", async () => {
		const oldHeaders = await signedHeaders({
			[STANDARD_HEADERS.TIMESTAMP]: String(timestamp - 301),
		});
		await expectVerificationError(
			() => verify(body, oldHeaders, secret, 300),
			"TIMESTAMP_TOO_OLD",
		);

		const futureHeaders = await signedHeaders({
			[STANDARD_HEADERS.TIMESTAMP]: String(timestamp + 301),
		});
		await expectVerificationError(
			() => verify(body, futureHeaders, secret, 300),
			"TIMESTAMP_TOO_NEW",
		);
	});

	it("rejects signatures for a different body", async () => {
		const headers = await signedHeaders();
		await expectVerificationError(
			() => verify(`${body} `, headers, secret),
			"SIGNATURE_MISMATCH",
		);
	});

	it.each([
		["a trailing extra part", (signature: string) => `${signature},junk`],
		["a trailing comma", (signature: string) => `${signature},`],
		[
			"an empty part before the hash",
			(signature: string) => signature.replace("v1,", "v1,,"),
		],
		[
			"whitespace inside the hash",
			(signature: string) => signature.replace("v1,", "v1,\t"),
		],
		["unpadded base64", (signature: string) => signature.replace(/=+$/, "")],
	])("rejects a signature entry with %s", async (_label, mangle) => {
		const validSignature = await sign("whd_123", timestamp, body, secret);
		const headers = await signedHeaders({
			[STANDARD_HEADERS.SIGNATURE]: mangle(validSignature),
		});

		await expectVerificationError(
			() => verify(body, headers, secret),
			"SIGNATURE_MISMATCH",
		);
	});

	it("accepts a valid signature listed after malformed entries", async () => {
		const validSignature = await sign("whd_123", timestamp, body, secret);
		const headers = await signedHeaders({
			[STANDARD_HEADERS.SIGNATURE]: `${validSignature},junk v1a,abc ${validSignature}`,
		});

		await expect(verify(body, headers, secret)).resolves.toBeUndefined();
	});
});

describe("verifyWebhookFromRequest", () => {
	it("returns the parsed event and leaves the original request body readable", async () => {
		const headers = await signedHeaders();
		const request = new Request("https://receiver.example/webhooks", {
			method: "POST",
			headers,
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
		const headers = await signedHeaders({
			[STANDARD_HEADERS.SIGNATURE]: "v1,aW52YWxpZA==",
		});
		const result = await verifyWebhookFromRequest(
			new Request("https://receiver.example/webhooks", {
				method: "POST",
				headers,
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
		const headers = await signedHeaders({
			[STANDARD_HEADERS.SIGNATURE]: await sign(
				"whd_123",
				timestamp,
				invalidBody,
				secret,
			),
		});
		const result = await verifyWebhookFromRequest(
			new Request("https://receiver.example/webhooks", {
				method: "POST",
				headers,
				body: invalidBody,
			}),
			{ secret },
		);

		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toBeInstanceOf(WebhookVerificationError);
			expect(result.error.code).toBe("INVALID_JSON");
		}
	});

	it("returns a typed error when the request body was already consumed", async () => {
		const request = new Request("https://receiver.example/webhooks", {
			method: "POST",
			headers: await signedHeaders(),
			body,
		});
		await request.text();
		const result = await verifyWebhookFromRequest(request, { secret });
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toBeInstanceOf(WebhookVerificationError);
			expect(result.error.code).toBe("BODY_UNREADABLE");
		}
	});

	it("verifies the signature before reporting invalid JSON", async () => {
		const request = new Request("https://receiver.example/webhooks", {
			method: "POST",
			headers: await signedHeaders(),
			body: "not-json",
		});
		expect(await verifyWebhookFromRequest(request, { secret })).toMatchObject({
			ok: false,
			error: { code: "SIGNATURE_MISMATCH" },
		});
	});
});
