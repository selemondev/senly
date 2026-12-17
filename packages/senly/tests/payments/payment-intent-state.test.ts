import { describe, expect, test } from "vitest";

import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { latestAttemptsOf } from "@/core/db/adapters/internal/payment-attempts";
import {
	mergeIntentUserMetadata,
	storedIntentPhone,
	storedIntentProvider,
	stripIntentInternalMetadata,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import type {
	DbPaymentAttempt,
	DbPaymentIntent,
} from "@/core/types/db/schema/db";
import { partialFake } from "@/test-support/partial-fake";

describe("latestAttemptsOf", () => {
	test("hydrates more than 100 intents with explicit per-chunk limits", async () => {
		const count = 620;
		const intents: DbPaymentIntent[] = [];
		const attemptRows = new Map<string, DbPaymentAttempt>();
		const now = new Date("2026-11-20T09:00:00.000Z");

		for (let i = 0; i < count; i += 1) {
			const suffix = i.toString(16).padStart(12, "0");
			const intentId = `019a0000-0000-7000-8000-${suffix}`;
			const attemptId = `019b0000-0000-7000-8000-${suffix}`;
			intents.push(
				partialFake<DbPaymentIntent>({
					id: intentId,
					latest_attempt_id: attemptId,
				}),
			);
			attemptRows.set(
				attemptId,
				partialFake<DbPaymentAttempt>({
					id: attemptId,
					payment_intent_id: intentId,
					provider: "DARAJA",
					network: "mpesa",
					account: "174379",
					flow: "PUSH_PROMPT",
					status: "PENDING",
					reference: `pi_${intentId}`,
					provider_reference: `ws_CO_${i}`,
					link_reference: null,
					payer_type: "phone",
					payer_identifier: "254708374149",
					payer_hash: null,
					amount: 150_000,
					currency: "KES",
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: "150000",
					asset_offset: "0",
					asset_amount_received: "0",
					next_action: null,
					last_error: null,
					raw: {},
					receipt_id: null,
					hint_reference: null,
					hint_checked_at: null,
					dunning_attempt: null,
					sent_at: null,
					checked_at: null,
					reconciliation_required_at: null,
					expires_at: null,
					watch_until: null,
					next_check_at: null,
					created_at: now,
					updated_at: now,
				}),
			);
		}

		const calls: Array<{ count: number; limit: number | undefined }> = [];
		const findMany = partialFake<AdapterContext["findMany"]>(
			async (_model, where, options) => {
				const value = where?.[0]?.value;
				const ids = Array.isArray(value) ? value : [];
				calls.push({ count: ids.length, limit: options?.limit });
				const cap = options?.limit ?? 100;
				return ids.slice(0, cap).flatMap((id) => {
					const row = attemptRows.get(String(id));
					return row ? [row] : [];
				});
			},
		);

		const map = await latestAttemptsOf(findMany, intents);
		expect(calls).toEqual([
			{ count: 500, limit: 500 },
			{ count: 120, limit: 120 },
		]);
		expect(map.size).toBe(count);
		expect(map.get(`pi_${intents[619]!.id}`)?.provider_reference).toBe(
			"ws_CO_619",
		);
	});
});

describe("mergeIntentUserMetadata", () => {
	test("ignores caller-supplied _senly_* keys and preserves internal payer metadata", () => {
		const merged = mergeIntentUserMetadata(
			{
				_senly_phone_number: "+254708374149",
				_senly_provider: "DARAJA",
				order_id: "old",
			},
			{
				_senly_phone_number: "not-a-phone",
				_senly_provider: "FAKE",
				order_id: "1",
			},
		);

		expect(storedIntentPhone(merged)).toBe("+254708374149");
		expect(storedIntentProvider(merged)).toBe("DARAJA");
		expect(stripIntentInternalMetadata(merged)).toEqual({ order_id: "1" });
	});
});
