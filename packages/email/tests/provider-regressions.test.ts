import { beforeEach, describe, expect, it, vi } from "vitest";

import { awsSesAdapter } from "../src/aws-ses-adapter/index.js";
import { SenlyError } from "../src/index.js";
import { resendAdapter } from "../src/resend-adapter/index.js";
import type { ResendClient } from "../src/resend-adapter/index.js";
import { sendgridAdapter } from "../src/sendgrid-adapter/index.js";
import type { SendGridClient } from "../src/sendgrid-adapter/index.js";

const providerMocks = vi.hoisted(() => {
	const sendgridKeys: string[] = [];
	return {
		resendSend: vi.fn<ResendClient["emails"]["send"]>(),
		sendgridKeys,
	};
});

const createSendGridClient = (): SendGridClient => {
	let apiKey = "";
	return {
		setApiKey(key: string) {
			apiKey = key;
		},
		async send() {
			providerMocks.sendgridKeys.push(apiKey);
			return [{ statusCode: 202, body: {}, headers: {} }, {}];
		},
	};
};

const createResendClient = (): ResendClient => ({
	emails: { send: providerMocks.resendSend },
});

const message = {
	to: "customer@example.test",
	subject: "Receipt",
	html: "<p>Receipt</p>",
	text: "Receipt",
} as const;

beforeEach(() => {
	providerMocks.resendSend.mockReset();
	providerMocks.sendgridKeys.length = 0;
});

describe("provider adapter regressions", () => {
	it("keeps SendGrid credentials isolated per adapter", async () => {
		const first = sendgridAdapter({
			from: "first@example.test",
			apiKey: "first",
			client: createSendGridClient(),
		});
		const second = sendgridAdapter({
			from: "second@example.test",
			apiKey: "second",
			client: createSendGridClient(),
		});

		await first.send(message);
		await second.send(message);

		expect(providerMocks.sendgridKeys).toEqual(["first", "second"]);
	});

	it("rejects incomplete explicit SES credentials during construction", () => {
		expect(() =>
			awsSesAdapter({
				from: "billing@example.test",
				region: "us-east-1",
				credentials: { accessKeyId: "", secretAccessKey: "secret" },
			}),
		).toThrow(SenlyError);
	});

	it("distinguishes a lost acknowledgement from a rejected send", async () => {
		const adapter = sendgridAdapter({
			from: "billing@example.test",
			apiKey: "SG.test",
			client: {
				...createSendGridClient(),
				async send() {
					throw new Error("connection dropped after write");
				},
			},
		});
		await expect(adapter.send(message)).rejects.toMatchObject({
			provider: "sendgrid",
			retryable: true,
			deliveryUnknown: true,
		});
	});

	it("preserves Resend errors and classifies transient failures", async () => {
		providerMocks.resendSend.mockResolvedValueOnce({
			data: null,
			error: {
				message: "Rate limit exceeded",
				name: "rate_limit_exceeded",
				statusCode: 429,
			},
			headers: null,
		});
		const adapter = resendAdapter({
			from: "billing@example.test",
			apiKey: "re_test",
			client: createResendClient(),
		});

		await expect(adapter.send(message)).rejects.toMatchObject({
			message: "Rate limit exceeded",
			provider: "resend",
			retryable: true,
		});
	});

	it("marks permanent Resend validation failures as non-retryable", async () => {
		providerMocks.resendSend.mockResolvedValueOnce({
			data: null,
			error: {
				message: "Invalid recipient",
				name: "validation_error",
				statusCode: 422,
			},
			headers: null,
		});
		const adapter = resendAdapter({
			from: "billing@example.test",
			apiKey: "re_test",
			client: createResendClient(),
		});

		await expect(adapter.send(message)).rejects.toMatchObject({
			message: "Invalid recipient",
			provider: "resend",
			retryable: false,
		});
	});
});
