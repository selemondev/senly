import { beforeEach, describe, expect, it, vi } from "vitest";
import { SenlyError } from "../src/index.js";

const providerMocks = vi.hoisted(() => ({
	resendSend: vi.fn(),
	sendgridKeys: [] as string[],
}));

vi.mock("@sendgrid/mail", () => {
	class MailService {
		private apiKey = "";

		setApiKey(apiKey: string) {
			this.apiKey = apiKey;
		}

		async send() {
			providerMocks.sendgridKeys.push(this.apiKey);
			return [{ headers: {} }, {}];
		}
	}

	return { default: new MailService() };
});

vi.mock("resend", () => ({
	Resend: class {
		emails = { send: providerMocks.resendSend };
	},
}));

import { awsSesAdapter } from "../src/aws-ses-adapter/index.js";
import { resendAdapter } from "../src/resend-adapter/index.js";
import { sendgridAdapter } from "../src/sendgrid-adapter/index.js";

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
		});
		const second = sendgridAdapter({
			from: "second@example.test",
			apiKey: "second",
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

	it("preserves Resend errors and classifies transient failures", async () => {
		providerMocks.resendSend.mockResolvedValueOnce({
			data: null,
			error: {
				message: "Rate limit exceeded",
				name: "rate_limit_exceeded",
				statusCode: 429,
			},
		});
		const adapter = resendAdapter({
			from: "billing@example.test",
			apiKey: "re_test",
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
		});
		const adapter = resendAdapter({
			from: "billing@example.test",
			apiKey: "re_test",
		});

		await expect(adapter.send(message)).rejects.toMatchObject({
			message: "Invalid recipient",
			provider: "resend",
			retryable: false,
		});
	});
});
