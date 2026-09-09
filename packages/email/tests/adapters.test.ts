import { describe, expect, it } from "vitest";

import { awsSesAdapter } from "../src/aws-ses-adapter/index.js";
import { inboundAdapter } from "../src/inbound-adapter/index.js";
import { mailerSendAdapter } from "../src/mailersend-adapter/index.js";
import { nodemailerAdapter } from "../src/nodemailer-adapter/index.js";
import { postmarkAdapter } from "../src/postmark-adapter/index.js";
import { resendAdapter } from "../src/resend-adapter/index.js";
import { sendgridAdapter } from "../src/sendgrid-adapter/index.js";

const baseOptions = {
	from: "Billing <billing@example.test>",
	replyTo: "support@example.test",
};

describe("email provider adapters", () => {
	it("constructs each adapter without requiring unused brand metadata", () => {
		const adapters = [
			awsSesAdapter({ ...baseOptions, region: "us-east-1" }),
			inboundAdapter({ ...baseOptions, apiKey: "inbound_test" }),
			mailerSendAdapter({ ...baseOptions, apiKey: "mailersend_test" }),
			nodemailerAdapter({
				...baseOptions,
				host: "smtp.example.test",
				port: 587,
				auth: { user: "user", pass: "password" },
			}),
			postmarkAdapter({ ...baseOptions, serverToken: "postmark_test" }),
			resendAdapter({ ...baseOptions, apiKey: "re_test" }),
			sendgridAdapter({
				...baseOptions,
				apiKey: `SG.${"a".repeat(22)}.${"b".repeat(43)}`,
			}),
		];

		for (const adapter of adapters) {
			expect(adapter.send).toBeTypeOf("function");
		}
	});
});
