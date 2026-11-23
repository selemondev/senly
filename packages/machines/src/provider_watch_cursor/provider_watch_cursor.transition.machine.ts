import { defineLifecycle } from "../lifecycle";
import {
	type ProviderWatchCursorEvent,
	type ProviderWatchCursorStatus,
	providerWatchCursorMachine,
} from "./provider_watch_cursor.machine";

export const providerWatchCursorLifecycle = defineLifecycle<
	ProviderWatchCursorStatus,
	ProviderWatchCursorEvent
>({
	machine: providerWatchCursorMachine,
	name: "provider watch cursor",
	subject: "a provider watch cursor",
});

export const transitionProviderWatchCursor =
	providerWatchCursorLifecycle.transition;

export const canTransitionProviderWatchCursor =
	providerWatchCursorLifecycle.can;
