import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import {
	type ProviderRequestEvent,
	ProviderRequestStatus,
} from "../../src/provider_request/provider_request.machine.js";
import {
	canTransitionProviderRequest,
	providerRequestLifecycle,
	transitionProviderRequest,
} from "../../src/provider_request/provider_request.transition.machine.js";

const STATES: readonly ProviderRequestStatus[] = [
	ProviderRequestStatus.NOT_SENT,
	ProviderRequestStatus.SENT,
	ProviderRequestStatus.OUTCOME_UNKNOWN,
	ProviderRequestStatus.ANSWERED,
	ProviderRequestStatus.EXHAUSTED,
];

const EVENTS: readonly ProviderRequestEvent[] = [
	{ type: "SEND" },
	{ type: "ANSWER" },
	{ type: "OUTCOME_UNKNOWN" },
	{ type: "RELEASE" },
	{ type: "EXHAUST" },
	{ type: "RESET" },
];

const ALLOWED = new Map<string, ProviderRequestStatus>([
	["not_sent:SEND", ProviderRequestStatus.SENT],
	["not_sent:EXHAUST", ProviderRequestStatus.EXHAUSTED],
	["sent:ANSWER", ProviderRequestStatus.ANSWERED],
	["sent:OUTCOME_UNKNOWN", ProviderRequestStatus.OUTCOME_UNKNOWN],
	["sent:RELEASE", ProviderRequestStatus.NOT_SENT],
	["outcome_unknown:ANSWER", ProviderRequestStatus.ANSWERED],
	["outcome_unknown:OUTCOME_UNKNOWN", ProviderRequestStatus.OUTCOME_UNKNOWN],
	["outcome_unknown:EXHAUST", ProviderRequestStatus.EXHAUSTED],
	["answered:RESET", ProviderRequestStatus.NOT_SENT],
	["exhausted:RESET", ProviderRequestStatus.NOT_SENT],
]);

const codeOf = (run: () => ProviderRequestStatus): string => {
	try {
		run();
	} catch (error) {
		if (!(error instanceof ApiError)) {
			throw new Error("expected ApiError");
		}
		return error.errorCode;
	}
	throw new Error("expected to throw");
};

describe("providerRequestLifecycle", () => {
	const pairs = STATES.flatMap((state) =>
		EVENTS.map((event) => [state, event.type, event] as const),
	);

	it.each(pairs)("handles %s on %s", (state, type, event) => {
		const target = ALLOWED.get(`${state}:${type}`);
		expect(canTransitionProviderRequest(state, event)).toBe(
			target !== undefined,
		);
		if (target) {
			expect(transitionProviderRequest(state, event)).toBe(target);
		} else {
			expect(codeOf(() => transitionProviderRequest(state, event))).toBe(
				"INVALID_STATUS_TRANSITION",
			);
		}
	});

	it("accepts SEND only from not_sent", () => {
		expect(providerRequestLifecycle.sources({ type: "SEND" })).toEqual([
			"not_sent",
		]);
	});

	it("never resends from sent or outcome_unknown", () => {
		expect(canTransitionProviderRequest("sent", { type: "SEND" })).toBe(false);
		expect(
			canTransitionProviderRequest("outcome_unknown", { type: "SEND" }),
		).toBe(false);
		expect(
			canTransitionProviderRequest("outcome_unknown", { type: "RELEASE" }),
		).toBe(false);
		expect(
			canTransitionProviderRequest("outcome_unknown", { type: "RESET" }),
		).toBe(false);
	});
});
