import { createHmac, timingSafeEqual } from "node:crypto";

import {
	defineCallback,
	defineErrorCodes,
	defineProviderLog,
	type CallbackHandlers,
} from "@senlys/provider";

const errors = defineErrorCodes({
	DEMO_INVALID_EVENT:
		"Expected an event ID and a payment reference separated by a colon.",
});

export const routes = {
	webhook: defineCallback({ type: "event", method: "POST", path: "/webhook" }),
};

export function webhooks(secret: string): CallbackHandlers<typeof routes> {
	return {
		webhook: {
			verify({ body, headers }) {
				const signature = headers.get("x-demo-signature");
				if (!signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
				const expected = createHmac("sha256", secret).update(body).digest();
				return timingSafeEqual(expected, Buffer.from(signature, "hex"));
			},
			handle({ body }) {
				const text = new TextDecoder().decode(body);
				const match = /^([\w-]+):([\w-]+)$/.exec(text);
				if (!match?.[1] || !match[2]) {
					const error = errors.DEMO_INVALID_EVENT;
					defineProviderLog({
						action: "demo.webhook.handle",
						provider: { provider: "demo", callbackType: "webhook" },
						outcome: "ignored",
						error,
					}).warn(error.message);
					return {
						response: new Response(null, { status: 400 }),
						eventId: null,
						facts: [],
					};
				}
				return {
					response: new Response(null, { status: 204 }),
					eventId: match[1],
					facts: [{ type: "attempt_hint", providerReference: match[2] }],
				};
			},
		},
	};
}
