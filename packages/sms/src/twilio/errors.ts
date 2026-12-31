import { defineErrorCodes, defineProviderLog } from "@senly/provider";
import type Twilio from "twilio";

import type { SmsSendResult } from "../contract.js";

const errors = defineErrorCodes({
	TWILIO_SMS_RATE_LIMITED:
		"Twilio declined the request. Back off before retrying or use another eligible sender.",
	TWILIO_SMS_REJECTED:
		"Twilio rejected the SMS. Check the rejection reason before creating a new message.",
	TWILIO_SMS_UNKNOWN:
		"Twilio did not confirm submission. Check the provider record before resending.",
	TWILIO_SMS_LOOKUP_FAILED:
		"Twilio did not confirm delivery. Retry the lookup with the same message SID.",
});

function report(error: (typeof errors)[keyof typeof errors], reason: string) {
	defineProviderLog({
		action:
			error === errors.TWILIO_SMS_LOOKUP_FAILED
				? "twilio.sms.lookup"
				: "twilio.sms.send",
		provider: { provider: "twilio" },
	}).warn(error.message, {
		outcome: "failed",
		error: { code: error.code },
		details: { reason },
	});
}
type Rejection = Extract<SmsSendResult, { type: "rejected" }>["reason"];
const reasons = new Map<number, Rejection>([
	[21610, "opted_out"],
	[21211, "invalid_recipient"],
	[21614, "invalid_recipient"],
	[21606, "invalid_sender"],
	[21602, "invalid_message"],
	[20003, "authentication"],
]);

type RestError = InstanceType<typeof Twilio.RestException>;

export function submissionError(
	error: RestError | null,
	retryAfterMs?: number,
): SmsSendResult {
	if (error) {
		if (error.status === 429) {
			report(errors.TWILIO_SMS_RATE_LIMITED, "rate_limited");
			return {
				type: "not_sent",
				reason: "rate_limited",
				...(retryAfterMs !== undefined && { retryAfterMs }),
			};
		}
		if (error.status >= 400 && error.status < 500 && error.status !== 408) {
			const reason = reasons.get(error.code ?? 0) ?? "provider_rejected";
			report(errors.TWILIO_SMS_REJECTED, reason);
			return { type: "rejected", reason };
		}
	}
	report(errors.TWILIO_SMS_UNKNOWN, "unknown");
	return { type: "unknown" };
}
export function lookupError(error?: RestError | null): never {
	const reason = error
		? error.status === 429
			? "rate_limited"
			: error.status === 401 || error.status === 403
				? "authentication"
				: "provider_error"
		: error === undefined
			? "invalid_response"
			: "unconfirmed";
	report(errors.TWILIO_SMS_LOOKUP_FAILED, reason);
	throw new Error(errors.TWILIO_SMS_LOOKUP_FAILED.message);
}
