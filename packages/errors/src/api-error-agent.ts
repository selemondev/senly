import type { AgentGuidance, ErrorGuidance } from "./types";

const waitAgent = (waitSeconds: number): AgentGuidance => ({
	retry: "after_wait",
	wait_seconds: waitSeconds,
	needs_customer: false,
	instruction: `Wait ${waitSeconds} ${waitSeconds === 1 ? "second" : "seconds"}, then send the same request again.`,
});

/** The guidance for an HTTP 429 `RATE_LIMIT_EXCEEDED` that lifts after `waitSeconds`. */
export const rateLimitGuidance = (waitSeconds: number): ErrorGuidance => ({
	action:
		"Send fewer requests per minute, and wait the Retry-After seconds before the next one.",
	agent: waitAgent(waitSeconds),
});

/** The guidance for an HTTP 429 `PAYMENT_PROMPT_LIMIT_EXCEEDED` that lifts after `waitSeconds`. */
export const paymentPromptLimitGuidance = (
	waitSeconds: number,
): ErrorGuidance => ({
	action:
		"Hold further payment prompts for this phone and payment link until the Retry-After seconds pass.",
	agent: waitAgent(waitSeconds),
});

const unavailableAgent: AgentGuidance = {
	retry: "after_wait",
	wait_seconds: 30,
	needs_customer: false,
	instruction:
		"Wait 30 seconds, then send the same request again with the same Idempotency-Key.",
};

const newIdempotencyKey: ErrorGuidance = {
	action: "Send the request again with a new Idempotency-Key.",
	agent: {
		retry: "none",
		needs_customer: false,
		instruction: "Send the request again with a new Idempotency-Key header.",
	},
};

const refusal = (action: string, instruction: string): ErrorGuidance => ({
	action,
	agent: { retry: "none", needs_customer: false, instruction },
});

/** The action and agent block for HTTP API error codes that have a next step. */
export const API_ERROR_GUIDANCE: Readonly<Record<string, ErrorGuidance>> = {
	RATE_LIMIT_EXCEEDED: rateLimitGuidance(60),
	SERVICE_UNAVAILABLE: {
		action:
			"Retry the request after a short wait with the same Idempotency-Key; if it keeps failing, check that Redis and the payment queues are running.",
		agent: unavailableAgent,
	},
	DATABASE_UNAVAILABLE: {
		action:
			"Retry the request after a short wait with the same Idempotency-Key; if it keeps failing, check the database connection.",
		agent: unavailableAgent,
	},
	INTERNAL_SERVER_ERROR: refusal(
		"Find the request_id in the server log and fix the error recorded there.",
		"Do not repeat the request; report its request_id to the app's engineers.",
	),
	VALIDATION_ERROR: refusal(
		"Correct the field named in param, and every field listed in errors, before sending the request again.",
		"Do not repeat the request as sent; correct the value named in param, then send it again.",
	),
	INVALID_JSON: refusal(
		"Send the request body as valid JSON with the Content-Type application/json.",
		"Do not resend this body; send a valid JSON body instead.",
	),
	REQUEST_BODY_TOO_LARGE: refusal(
		"Keep request bodies under 1 MB, and upload files through POST /benefits/:id/files.",
		"Do not resend this body; send a body under 1 MB, or upload files through POST /benefits/:id/files.",
	),
	STARTUP_FAILED: refusal(
		"Read the startup error in the server log, fix the configuration it names, then restart the server.",
		"Do not retry; read the server log for the startup error, fix the configuration it names, then restart the server.",
	),
	IDEMPOTENCY_KEY_REQUIRED: refusal(
		"Send an Idempotency-Key header with this request.",
		"Send the request again with an Idempotency-Key header.",
	),
	IDEMPOTENCY_KEY_REUSE: refusal(
		"Generate a new Idempotency-Key for each distinct request.",
		"Send this request with a new Idempotency-Key header; the old key belongs to a different request.",
	),
	IDEMPOTENCY_IN_PROGRESS: {
		action:
			"Wait for the first request with this Idempotency-Key to finish before sending it again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 5,
			needs_customer: false,
			instruction:
				"Wait 5 seconds, then send the same request with the same Idempotency-Key.",
		},
	},
	IDEMPOTENCY_REQUEST_FAILED: newIdempotencyKey,
	IDEMPOTENCY_RECORD_EXPIRED: newIdempotencyKey,
	PAYMENT_INTENT_ALREADY_PROCESSING: refusal(
		"Wait for the payment intent to reach a final state before charging again.",
		"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.",
	),
	TEST_CLOCKS_DISABLED: refusal(
		"Set testClocks: true in createSenly and run the app with NODE_ENV=development.",
		"Do not retry; set testClocks: true in createSenly and NODE_ENV=development, then send the request again.",
	),
};
