import { defineSenlyErrors } from "@/core/plugins";

export const splitsErrors = defineSenlyErrors("splits", {
	recipientNotFound: {
		code: "SPLIT_RECIPIENT_NOT_FOUND",
		message: "Split recipient was not found.",
		statusCode: 404,
	},
	recipientPaused: {
		code: "SPLIT_RECIPIENT_PAUSED",
		message: "Split recipient is paused and cannot receive payouts.",
		statusCode: 409,
	},
	ruleNotFound: {
		code: "SPLIT_RULE_NOT_FOUND",
		message: "Split rule was not found.",
		statusCode: 404,
	},
	ruleConflict: {
		code: "SPLIT_RULE_CONFLICT",
		message: "An active split rule already exists for this scope and currency.",
		statusCode: 409,
	},
	sharesExceedTotal: {
		code: "SPLIT_SHARES_EXCEED_TOTAL",
		message: "Split rule shares exceed the allocatable total.",
		statusCode: 400,
	},
	invalidDestination: {
		code: "SPLIT_INVALID_DESTINATION",
		message: "Split recipient destination is invalid.",
		statusCode: 400,
	},
	belowMinimumPayout: {
		code: "SPLIT_BELOW_MINIMUM_PAYOUT",
		message: "Split payout amount is below the minimum payout threshold.",
		statusCode: 400,
	},
	payoutAboveLimit: {
		code: "SPLIT_PAYOUT_ABOVE_LIMIT",
		message: "Split payout amount exceeds the configured maximum limit.",
		statusCode: 422,
	},
	dailyLimitExceeded: {
		code: "SPLIT_DAILY_LIMIT_EXCEEDED",
		message: "Split payout exceeds the rolling 24-hour daily limit.",
		statusCode: 422,
	},
	insufficientAvailableBalance: {
		code: "SPLIT_INSUFFICIENT_AVAILABLE_BALANCE",
		message:
			"Recipient does not have enough available balance for this payout.",
		statusCode: 400,
	},
	payoutNotRetryable: {
		code: "SPLIT_PAYOUT_NOT_RETRYABLE",
		message: "Split payout is not in a retryable failed state.",
		statusCode: 409,
	},
	payoutAlreadySettled: {
		code: "SPLIT_PAYOUT_ALREADY_SETTLED",
		message: "Split payout is already in a terminal settled state.",
		statusCode: 409,
	},
});
