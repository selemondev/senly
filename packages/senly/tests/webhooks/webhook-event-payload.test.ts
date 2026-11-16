import { EventsEnum } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { EventResponse } from "@/core/db/adapters/internal/adapter-event-types";
import {
	WEBHOOK_INVOICE_LINE_LIMIT,
	webhookEventPayload,
} from "@/core/db/adapters/internal/responses/delivery";

const linesOf = (count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `ii_${index + 1}`,
		description: `Line ${index + 1}`,
	}));

const snapshot = (type: string, data: Record<string, unknown>) =>
	webhookEventPayload(
		{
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
		} as EventResponse,
		"snapshot" as Parameters<typeof webhookEventPayload>[1],
	).data as Record<string, Record<string, unknown>>;

describe("webhook event payload invoice lines", () => {
	it("keeps every line and flags no more lines when the invoice has exactly the limit", () => {
		const data = snapshot(EventsEnum.INVOICE_PAID, {
			invoice: { id: "in_1", lines: linesOf(WEBHOOK_INVOICE_LINE_LIMIT) },
		});

		expect(data.invoice?.lines).toEqual(linesOf(WEBHOOK_INVOICE_LINE_LIMIT));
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

	it("leaves data without invoice lines unchanged", () => {
		const deleted = {
			invoice: { id: "in_1", object: "invoice", deleted: true },
		};
		const customer = { customer: { id: "cus_1", lines: linesOf(20) } };

		expect(snapshot(EventsEnum.INVOICE_DELETED, deleted)).toEqual(deleted);
		expect(snapshot(EventsEnum.CUSTOMER_CREATED, customer)).toEqual(customer);
	});
});
