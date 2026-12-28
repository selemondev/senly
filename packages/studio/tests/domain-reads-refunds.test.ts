import { describe, expect, it } from "vitest";

import type { DomainContext } from "../src/lanes/domain";
import { refundIdSchema } from "../src/lanes/domain/contract";
import {
	hasUnknownRefundReference,
	readRefundDetail,
} from "../src/lanes/domain/read";
import type { RefundRow } from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";
import { rejection } from "./support/rejection";

const uuid = (tail: number): string =>
	`00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;

const CUSTOMER_UUID = uuid(900);

const refundRow = (patch: Partial<RefundRow> = {}): RefundRow => ({
	id: uuid(1),
	provider: "DARAJA",
	payment_intent_id: uuid(2),
	transaction_id: uuid(3),
	customer_id: CUSTOMER_UUID,
	amount: 50_000,
	from_balance: false,
	currency: "KES",
	reason: "REQUESTED_BY_CUSTOMER",
	status: "SUCCEEDED",
	provider_reference: "UK12ABC345",
	provider_metadata: null,
	idempotency_key: "refund-1",
	last_error: null,
	description: "Duplicate charge",
	metadata: { ticket: "T-1" },
	succeeded_at: new Date("2026-11-13T12:03:00.000Z"),
	failed_at: null,
	canceled_at: null,
	test_clock_id: null,
	created_at: new Date("2026-11-13T12:00:00.000Z"),
	updated_at: new Date("2026-11-13T12:03:00.000Z"),
	...patch,
});

const callbackRow = {
	id: uuid(601),
	kind: "reversal",
	outcome: "processed",
	outcome_code: null,
	currency: "KES",
	provider_code: "0",
	provider: "DARAJA",
	amount: 50_000,
	provider_reference: "orig-1",
	payment_intent_id: null,
	created_at: new Date("2026-11-13T12:02:00.000Z"),
};

const contextOver = (
	refunds: RefundRow[],
	attempts: { provider: string; network: string; status: string }[] = [],
) => {
	const reads: Array<{ model: string; where: unknown }> = [];
	// SAFETY: partial DomainContext test double implementing only adapter.findMany, internalAdapter and paymentRegistry used by readRefundDetail.
	const ctx: DomainContext = {
		adapter: {
			findMany: async (data: {
				model: string;
				where?: unknown;
				limit?: number;
				offset?: number;
			}) => {
				reads.push({ model: data.model, where: data.where });
				if (data.model === "refunds")
					return refunds.slice(data.offset ?? 0).slice(0, data.limit);
				if (data.model === "payment_attempts")
					return attempts.slice(0, data.limit);
				if (data.model === "provider_callbacks") return [callbackRow];
				return [];
			},
		},
		internalAdapter: {
			findCustomersByIds: async () => [
				{
					id: `cus_${CUSTOMER_UUID}`,
					first_name: "Ada",
					last_name: "Lovelace",
					email: null,
					phone_number: "254712345678",
				},
			],
			listEvents: async () => ({ data: [], has_more: false }),
		},
		paymentRegistry: MPESA_REGISTRY,
	} as never;
	return { ctx, reads };
};

describe("refundIdSchema", () => {
	it("accepts ref_<uuid> and nothing else", () => {
		expect(refundIdSchema.safeParse(`ref_${uuid(1)}`).success).toBe(true);
		expect(refundIdSchema.safeParse(uuid(1)).success).toBe(false);
		expect(refundIdSchema.safeParse(`po_${uuid(1)}`).success).toBe(false);
	});
});

describe("readRefundDetail", () => {
	it("maps the refund with prefixed links, the customer's name and every time", async () => {
		const { ctx } = contextOver([
			refundRow({ test_clock_id: uuid(77), from_balance: true }),
		]);

		const { refund, callbacks } = await readRefundDetail(ctx, `ref_${uuid(1)}`);

		expect(refund).toMatchObject({
			id: `ref_${uuid(1)}`,
			paymentIntentId: `pi_${uuid(2)}`,
			transactionId: `txn_${uuid(3)}`,
			customerId: `cus_${CUSTOMER_UUID}`,
			customerName: "Ada Lovelace",
			amount: 50_000,
			currency: "KES",
			reason: "REQUESTED_BY_CUSTOMER",
			status: "SUCCEEDED",
			fromBalance: true,
			providerReference: "UK12ABC345",
			testClockId: `clock_${uuid(77)}`,
			succeededAt: "2026-11-13T12:03:00.000Z",
			failedAt: null,
			canceledAt: null,
			createdAt: "2026-11-13T12:00:00.000Z",
			updatedAt: "2026-11-13T12:03:00.000Z",
		});
		expect(callbacks.map((callback) => callback.id)).toEqual([
			`pcb_${uuid(601)}`,
		]);
	});

	it("uses the winning settlement for an unassigned transfer and refuses another provider's network", async () => {
		const attempts = [
			{ provider: "OTHER", network: "later", status: "SUCCEEDED_LATE" },
			{ provider: "CHAIN", network: "base", status: "SUCCEEDED" },
		];
		const read = async (provider: string) => {
			const { ctx } = contextOver(
				[
					refundRow({
						provider,
						network: null,
						transfer_status: "awaiting_transfer",
						status: "PENDING",
					}),
				],
				attempts,
			);
			return (await readRefundDetail(ctx, `ref_${uuid(1)}`)).refund;
		};
		expect((await read("CHAIN")).network).toBe("base");
		expect((await read("OTHER")).network).toBeNull();
	});
	it("requires current provider support even for a historical provider refund", async () => {
		const { ctx } = contextOver([refundRow({ status: "PENDING" })]);
		const { refund } = await readRefundDetail(ctx, `ref_${uuid(1)}`);
		expect(refund.mode).toBe("provider");
		expect(refund.supportedMode).toBeNull();
	});
	it("uses the original checkout network to process a configured refund and keeps the stored binding private", async () => {
		const { ctx } = contextOver(
			[
				refundRow({
					status: "PENDING",
					provider: "north",
					provider_metadata: {
						configured_refund: "private",
						reference: "ref-42",
					},
				}),
			],
			[{ provider: "north", network: "desk", status: "SUCCEEDED" }],
		);
		const configured = {
			sources: [{ registration: "north" }],
			methods: {
				north: {
					desk: {
						name: "Desk card",
						type: "card",
						flow: "HOSTED",
						currencies: ["KES"],
					},
				},
			},
			callbacks: [],
			payoutSources: [],
			refundSources: [
				{
					registration: "north",
					providerId: "acquirer",
					mode: "test",
					account: "acme",
					merchant: "merchant",
					testClock: null,
				},
			],
			balanceSources: [],
			refundSteps: { north: { KES: 25 } },
		} as const;
		const { refund } = await readRefundDetail(
			{ ...ctx, paymentRegistry: { ...MPESA_REGISTRY, configured } },
			`ref_${uuid(1)}`,
		);
		expect(refund.supportedMode).toBe("provider");
		expect(refund.providerMetadata).toEqual({ reference: "ref-42" });
	});
	it("checks operator and generated references beyond the first page of refunds", async () => {
		const unknown = refundRow({
			reference: "generated",
			metadata: { reference: "operator" },
			send_status: "outcome_unknown",
		});
		const { ctx } = contextOver([
			...Array.from({ length: 100 }, () => refundRow()),
			unknown,
		]);
		for (const ref of ["generated", "operator"])
			expect(await hasUnknownRefundReference(ctx, ref, `pi_${uuid(2)}`)).toBe(
				true,
			);
		expect(
			await hasUnknownRefundReference(ctx, "different", `pi_${uuid(2)}`),
		).toBe(false);
	});
	it("reads the callbacks linked to the refund by id", async () => {
		const { ctx, reads } = contextOver([refundRow()]);

		await readRefundDetail(ctx, `ref_${uuid(1)}`);

		expect(
			reads.some(
				(call) =>
					call.model === "provider_callbacks" &&
					JSON.stringify(call.where) ===
						JSON.stringify([{ field: "refund_id", value: uuid(1) }]),
			),
		).toBe(true);
	});

	it("carries the failure reason of a failed refund", async () => {
		const { ctx } = contextOver([
			refundRow({
				status: "FAILED",
				succeeded_at: null,
				failed_at: new Date("2026-11-13T12:03:00.000Z"),
				last_error: {
					code: "REFUND_INSUFFICIENT_BALANCE",
					message: "The M-PESA balance was too low",
					timestamp: "2026-11-13T12:03:00.000Z",
				},
			}),
		]);

		const { refund } = await readRefundDetail(ctx, `ref_${uuid(1)}`);

		expect(refund.failedAt).toBe("2026-11-13T12:03:00.000Z");
		expect(refund.error).toMatchObject({
			code: "REFUND_INSUFFICIENT_BALANCE",
			message: "The M-PESA balance was too low",
		});
	});

	it("rejects an id that is not a refund id without reading", async () => {
		const { ctx, reads } = contextOver([]);

		const error = await rejection(() => readRefundDetail(ctx, "po_nope"));

		expect(error.code).toBe("unknown_refund");
		expect(reads).toEqual([]);
	});

	it("rejects a refund this instance does not hold", async () => {
		const { ctx } = contextOver([]);

		const error = await rejection(() =>
			readRefundDetail(ctx, `ref_${uuid(404)}`),
		);

		expect(error.code).toBe("unknown_refund");
	});
});
