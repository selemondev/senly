import { defineLifecycle } from "../lifecycle";
import {
	type ProviderRequestEvent,
	type ProviderRequestStatus,
	providerRequestMachine,
} from "./provider_request.machine";

export const providerRequestLifecycle = defineLifecycle<
	ProviderRequestStatus,
	ProviderRequestEvent
>({
	machine: providerRequestMachine,
	name: "provider request",
	subject: "a provider request",
});

export const transitionProviderRequest = providerRequestLifecycle.transition;

export const canTransitionProviderRequest = providerRequestLifecycle.can;
