import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import {
	canTransitionStkInitiationAttempt,
	stkInitiationAttemptLifecycle,
	transitionStkInitiationAttempt,
} from "../../src/stk_initiation_attempt/stk_initiation_attempt.transition.machine.js";

describe("stkInitiationAttemptLifecycle", () => {
	it.each([
		["CLAIM", ["not_sent"]],
		["RELEASE", ["sent_without_prompt", "outcome_unknown"]],
		["OUTCOME_UNKNOWN", ["sent_without_prompt", "outcome_unknown"]],
		[
			"PROMPT_STORED",
			["sent_without_prompt", "outcome_unknown", "prompt_stored", "superseded"],
		],
		[
			"SUPERSEDE",
			["not_sent", "sent_without_prompt", "outcome_unknown", "prompt_stored"],
		],
	] as const)("allows %s only from %j", (type, sources) => {
		expect(stkInitiationAttemptLifecycle.sources({ type })).toEqual(sources);
	});

	it("moves a claimed attempt to the state its writer records", () => {
		expect(transitionStkInitiationAttempt("not_sent", { type: "CLAIM" })).toBe(
			"sent_without_prompt",
		);
		expect(
			transitionStkInitiationAttempt("sent_without_prompt", {
				type: "RELEASE",
			}),
		).toBe("not_sent");
		expect(
			transitionStkInitiationAttempt("outcome_unknown", {
				type: "PROMPT_STORED",
			}),
		).toBe("prompt_stored");
		expect(
			transitionStkInitiationAttempt("superseded", { type: "PROMPT_STORED" }),
		).toBe("superseded");
	});

	it("refuses to release or mark unknown an attempt a newer confirm replaced", () => {
		expect(
			canTransitionStkInitiationAttempt("superseded", { type: "RELEASE" }),
		).toBe(false);
		expect(
			canTransitionStkInitiationAttempt("superseded", {
				type: "OUTCOME_UNKNOWN",
			}),
		).toBe(false);
		expect(() =>
			transitionStkInitiationAttempt("prompt_stored", {
				type: "OUTCOME_UNKNOWN",
			}),
		).toThrow(ApiError);
	});
});
