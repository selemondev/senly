import type { TestClockOutcomeName } from "@/core/test-clocks/outcomes";

export const TEST_PHONE_OUTCOMES = {
	"254708000001": "success",
	"254708000002": "insufficient_funds",
	"254708000003": "no_response",
	"254708000004": "cancelled",
	"254708000005": "wrong_pin",
} as const satisfies Record<string, TestClockOutcomeName>;

const TEST_PHONE_OUTCOME_MAP: ReadonlyMap<string, TestClockOutcomeName> =
	new Map(Object.entries(TEST_PHONE_OUTCOMES));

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

export const decideOutcome = (input: {
	queued: TestClockOutcomeName | null;
	phone: string;
}): TestClockOutcomeName =>
	input.queued ?? TEST_PHONE_OUTCOME_MAP.get(input.phone) ?? "success";
