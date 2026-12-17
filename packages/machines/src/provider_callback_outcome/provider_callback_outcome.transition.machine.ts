import type { ProviderCallbackOutcome } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { ProviderCallbackOutcomeEvent } from "./provider_callback_outcome.machine";
import { providerCallbackOutcomeMachine } from "./provider_callback_outcome.machine";

export const providerCallbackOutcomeLifecycle = defineLifecycle<
	ProviderCallbackOutcome,
	ProviderCallbackOutcomeEvent
>({
	machine: providerCallbackOutcomeMachine,
	name: "provider callback outcome",
	subject: "a provider callback",
});

export const transitionProviderCallbackOutcome =
	providerCallbackOutcomeLifecycle.transition;

export const canTransitionProviderCallbackOutcome =
	providerCallbackOutcomeLifecycle.can;
