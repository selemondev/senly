import type { PromptOutcome } from "@senly/provider";

export const TEST_CLOCK_OUTCOMES = [
	"success",
	"insufficient_funds",
	"no_response",
	"cancelled",
	"wrong_pin",
] as const satisfies readonly PromptOutcome[];

export type TestClockOutcomeName = (typeof TEST_CLOCK_OUTCOMES)[number];
