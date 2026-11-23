export const TEST_CLOCK_OUTCOMES = [
	"success",
	"insufficient_funds",
	"no_response",
	"cancelled",
	"wrong_pin",
] as const;

export type TestClockOutcomeName = (typeof TEST_CLOCK_OUTCOMES)[number];
