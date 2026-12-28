import { describe, expect, it } from "vitest";

import type { DomainContext } from "../src/lanes/domain";
import { correlationSearchQuerySchema } from "../src/lanes/domain/contract";
import {
	readCorrelationSearch,
	toProviderCallbackListRows,
} from "../src/lanes/domain/read";
import type { PayoutRow, ProviderCallbackRow } from "../src/lanes/domain/read";

const uuid = (tail: number): string =>
	`00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;

const callbackRow = (
	tail: number,
	patch: Partial<ProviderCallbackRow> = {},
): ProviderCallbackRow => ({
	id: uuid(tail),
	provider: "DARAJA",
	currency: "KES",
	route: "/daraja/callback",
	kind: "stk",
	source_ip: "196.201.214.200",
	headers: { "content-type": "application/json" },
	token_present: true,
	body: null,
	body_bytes: 0,
	body_sha256: null,
	body_truncated: false,
	http_status: 200,
	response_body: null,
	outcome: "processed",
	outcome_code: null,
	provider_code: null,
	provider_reference: null,
	receipt_number: null,
	amount: null,
	payment_intent_id: null,
	refund_id: null,
	payment_receipt_id: null,
	provider_event_record_id: null,
	duration_ms: 12,
	created_at: new Date("2026-11-13T12:00:00.000Z"),
	processed_at: null,
	updated_at: new Date("2026-11-13T12:00:01.000Z"),
	...patch,
});

const payoutRow = (tail: number, patch: Partial<PayoutRow>): PayoutRow => ({
	id: uuid(tail),
	provider: "DARAJA",
	customer_id: uuid(900),
	amount: 150_000,
	currency: "KES",
	status: "SUCCEEDED",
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

type Seed = {
	callbacks?: ProviderCallbackRow[];
	payouts?: PayoutRow[];
	receipts?: Array<{
		id: string;
		payment_intent_id: string | null;
		created_at: Date;
	}>;
	intents?: Record<string, { id: string; status: string; created_at: number }>;
	transactions?: Array<{
		id: string;
		status: string;
		provider: string;
		provider_reference: string;
		payment_intent_id: string;
		created_at: Date;
	}>;
};

const contextOver = (seed: Seed) => {
	const wheres: Array<{ model: string; where: unknown }> = [];
	// SAFETY: partial DomainContext test double implementing only the adapter and internalAdapter methods called by callback reads and correlation search.
	const ctx: DomainContext = {
		adapter: {
			findMany: async (data: { model: string; where?: unknown }) => {
				wheres.push({ model: data.model, where: data.where });
				if (data.model === "provider_callbacks") return seed.callbacks ?? [];
				if (data.model === "payouts") return seed.payouts ?? [];
				if (data.model === "payment_receipts") return seed.receipts ?? [];
				if (data.model === "transactions") return seed.transactions ?? [];
				return [];
			},
		},
		internalAdapter: {
			findPaymentAttemptByProviderReference: async (
				_provider: string,
				value: string,
			) => {
				const intent = seed.intents?.[value];
				return intent ? { payment_intent_id: intent.id } : null;
			},
			findPaymentIntentById: async (id: string) =>
				Object.values(seed.intents ?? {}).find((intent) => intent.id === id) ??
				null,
		},
	} as never;
	return { ctx, wheres };
};

const stkBody = {
	Body: {
		stkCallback: {
			ResultCode: 1032,
			ResultDesc: "Request cancelled by user",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 100 },
					{ Name: "PhoneNumber", Value: "****678" },
				],
			},
		},
	},
};

const listRows = async (seed: Seed) => {
	const { ctx } = contextOver(seed);
	const rows = seed.callbacks ?? [];
	return toProviderCallbackListRows(ctx, rows);
};

describe("studio callback list rows", () => {
	it("reads the result description and masked phone out of the stored body", async () => {
		const data = await listRows({
			callbacks: [
				callbackRow(1, {
					body: stkBody,
					provider_code: "1032",
					provider_reference: "ws_CO_0001",
					payment_intent_id: uuid(50),
				}),
			],
		});
		expect(data[0]).toMatchObject({
			providerCode: "1032",
			resultDescription: "Request cancelled by user",
			phone: "****678",
			httpStatus: 200,
			durationMs: 12,
			object: { type: "payment_intent", id: `pi_${uuid(50)}` },
		});
	});

	it("leaves description and phone empty when no body was stored", async () => {
		const data = await listRows({ callbacks: [callbackRow(2)] });
		expect(data[0]).toMatchObject({
			resultDescription: null,
			phone: null,
			object: null,
		});
	});

	it("only links a callback to its own provider's payout and masks raw payer digits", async () => {
		const callbacks = [
			callbackRow(9, {
				provider_reference: "shared",
				body: { PhoneNumber: 254712345678 },
			}),
			callbackRow(10, { provider: "OTHER", provider_reference: "shared" }),
		];
		const rows = await listRows({
			callbacks,
			payouts: [payoutRow(77, { originator_conversation_id: "shared" })],
		});
		expect(rows[1]?.object).toBeNull();
		expect(rows[0]?.object).toEqual({ type: "payout", id: `po_${uuid(77)}` });
		expect(rows[0]?.phone).toBe("••••5678");
	});
	it("never returns an unmasked number as a callback payer", async () => {
		const rows = await listRows({
			callbacks: [callbackRow(11, { body: { MSISDN: "+254712345678" } })],
		});
		expect(rows[0]?.phone).toBe("••••5678");
	});
	it("links a B2C result to the payout with the same originator conversation id", async () => {
		const data = await listRows({
			callbacks: [
				callbackRow(3, {
					kind: "b2c_result",
					provider_reference: "orig-77",
					provider_code: "0",
				}),
			],
			payouts: [payoutRow(77, { originator_conversation_id: "orig-77" })],
		});
		expect(data[0]?.object).toEqual({ type: "payout", id: `po_${uuid(77)}` });
	});

	it("prefers the receipt over the funding intent for a matched C2B confirmation", async () => {
		const data = await listRows({
			callbacks: [
				callbackRow(4, {
					kind: "c2b_confirmation",
					payment_receipt_id: uuid(60),
					payment_intent_id: uuid(61),
				}),
			],
		});
		expect(data[0]?.object).toEqual({ type: "receipt", id: uuid(60) });
	});
});

describe("studio correlation search", () => {
	it("rejects terms shorter than six characters", () => {
		expect(correlationSearchQuerySchema.safeParse({ q: "SLK12" }).success).toBe(
			false,
		);
		expect(
			correlationSearchQuerySchema.safeParse({ q: "SLK123" }).success,
		).toBe(true);
	});

	it("finds the intent, callback and transaction behind a CheckoutRequestID", async () => {
		const intentId = `pi_${uuid(50)}`;
		const { ctx } = contextOver({
			intents: {
				ws_CO_0001: {
					id: intentId,
					status: "SUCCEEDED",
					created_at: 1_790_000_000,
				},
			},
			transactions: [
				{
					id: uuid(70),
					status: "COMPLETED",
					provider: "DARAJA",
					provider_reference: "ws_CO_0001",
					payment_intent_id: uuid(50),
					created_at: new Date(1_790_000_001_000),
				},
			],
			callbacks: [
				callbackRow(1, {
					provider_reference: "ws_CO_0001",
					payment_intent_id: uuid(50),
				}),
			],
		});
		const result = await readCorrelationSearch(ctx, { q: "ws_CO_0001" });
		expect(result.hits.map((hit) => [hit.type, hit.matchedOn]).sort()).toEqual([
			["payment_intent", "checkout_request_id"],
			["transaction", "checkout_request_id"],
		]);
	});

	it("keeps transactions with the same reference from different historical providers distinct", async () => {
		const { ctx, wheres } = contextOver({
			transactions: ["shop", "retired"].map((provider, index) => ({
				id: uuid(70 + index),
				provider,
				provider_reference: "shared",
				payment_intent_id: uuid(50 + index),
				created_at: new Date("2026-11-13T12:00:00.000Z"),
				status: "COMPLETED",
			})),
		});
		const { hits } = await readCorrelationSearch(ctx, { q: "shared" });
		expect(hits.map((hit) => hit.id)).toEqual([
			`txn_${uuid(70)}`,
			`txn_${uuid(71)}`,
		]);
		expect(wheres).toContainEqual({
			model: "transactions",
			where: [
				{
					field: "provider_reference",
					operator: "in",
					value: ["shared", "SHARED"],
				},
			],
		});
	});

	it("finds the receipt and linked intent behind an M-PESA receipt", async () => {
		const { ctx } = contextOver({
			intents: {
				x: {
					id: `pi_${uuid(50)}`,
					status: "SUCCEEDED",
					created_at: 1_790_000_000,
				},
			},
			callbacks: [
				callbackRow(1, {
					kind: "c2b_confirmation",
					provider_reference: "SLK4AAAA01",
					receipt_number: "SLK4AAAA01",
					payment_intent_id: uuid(50),
				}),
			],
			receipts: [
				{
					id: uuid(80),
					payment_intent_id: uuid(50),
					created_at: new Date("2026-11-13T12:00:00.000Z"),
				},
			],
		});
		const result = await readCorrelationSearch(ctx, { q: "slk4aaaa01" });
		expect(result.hits.map((hit) => [hit.type, hit.matchedOn]).sort()).toEqual([
			["payment_intent", "linked"],
			["receipt", "provider_receipt"],
		]);
	});

	it("finds the payout behind a B2C ConversationID", async () => {
		const { ctx } = contextOver({
			payouts: [
				payoutRow(9, {
					originator_conversation_id: "orig-9",
					conversation_id: "AG_2026_conv",
				}),
			],
			callbacks: [
				callbackRow(6, { kind: "b2c_result", provider_reference: "orig-9" }),
			],
		});
		const result = await readCorrelationSearch(ctx, { q: "AG_2026_conv" });
		expect(result.hits.map((hit) => [hit.type, hit.matchedOn]).sort()).toEqual([
			["payout", "conversation_id"],
		]);
	});

	it("returns no hits for an unknown term", async () => {
		const { ctx } = contextOver({});
		const result = await readCorrelationSearch(ctx, { q: "NOSUCH123" });
		expect(result).toEqual({ term: "NOSUCH123", hits: [] });
	});
});
