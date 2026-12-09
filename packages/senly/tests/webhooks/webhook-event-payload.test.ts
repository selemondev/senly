import { EventsEnum } from "@senly/shared";
import { describe, expect, it } from "vitest";
import * as z from "zod";

import type { EventResponse } from "@/core/db/adapters/internal/adapter-event-types";
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import {
	WEBHOOK_LIST_LIMIT,
	webhookEventPayload,
} from "@/core/db/adapters/internal/responses/delivery";

const linesOf = (count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `ii_${index + 1}`,
		description: `Line ${index + 1}`,
	}));

const snapshotData = z.record(z.string(), z.record(z.string(), z.unknown()));

const snapshot = (type: string, data: UnknownRecord) => {
	// SAFETY: test constructs a minimal EventResponse fixture for payload capping.
	const event = {
		id: "evt_1",
		object: "event",
		type,
		data,
		object_type: "invoice",
		object_id: "in_1",
		api_version: "2026-08-27",
		idempotency_key: "key",
		delivery_count: 0,
		last_delivered_at: null,
		last_delivery_status: null,
		successful_deliveries: 0,
		failed_deliveries: 0,
		request_id: null,
		created_at: 1_700_000_000,
		redacted_at: null,
	} as EventResponse;
	// SAFETY: "snapshot" is the snapshot delivery payload format accepted by webhookEventPayload.
	const payloadFormat = "snapshot" as Parameters<typeof webhookEventPayload>[1];
	const payload = webhookEventPayload(event, payloadFormat);
	return snapshotData.parse("data" in payload ? payload.data : undefined);
};

describe("webhook event payload nested lists", () => {
	it("keeps every line and flags no more lines when the invoice has exactly the limit", () => {
		const data = snapshot(EventsEnum.INVOICE_PAID, {
			invoice: { id: "in_1", lines: linesOf(WEBHOOK_LIST_LIMIT) },
		});

		expect(data.invoice?.lines).toEqual(linesOf(WEBHOOK_LIST_LIMIT));
		expect(data.invoice?.has_more_lines).toBe(false);
	});

	it("keeps the first 10 lines and flags more lines on every event that embeds an invoice", () => {
		for (const type of [
			EventsEnum.INVOICE_PAYMENT_SUCCEEDED,
			EventsEnum.CREDIT_NOTE_CREATED,
		]) {
			const data = snapshot(type, {
				invoice: { id: "in_1", lines: linesOf(11) },
				payment: { amount: 300 },
			});

			expect(data.invoice?.lines).toEqual(linesOf(10));
			expect(data.invoice?.has_more_lines).toBe(true);
			expect(data.payment).toEqual({ amount: 300 });
		}
	});

	it.each([
		[EventsEnum.CREDIT_NOTE_CREATED, "credit_note", "lines"],
		[EventsEnum.SUBSCRIPTION_UPDATED, "subscription", "items"],
		[EventsEnum.CHECKOUT_SESSION_COMPLETED, "checkout_session", "line_items"],
		[EventsEnum.PAYMENT_LINK_CREATED, "payment_link", "line_items"],
		[EventsEnum.AGENT_QUOTE_CREATED, "agent_quote", "line_items"],
		[EventsEnum.AGENT_ORDER_CREATED, "agent_order", "line_items"],
	])(
		"%s keeps the first 10 %s %s and sets has_more_%s",
		(type, object, list) => {
			const data = snapshot(type, {
				[object]: { id: `${object}_1`, [list]: linesOf(25) },
			});

			expect(data[object]).toEqual({
				id: `${object}_1`,
				[list]: linesOf(10),
				[`has_more_${list}`]: true,
			});
		},
	);

	it("leaves data without a capped list unchanged", () => {
		const deleted = {
			invoice: { id: "in_1", object: "invoice", deleted: true },
		};
		const customer = { customer: { id: "cus_1", lines: linesOf(20) } };
		const previous = {
			subscription: { id: "sub_1", items: linesOf(2) },
			previous_attributes: { items: linesOf(20) },
		};

		expect(snapshot(EventsEnum.INVOICE_DELETED, deleted)).toEqual(deleted);
		expect(snapshot(EventsEnum.CUSTOMER_CREATED, customer)).toEqual(customer);
		expect(snapshot(EventsEnum.SUBSCRIPTION_UPDATED, previous)).toEqual({
			subscription: { id: "sub_1", items: linesOf(2), has_more_items: false },
			previous_attributes: { items: linesOf(20) },
		});
	});
});
