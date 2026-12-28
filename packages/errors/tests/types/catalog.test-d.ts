import { defineErrorCodes, renderPaymentErrorDefinition } from "../../src";
import type { ProviderErrors, RawError } from "../../src";
import type { AgentGuidance } from "../../src/types";

const errors = defineErrorCodes({ REJECTED: "Payment rejected." });
const code: "REJECTED" = errors.REJECTED.code;
const fallback: "unknown_error" = renderPaymentErrorDefinition(
	"unknown_error",
	"Shop",
).code;
void code;
void fallback;

// @ts-expect-error A catalog cannot promise a factory it did not create.
const missing: { REJECTED: RawError<"REJECTED">; OTHER: RawError<"OTHER"> } =
	defineErrorCodes({ REJECTED: "Payment rejected." });
void missing;
// @ts-expect-error Error messages belong to the definition.
errors.REJECTED.message = "Changed";
// @ts-expect-error Empty keys cannot identify an error.
defineErrorCodes({ "": "Missing code" });
// @ts-expect-error A provider-owned code needs its own definition.
const incomplete: ProviderErrors<"not_available"> = {
	codes: {
		collect: new Map(),
		refund: new Map(),
		payout: new Map(),
		balance: new Map(),
	},
	fallback: "not_available",
};
void incomplete;

declare const coreOnly: ProviderErrors<never>["codes"];
const neutral: ProviderErrors<never> = {
	codes: coreOnly,
	fallback: "unknown_error",
};
void neutral;

const next = { instruction: "Check the result.", needs_customer: false };
// @ts-expect-error A timed retry needs its delay.
const noDelay: AgentGuidance = { ...next, retry: "after_wait" };
// @ts-expect-error A refusal cannot also request a timed retry.
const conflicting: AgentGuidance = { ...next, retry: "none", wait_seconds: 10 };
void noDelay;
void conflicting;
