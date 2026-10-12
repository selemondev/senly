import type { TestClockOutcomeName } from "@senly/errors";

export const TEST_PHONE_OUTCOMES: Record<string, TestClockOutcomeName> = {
	"254708000001": "success",
	"254708000002": "insufficient_funds",
	"254708000003": "no_response",
	"254708000004": "cancelled",
	"254708000005": "wrong_pin",
};

export const OUTCOME_RESULT_CODES: Record<TestClockOutcomeName, number> = {
	success: 0,
	insufficient_funds: 1,
	no_response: 1037,
	cancelled: 1032,
	wrong_pin: 2001,
};

export const OUTCOME_RESULT_DESCRIPTIONS: Record<TestClockOutcomeName, string> =
	{
		success: "The service request is processed successfully.",
		insufficient_funds: "The balance is insufficient for the transaction.",
		no_response: "DS timeout user cannot be reached",
		cancelled: "Request cancelled by user",
		wrong_pin: "The initiator information is invalid.",
	};

/** A queued outcome wins, then the customer's test phone number, then success. */
export const decideOutcome = (input: {
	queued: TestClockOutcomeName | null;
	phone: string;
}): TestClockOutcomeName =>
	input.queued ?? TEST_PHONE_OUTCOMES[input.phone] ?? "success";
