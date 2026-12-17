import { describe, expectTypeOf, it } from "vitest";
import * as z from "zod";

import type { InferWebhookEvents } from "@/core/plugins";
import {
	defineSenlyEvent,
	defineSenlyEvents,
	defineSenlyPlugin,
} from "@/core/plugins";
import type {
	SenlyThinWebhookEvent,
	SenlyWebhookEvent,
	WebhookEventData,
} from "@/core/schemas";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";

const ledgerSync = defineSenlyPlugin({
	id: "ledger-sync",
	events: defineSenlyEvents({
		synced: {
			name: "ledger.synced",
			schema: z.object({ batch_id: z.string(), rows: z.number() }),
			webhook: true,
		},
		exported: defineSenlyEvent({
			name: "ledger.exported",
			schema: z.object({ file: z.string() }),
			webhook: true,
		}),
		drafted: {
			name: "ledger.drafted",
			schema: z.object({ batch_id: z.string() }),
		},
	}),
});

type Billing = Payment<SenlyOptions & { plugins: [typeof ledgerSync] }>;

describe("webhook event types", () => {
	it("flags a capped invoice line list on invoice.paid", () => {
		expectTypeOf<
			SenlyWebhookEvent<"invoice.paid">["data"]["invoice"]["has_more_lines"]
		>().toEqualTypeOf<boolean>();
	});

	it("narrows data by event type in a switch", () => {
		const read = (
			event: SenlyWebhookEvent<
				"invoice.paid" | "customer.created" | "subscription.updated"
			>,
		) => {
			switch (event.type) {
				case "invoice.paid":
					expectTypeOf(event.data).toEqualTypeOf<
						WebhookEventData<"invoice.paid">
					>();
					return event.data.invoice.has_more_lines;
				case "customer.created":
					expectTypeOf(event.data).toEqualTypeOf<
						WebhookEventData<"customer.created">
					>();
					return event.data.customer.id;
				case "subscription.updated":
					expectTypeOf(
						event.data.subscription.has_more_items,
					).toEqualTypeOf<boolean>();
					return event.data.subscription.id;
			}
		};

		expectTypeOf(read).returns.toEqualTypeOf<string | boolean>();
	});

	it("adds plugin events sent to webhooks with their schema output as data", () => {
		expectTypeOf<
			Extract<InferWebhookEvents<Billing>, { type: "ledger.synced" }>["data"]
		>().toEqualTypeOf<{ batch_id: string; rows: number }>();
		expectTypeOf<
			Extract<InferWebhookEvents<Billing>, { type: "ledger.drafted" }>
		>().toBeNever();
		expectTypeOf<
			Extract<InferWebhookEvents<Billing>, { type: "invoice.paid" }>
		>().toEqualTypeOf<SenlyWebhookEvent<"invoice.paid">>();
	});

	it("keeps an event made with defineSenlyEvent that is sent to webhooks", () => {
		expectTypeOf<
			Extract<InferWebhookEvents<Billing>, { type: "ledger.exported" }>["data"]
		>().toEqualTypeOf<{ file: string }>();
	});

	it("leaves data optional on a thin event", () => {
		expectTypeOf<SenlyThinWebhookEvent<"invoice.paid">["data"]>().toEqualTypeOf<
			WebhookEventData<"invoice.paid"> | undefined
		>();
	});

	it("narrows the union to the requested event types", () => {
		expectTypeOf<
			InferWebhookEvents<Billing, "ledger.synced">["type"]
		>().toEqualTypeOf<"ledger.synced">();
	});
});
