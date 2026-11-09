import { defineLifecycle } from "../lifecycle";
import type {
	ProviderEventRecordEvent,
	ProviderEventRecordStatus,
} from "./provider_event_record.machine";
import { providerEventRecordMachine } from "./provider_event_record.machine";

export const providerEventRecordLifecycle = defineLifecycle<
	ProviderEventRecordStatus,
	ProviderEventRecordEvent
>({
	machine: providerEventRecordMachine,
	name: "provider event record",
	subject: "a provider event record",
});

export const transitionProviderEventRecord =
	providerEventRecordLifecycle.transition;

export const canTransitionProviderEventRecord =
	providerEventRecordLifecycle.can;
