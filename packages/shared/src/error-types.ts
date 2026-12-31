export const ERROR_TYPE = {
	INVALID_REQUEST: "INVALID_REQUEST_ERROR",
	PAYMENT: "PAYMENT_ERROR",
	AUTHENTICATION: "AUTHENTICATION_ERROR",
	RATE_LIMIT: "RATE_LIMIT_ERROR",
	PROVIDER: "PROVIDER_ERROR",
	API: "API_ERROR",
} as const;

export type ErrorType = (typeof ERROR_TYPE)[keyof typeof ERROR_TYPE];

export const AGENT_RETRIES = Object.freeze([
	"same_request",
	"new_attempt",
	"new_request",
	"after_wait",
	"none",
] as const);

export type AgentRetry = (typeof AGENT_RETRIES)[number];

/** What an automated client does next: whether to retry, how long to wait, and whether the buyer must act first. */
export type AgentGuidance = {
	readonly needs_customer: boolean;
	readonly instruction: string;
} & (
	| { readonly retry: "after_wait"; readonly wait_seconds: number }
	| {
			readonly retry: Exclude<AgentRetry, "after_wait">;
			readonly wait_seconds?: never;
	  }
);

// STRUCTURAL: Provider plugins and HTTP responses supply untyped retry instructions.
export function readAgentGuidance(value: unknown): AgentGuidance | undefined {
	if (
		// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Providers can pass plain objects from another realm.
		typeof value !== "object" ||
		value === null ||
		Array.isArray(value) ||
		!("retry" in value) ||
		!("needs_customer" in value) ||
		!("instruction" in value)
	)
		return undefined;
	const { needs_customer, instruction } = value;
	const retry = AGENT_RETRIES.find((name) => name === value.retry);
	if (
		!retry ||
		(needs_customer !== true && needs_customer !== false) ||
		// oxlint-disable-next-line anti-slop/no-runtime-typeof -- HTTP and provider inputs arrive untyped.
		typeof instruction !== "string" ||
		!instruction.trim()
	)
		return undefined;
	if (retry === "after_wait") {
		if (!("wait_seconds" in value)) return undefined;
		const { wait_seconds } = value;
		if (
			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- HTTP and provider inputs arrive untyped.
			typeof wait_seconds !== "number" ||
			!Number.isSafeInteger(wait_seconds) ||
			wait_seconds <= 0
		)
			return undefined;
		return Object.freeze({ retry, wait_seconds, needs_customer, instruction });
	}
	if ("wait_seconds" in value && value.wait_seconds !== undefined)
		return undefined;
	return Object.freeze({ retry, needs_customer, instruction });
}

export const PROVIDER_ERROR_OPERATIONS = Object.freeze([
	"collect",
	"refund",
	"payout",
	"balance",
] as const);

export type ProviderErrorOperation = (typeof PROVIDER_ERROR_OPERATIONS)[number];

export const PAYMENT_REFUSAL_MESSAGES = Object.freeze({
	BALANCE_UNAVAILABLE: "This provider does not support balance requests.",
	DESTINATION_CHECK_FAILED:
		"The provider could not verify the refund destination.",
	DESTINATION_CHECK_UNAVAILABLE:
		"This provider cannot check a refund destination.",
	PAYMENT_OPTION_UNAVAILABLE: "Choose an available payment option.",
	PAYOUT_UNAVAILABLE: "Choose an available payout option.",
	PROVIDER_REFUSED: "The provider refused this request.",
	REFUND_AMOUNT_OFF_STEP:
		"The refund amount must be a multiple of the provider's refund step.",
	REFUND_MISMATCH: "Check the original payment and refund amount.",
	REFUND_UNAVAILABLE: "This payment does not support refunds.",
});
