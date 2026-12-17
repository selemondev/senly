import { describe, expect, test } from "vitest";

import type { SenlyPluginEvents } from "@/core/plugins/types";
import { assertWebhookEventTypes } from "@/core/utils/webhook-event-types";

const pluginEvents = {
	"better-auth": {
		customerLinked: { name: "better_auth.customer_linked", webhook: true },
		sessionSynced: { name: "better_auth.session_synced" },
	},
} satisfies Record<string, SenlyPluginEvents>;

const rejection = (eventTypes: string[]) => {
	try {
		assertWebhookEventTypes(pluginEvents, eventTypes);
	} catch (error) {
		return error;
	}
	return undefined;
};

describe("assertWebhookEventTypes", () => {
	test("accepts core events and plugin events sent to webhooks", () => {
		expect(
			rejection(["invoice.paid", "better_auth.customer_linked"]),
		).toBeUndefined();
	});

	test("names the index and hints a real event for an unknown name", () => {
		expect(rejection(["invoice.paid", "invoice.payed"])).toMatchObject({
			errorCode: "INVALID_EVENT_TYPE",
			statusCode: 400,
			message:
				"'invoice.payed' is not a known event type. List each event by name, for example 'invoice.created'.",
			context: { param: "enabled_events[1]" },
		});
	});

	test("refuses wildcards with a hint", () => {
		expect(rejection(["better_auth.*"])).toMatchObject({
			message:
				"'better_auth.*' is not a known event type. Wildcards are not supported. List each event by name, for example 'better_auth.customer_linked'.",
			context: { param: "enabled_events[0]" },
		});
	});

	test("refuses a plugin event that is never sent to webhooks", () => {
		expect(rejection(["better_auth.session_synced"])).toMatchObject({
			message:
				"'better_auth.session_synced' is not sent to webhooks. List each event by name, for example 'better_auth.customer_linked'.",
			context: { param: "enabled_events[0]" },
		});
	});
});
