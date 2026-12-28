import { describe, expect, it } from "vitest";

import type { DomainContext } from "../src/lanes/domain";
import {
	readCustomerPayoutTerms,
	readPayoutDetail,
	readPayouts,
} from "../src/lanes/domain/read";
import type { DomainWhere, PayoutRow } from "../src/lanes/domain/read";
import { payoutNoticesOf } from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";
import { rejection } from "./support/rejection";

const uuid = (tail: number): string =>
	`00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;

const CUSTOMER_UUID = uuid(900);
const CUSTOMER_ID = `cus_${CUSTOMER_UUID}`;

const row = (tail: number, patch: Partial<PayoutRow> = {}): PayoutRow => ({
	id: uuid(tail),
	customer_id: CUSTOMER_UUID,
	provider: "DARAJA",
	amount: 150_000,
	currency: "KES",
	status: "PENDING",
	from_balance: false,
	recipient_identifier: "254712345678",
	receiver_party_public_name: null,
	originator_conversation_id: `orig-${tail}`,
	conversation_id: null,
	provider_reference: null,
	fee: null,
	provider_metadata: null,
	last_error: null,
	description: null,
	metadata: {},
	succeeded_at: null,
	failed_at: null,
	canceled_at: null,
	test_clock_id: null,
	created_at: new Date("2026-11-13T12:00:00.000Z"),
	updated_at: new Date("2026-11-13T12:05:00.000Z"),
	...patch,
});

type FindManyCall = {
	model: string;
	where?: DomainWhere[];
	limit?: number;
	sortBy?: { field: string; direction: "asc" | "desc" };
};

const contextOver = (
	rows: PayoutRow[],
	customers: Array<{
		id: string;
		first_name: string | null;
		last_name: string | null;
	}> = [],
	callbacks: Array<{
		provider: string;
		provider_reference: string | null;
		outcome_code: string | null;
	}> = [],
) => {
	const calls: FindManyCall[] = [];
	const customerReads: string[][] = [];
	// SAFETY: partial DomainContext test double implementing only paymentRegistry, adapter.findMany and internalAdapter.findCustomersByIds used by payout reads.
	const ctx: DomainContext = {
		paymentRegistry: MPESA_REGISTRY,
		adapter: {
			findMany: async (data: FindManyCall) => {
				if (data.model === "provider_callbacks") {
					const after = data.where?.find(
						(condition) =>
							condition.field === "id" && condition.operator === "gt",
					)?.value;
					const page = callbacks.map((callback, index) => ({
						id: uuid(100 + index),
						...callback,
					}));
					const start = page.findIndex((callback) => callback.id === after) + 1;
					return page.slice(start).slice(0, data.limit);
				}
				calls.push(data);
				if (data.model === "customers") return customers;
				const { limit, sortBy } = data;
				const ordered = [...rows].sort((a, b) =>
					sortBy?.direction === "asc"
						? a.id.localeCompare(b.id)
						: b.id.localeCompare(a.id),
				);
				return ordered.slice(0, limit);
			},
		},
		internalAdapter: {
			findCustomersByIds: async (ids: string[]) => {
				customerReads.push(ids);
				return [
					{
						id: CUSTOMER_ID,
						first_name: "Ada",
						last_name: "Lovelace",
						email: null,
						phone_number: "254712345678",
					},
				];
			},
		},
	} as never;
	return { ctx, calls, customerReads };
};

describe("readPayouts", () => {
	it("lists payouts newest first with prefixed ids and the customer's name", async () => {
		const { ctx, customerReads } = contextOver([
			row(1),
			row(2, { status: "SUCCEEDED", provider_reference: "UK12ABC345" }),
		]);

		const list = await readPayouts(ctx, { limit: 25 });

		expect(list.data.map((payout) => payout.id)).toEqual([
			`po_${uuid(2)}`,
			`po_${uuid(1)}`,
		]);
		expect(list.data[0]).toMatchObject({
			customerId: CUSTOMER_ID,
			customerName: "Ada Lovelace",
			amount: 150_000,
			currency: "KES",
			status: "SUCCEEDED",
			phoneNumber: "+254712345678",
			providerReference: "UK12ABC345",
			createdAt: "2026-11-13T12:00:00.000Z",
		});
		expect(list.hasMore).toBe(false);
		expect(customerReads).toEqual([[CUSTOMER_UUID]]);
	});

	it("filters by status and starts after the cursor", async () => {
		const { ctx, calls } = contextOver([row(1), row(2), row(3)]);

		await readPayouts(ctx, {
			limit: 2,
			status: ["FAILED"],
			startingAfter: `po_${uuid(3)}`,
		});

		expect(calls[0]).toMatchObject({
			model: "payouts",
			limit: 3,
			sortBy: { field: "id", direction: "desc" },
			where: [
				{ field: "status", value: "FAILED" },
				{ field: "id", value: uuid(3), operator: "lt" },
			],
		});
	});

	it.each([
		"0712345678",
		"254712345678",
		"+254712345678",
		"0712 345 678",
		"0712",
	])("matches the recipient phone however %s is written", async (term) => {
		const { ctx, calls } = contextOver([row(1)]);

		await readPayouts(ctx, { limit: 25, search: term });

		const where = calls[0]?.where;
		expect(calls).toHaveLength(1);
		expect(where).toEqual([
			{
				field: "recipient_identifier",
				value:
					term === "0712"
						? "712"
						: term.startsWith("0")
							? "712345678"
							: "254712345678",
				operator: "contains",
			},
		]);
	});

	it("matches customers by every word of a name and lists their payouts", async () => {
		const ada = "40010000-0000-4000-8000-000000000004";
		const adam = "40010000-0000-4000-8000-000000000005";
		const { ctx, calls } = contextOver(
			[row(1)],
			[
				{ id: ada, first_name: "Ada", last_name: "Lovelace" },
				{ id: adam, first_name: "Adam", last_name: "Smith" },
			],
		);

		await readPayouts(ctx, { limit: 25, search: "ada love" });

		expect(calls[1]).toMatchObject({
			model: "payouts",
			where: [{ field: "customer_id", value: [ada], operator: "in" }],
		});
	});

	it("returns an empty page without reading payouts when no customer has the name", async () => {
		const { ctx, calls } = contextOver([row(1)], []);

		const list = await readPayouts(ctx, { limit: 25, search: "nobody" });

		expect(list).toEqual({ data: [], hasMore: false });
		expect(calls).toHaveLength(1);
	});

	it("flags a payout whose M-PESA result needs reconciliation", async () => {
		const { ctx } = contextOver([
			row(1),
			row(2, { provider_metadata: { reconciliation: { pending: true } } }),
		]);

		const list = await readPayouts(ctx, { limit: 25 });

		expect(list.data.map((payout) => payout.needsReconciliation)).toEqual([
			true,
			false,
		]);
	});

	it("carries the Daraja result code and text of a failed payout", async () => {
		const { ctx } = contextOver([
			row(1, {
				status: "FAILED",
				last_error: {
					code: "provider_declined",
					message: "The subscriber has insufficient funds.",
					provider_code: "2001",
				},
			}),
		]);

		const [payout] = (await readPayouts(ctx, { limit: 25 })).data;

		expect(payout).toMatchObject({
			providerCode: "2001",
			failureMessage: "The subscriber has insufficient funds.",
		});
	});

	it("keeps a final result after a long sequence of timeouts", async () => {
		const timeout = {
			provider: "DARAJA",
			provider_reference: "orig-1",
			outcome_code: "timeout",
		};
		const { ctx } = contextOver(
			[row(1)],
			[],
			[
				...Array.from({ length: 105 }, () => timeout),
				{ ...timeout, outcome_code: null },
			],
		);
		expect((await readPayouts(ctx, { limit: 25 })).data[0]?.callback).toBe(
			"result",
		);
	});
	it("does not wait for a provider callback until processing starts", async () => {
		const { ctx } = contextOver([
			row(1, {
				status: "PENDING",
				send_status: "not_sent",
				updated_at: new Date(),
			}),
		]);
		expect((await readPayouts(ctx, { limit: 25 })).data[0]?.callback).toBe(
			"none",
		);
	});
	it("allows Core to verify an existing customer payout key after the recipient changes", async () => {
		const { ctx } = contextOver([]);
		const previous = { customer_id: CUSTOMER_ID, amount: 500, currency: "KES" };
		const original = {
			customerId: CUSTOMER_ID,
			expectedPhoneNumber: "+254712345678",
			amount: 500,
			currency: "KES" as const,
			idempotencyKey: "existing",
		};
		const changed = {
			...ctx,
			internalAdapter: {
				...ctx.internalAdapter,
				findPayoutByIdempotencyKey: async (key: string) =>
					key === "existing" ? previous : null,
				findCustomerById: async () => null,
			},
		};
		expect(await readCustomerPayoutTerms(changed, original)).toBe("replay");
		await expect(
			readCustomerPayoutTerms(changed, {
				...original,
				customerId: `cus_${uuid(7)}`,
			}),
		).rejects.toThrow();
	});
	it("reports which callback a payout has received", async () => {
		const { ctx } = contextOver(
			[
				row(1, { status: "SUCCEEDED" }),
				row(2, { status: "PROCESSING" }),
				row(3, { status: "SUCCEEDED" }),
			],
			[],
			[
				{ provider: "OTHER", provider_reference: "orig-3", outcome_code: null },
				{
					provider: "DARAJA",
					provider_reference: "orig-1",
					outcome_code: null,
				},
				{
					provider: "DARAJA",
					provider_reference: "orig-2",
					outcome_code: "timeout",
				},
			],
		);

		const list = await readPayouts(ctx, { limit: 25 });

		expect(
			Object.fromEntries(
				list.data.map((payout) => [payout.id, payout.callback]),
			),
		).toEqual({
			[`po_${uuid(1)}`]: "result",
			[`po_${uuid(2)}`]: "timeout",
			[`po_${uuid(3)}`]: "none",
		});
	});

	it("searches the receipt and conversation ids of a payout", async () => {
		const { ctx, calls } = contextOver([row(1)]);

		await readPayouts(ctx, { limit: 25, search: "UK12ABC345" });

		const where = calls[0]?.where ?? [];
		expect(where.map((clause) => clause.field)).toEqual([
			"provider_reference",
			"conversation_id",
			"originator_conversation_id",
		]);
	});

	it("reports another page when more payouts exist than the limit", async () => {
		const { ctx } = contextOver([row(1), row(2), row(3)]);

		const list = await readPayouts(ctx, { limit: 2 });

		expect(list.data).toHaveLength(2);
		expect(list.hasMore).toBe(true);
	});
});

describe("readPayoutDetail", () => {
	it("uses the stored provider to process an existing payout even after the creation limit drops", async () => {
		const { ctx } = contextOver([row(5, { status: "PENDING" })]);
		const terms = {
			provider: "DARAJA",
			currency: "KES",
			step: 100,
			min: 100,
			max: 25000000,
		};
		const detail = await readPayoutDetail(
			{
				...ctx,
				options: { payouts: { maxAmount: [{ currency: "KES", amount: 100 }] } },
				paymentRegistry: {
					...ctx.paymentRegistry,
					customerPayout: (scope) =>
						scope.provider === "DARAJA" ? terms : null,
				},
			},
			`po_${uuid(5)}`,
		);
		expect(detail.payout.canProcess).toBe(true);
	});
	it("maps the failure reason, notices, fee and every timeline time", async () => {
		const { ctx } = contextOver([
			row(5, {
				status: "FAILED",
				fee: 2_500,
				conversation_id: "AG_2026",
				receiver_party_public_name: "254712345678 - ADA LOVELACE",
				last_error: {
					code: "PAYOUT_INSUFFICIENT_FUNDS",
					message: "The B2C account has too little money",
					action: "Top up the B2C account",
					timestamp: "2026-11-13T12:03:00.000Z",
				},
				provider_metadata: {
					reconciliation: { pending: true, reason: "result_not_received" },
				},
				failed_at: new Date("2026-11-13T12:03:00.000Z"),
				test_clock_id: uuid(77),
			}),
		]);

		const { payout } = await readPayoutDetail(ctx, `po_${uuid(5)}`);

		expect(payout).toMatchObject({
			id: `po_${uuid(5)}`,
			status: "FAILED",
			fee: 2_500,
			conversationId: "AG_2026",
			receiverName: "254712345678 - ADA LOVELACE",
			failedAt: "2026-11-13T12:03:00.000Z",
			succeededAt: null,
			canceledAt: null,
			testClockId: `clock_${uuid(77)}`,
			updatedAt: "2026-11-13T12:05:00.000Z",
			notices: [
				{ kind: "reconciliation_pending", reason: "result_not_received" },
			],
		});
		expect(payout.error).toMatchObject({
			code: "PAYOUT_INSUFFICIENT_FUNDS",
			message: "The B2C account has too little money",
			action: "Top up the B2C account",
		});
		expect(payout.error?.customerMessage).toBe(null);
	});

	it("lists the callbacks that carry the payout's originator conversation id", async () => {
		const received = {
			id: uuid(601),
			kind: "b2c_result",
			outcome: "processed",
			outcome_code: null,
			currency: "KES",
			provider_code: "0",
			provider: "DARAJA",
			amount: 150_000,
			provider_reference: "orig-5",
			payment_intent_id: null,
			created_at: new Date("2026-11-13T12:04:00.000Z"),
		};
		const { ctx } = contextOver([row(5)], [], [received]);

		const { callbacks } = await readPayoutDetail(ctx, `po_${uuid(5)}`);

		expect(callbacks).toEqual([
			expect.objectContaining({
				id: `pcb_${uuid(601)}`,
				kind: "b2c_result",
				outcome: "processed",
				providerCode: "0",
				providerReference: "orig-5",
				createdAt: "2026-11-13T12:04:00.000Z",
			}),
		]);
	});

	it("rejects an id that is not a payout id without reading", async () => {
		const { ctx, calls } = contextOver([]);

		const error = await rejection(() => readPayoutDetail(ctx, "cn_nope"));

		expect(error.code).toBe("unknown_payout");
		expect(calls).toEqual([]);
	});

	it("rejects a payout this instance does not hold", async () => {
		const { ctx } = contextOver([]);

		const error = await rejection(() =>
			readPayoutDetail(ctx, `po_${uuid(404)}`),
		);

		expect(error.code).toBe("unknown_payout");
	});
});

describe("payoutNoticesOf", () => {
	it("flags pending reconciliation with its reason", () => {
		expect(
			payoutNoticesOf({ reconciliation: { pending: true, reason: "late" } }),
		).toEqual([{ kind: "reconciliation_pending", reason: "late" }]);
	});

	it("flags an unknown initiation outcome", () => {
		expect(payoutNoticesOf({ initiation_outcome: "unknown" })).toEqual([
			{ kind: "outcome_unknown", reason: null },
		]);
	});

	it("shows both notices when both are set", () => {
		expect(
			payoutNoticesOf({
				initiation_outcome: "unknown",
				reconciliation: { pending: true },
			}).map((notice) => notice.kind),
		).toEqual(["reconciliation_pending", "outcome_unknown"]);
	});

	it("shows nothing for a settled reconciliation, a known outcome or non-object metadata", () => {
		expect(payoutNoticesOf({ reconciliation: { pending: false } })).toEqual([]);
		expect(payoutNoticesOf({ initiation_outcome: "accepted" })).toEqual([]);
		expect(payoutNoticesOf(null)).toEqual([]);
		expect(payoutNoticesOf("text")).toEqual([]);
	});
});
