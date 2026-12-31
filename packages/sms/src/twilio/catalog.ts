import { defineEnv, env } from "@senly/provider";
import { z } from "zod";

export const accountSid = z.string().regex(/^AC[0-9a-fA-F]{32}$/);
export const messageSid = z.string().regex(/^SM[0-9a-fA-F]{32}$/);
const service = z.string().regex(/^MG[0-9a-fA-F]{32}$/);
const sender = z
	.string()
	.trim()
	.min(1)
	.refine((text) => !text.includes(":"));
const common = {
	validityPeriod: z.int().min(1).max(36000).optional(),
	smartEncoding: z.boolean().optional(),
};

export const options = z.union([
	z.strictObject({
		...common,
		from: sender,
		messagingServiceSid: service.optional(),
	}),
	z.strictObject({
		...common,
		messagingServiceSid: service,
		from: sender.optional(),
	}),
]);

export const config = defineEnv({
	accountSid: env.required("TWILIO_ACCOUNT_SID", {
		accepts: (value) => accountSid.safeParse(value).success,
		errorMessage: "Use the Twilio account SID beginning with AC.",
	}),
	authToken: env.secret("TWILIO_AUTH_TOKEN", {
		accepts: (value) => /^\S+$/.test(value),
		errorMessage: "Set the Twilio account auth token without whitespace.",
	}),
});
