import { ApiError } from "@senly/errors";
import { EventsEnum } from "@senly/shared";

import type { SenlyPluginEvents } from "@/core/plugins/types";

const CORE_EVENT_TYPES: readonly string[] = Object.values(EventsEnum);

const describeEventType = (
	eventType: string,
	webhookEvents: readonly string[],
	pluginEvents: Record<string, SenlyPluginEvents>,
) => {
	const resource = eventType.split(".")[0];
	const example =
		webhookEvents.find((event) => event.startsWith(`${resource}.`)) ??
		webhookEvents[0];
	const hint = `List each event by name, for example '${example}'.`;
	const declared = Object.values(pluginEvents).some((events) =>
		Object.values(events).some((definition) => definition.name === eventType),
	);
	if (declared) return `'${eventType}' is not sent to webhooks. ${hint}`;
	const wildcard = eventType.includes("*")
		? " Wildcards are not supported."
		: "";
	return `'${eventType}' is not a known event type.${wildcard} ${hint}`;
};

/** Throws a 400 `INVALID_EVENT_TYPE` naming `enabled_events[i]` for the first event no webhook can receive. */
export const assertWebhookEventTypes = (
	pluginEvents: Record<string, SenlyPluginEvents>,
	eventTypes: readonly string[],
) => {
	const webhookEvents = [
		...CORE_EVENT_TYPES,
		...Object.values(pluginEvents).flatMap((events) =>
			Object.values(events)
				.filter((definition) => definition.webhook)
				.map((definition) => definition.name),
		),
	];

	for (const [index, eventType] of eventTypes.entries()) {
		if (!webhookEvents.includes(eventType)) {
			throw new ApiError(
				describeEventType(eventType, webhookEvents, pluginEvents),
				"INVALID_EVENT_TYPE",
				400,
				{ param: `enabled_events[${index}]`, location: "body" },
			);
		}
	}
};
