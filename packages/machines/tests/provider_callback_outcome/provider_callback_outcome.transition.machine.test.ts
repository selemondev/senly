import { ApiError } from "@senly/errors";
import { ProviderCallbackOutcome } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { PROVIDER_CALLBACK_OUTCOME_EVENTS } from "../../src/provider_callback_outcome/provider_callback_outcome.machine.js";
import {
	canTransitionProviderCallbackOutcome,
	providerCallbackOutcomeLifecycle,
	transitionProviderCallbackOutcome,
} from "../../src/provider_callback_outcome/provider_callback_outcome.transition.machine.js";

// SAFETY: PROVIDER_CALLBACK_OUTCOME_EVENTS is Readonly<Record<SettledProviderCallbackOutcome, ProviderCallbackOutcomeEvent>>, so Object.entries returns exact outcome/event tuples.
const settled = Object.entries(PROVIDER_CALLBACK_OUTCOME_EVENTS) as [
	Exclude<ProviderCallbackOutcome, ProviderCallbackOutcome.RECEIVED>,
	(typeof PROVIDER_CALLBACK_OUTCOME_EVENTS)[keyof typeof PROVIDER_CALLBACK_OUTCOME_EVENTS],
][];

describe("providerCallbackOutcomeLifecycle", () => {
	it("has one event for every outcome other than received", () => {
		expect(settled.map(([outcome]) => outcome).sort()).toEqual(
			Object.values(ProviderCallbackOutcome)
				.filter((outcome) => outcome !== ProviderCallbackOutcome.RECEIVED)
				.sort(),
		);
	});

	it("settles a received callback on the outcome its event names", () => {
		for (const [outcome, event] of settled) {
			expect(
				transitionProviderCallbackOutcome(
					ProviderCallbackOutcome.RECEIVED,
					event,
				),
			).toBe(outcome);
		}
	});

	it("settles a callback only from received", () => {
		for (const [, event] of settled) {
			expect(providerCallbackOutcomeLifecycle.sources(event)).toEqual([
				ProviderCallbackOutcome.RECEIVED,
			]);
		}
	});

	it("refuses to change a settled outcome", () => {
		for (const [outcome] of settled) {
			for (const [, event] of settled) {
				expect(canTransitionProviderCallbackOutcome(outcome, event)).toBe(
					false,
				);
			}
		}
		expect(() =>
			transitionProviderCallbackOutcome(ProviderCallbackOutcome.PROCESSED, {
				type: "FAIL",
			}),
		).toThrow(ApiError);
	});

	it("marks every outcome other than received final", () => {
		const graph = providerCallbackOutcomeLifecycle.graph();
		expect(graph.initial).toBe(ProviderCallbackOutcome.RECEIVED);
		expect(
			graph.states.filter((state) => !state.final).map((s) => s.status),
		).toEqual([ProviderCallbackOutcome.RECEIVED]);
	});
});
