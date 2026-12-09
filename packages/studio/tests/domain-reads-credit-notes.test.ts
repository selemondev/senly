import { describe, expect, it } from "vitest";

import { creditNoteDetailSchema } from "../src/lanes/domain/contract";
import { readCreditNoteDetail } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";

const NOTE = "0199a0a0-0000-7000-8000-000000000001";
const INVOICE = "0199a0a0-0000-7000-8000-000000000002";
const CUSTOMER = "0199a0a0-0000-7000-8000-000000000003";
const REFUND = "0199a0a0-0000-7000-8000-000000000004";
const INTENT = "0199a0a0-0000-7000-8000-000000000005";
const TRANSACTION = "0199a0a0-0000-7000-8000-000000000006";
const CLOCK = "0199a0a0-0000-7000-8000-000000000007";
const AT = new Date("2026-11-01T09:00:00.000Z");

const noteRow = {
	id: NOTE,
	number: "CN-0001",
	invoice_id: INVOICE,
	customer_id: CUSTOMER,
	status: "ISSUED",
	outcome: "REFUND",
	reason: "DUPLICATE",
	amount: 1_000,
	tax: 0,
	currency: "KES",
	lines: [],
	refund_id: REFUND,
	memo: "Charged twice",
	metadata: { ticket: "T-9" },
	voided_at: null,
	created_at: AT,
	updated_at: AT,
};

type RefundRow = {
	id: string;
	payment_intent_id: string;
	transaction_id: string | null;
	status: string;
	amount: number;
	currency: string;
};

// SAFETY: partial DomainContext test double implementing only the adapter and internalAdapter methods called by readCreditNoteDetail.
const contextWith = (refund: RefundRow | null): DomainContext =>
	({
		adapter: {
			findMany: async (query: { model: string }) => {
				switch (query.model) {
					case "credit_notes":
						return [noteRow];
					case "refunds":
						return refund === null ? [] : [refund];
					case "invoices":
						return [{ id: INVOICE, number: "INV-0001", test_clock_id: CLOCK }];
					case "test_clocks":
						return [{ id: CLOCK, name: "Renewal drill" }];
					default:
						return [];
				}
			},
		},
		internalAdapter: {
			findCustomersByIds: async () => [],
			listEvents: async () => ({
				data: [
					{
						id: "evt_0199a0a0-0000-7000-8000-000000000008",
						type: "credit_note.created",
						object_type: "credit_note",
						object_id: NOTE,
						delivery_count: 1,
						last_delivery_status: "SUCCEEDED",
						successful_deliveries: 1,
						failed_deliveries: 0,
						created_at: 1_793_000_000,
					},
				],
				has_more: false,
			}),
		},
	}) as never;

describe("readCreditNoteDetail", () => {
	it("answers the refund's transaction, the timeline, the invoice's test clock and the full row", async () => {
		const detail = await readCreditNoteDetail(
			contextWith({
				id: REFUND,
				payment_intent_id: INTENT,
				transaction_id: TRANSACTION,
				status: "SUCCEEDED",
				amount: 1_000,
				currency: "KES",
			}),
			`cn_${NOTE}`,
		);

		expect(detail.refund).toEqual({
			id: `ref_${REFUND}`,
			paymentIntentId: `pi_${INTENT}`,
			transactionId: `txn_${TRANSACTION}`,
			status: "SUCCEEDED",
			amount: 1_000,
			currency: "KES",
		});
		expect(detail.timeline.map((event) => event.type)).toEqual([
			"credit_note.created",
		]);
		expect(detail.testClock).toEqual({
			id: `clock_${CLOCK}`,
			name: "Renewal drill",
		});
		expect(detail.raw).toMatchObject({ id: NOTE, memo: "Charged twice" });
		expect(
			creditNoteDetailSchema.safeParse(JSON.parse(JSON.stringify(detail)))
				.success,
		).toBe(true);
	});

	it("leaves the transaction empty while the refund has none", async () => {
		const detail = await readCreditNoteDetail(
			contextWith({
				id: REFUND,
				payment_intent_id: INTENT,
				transaction_id: null,
				status: "PENDING",
				amount: 1_000,
				currency: "KES",
			}),
			`cn_${NOTE}`,
		);

		expect(detail.refund?.transactionId).toBe(null);
	});
});
