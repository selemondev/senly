import { describe, expect, test } from "vitest";

import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { latestAttemptsOf } from "@/core/db/adapters/internal/payment-attempts";
import {
	mergeAttemptRawWithProviderMetadata,
	mergeIntentUserMetadata,
	resolvedIntentProvider,
	storedIntentPhone,
	storedIntentProvider,
	stripIntentInternalMetadata,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import {
	attemptProviderMetadata,
	providerOfIntent,
	readIntentProviderState,
} from "@/core/payments/attempts/intent-provider-state";
import type { PaymentAttemptRecord } from "@/core/types/context";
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

describe("payment intent ownership", () => {
	test("leaves an intent unassigned until a provider is recorded", async () => {
		const reader = {
			findLatestPaymentAttempts: async () =>
				new Map<string, PaymentAttemptRecord>(),
			findPaymentIntentPayer: async () => ({
				phone_number: "+254708374149",
				provider: null,
			}),
		};
		expect(
			(await readIntentProviderState(reader, "pi_pending")).provider,
		).toBeNull();
		expect(await providerOfIntent(reader, "pi_pending")).toBeNull();
		expect(resolvedIntentProvider({}, undefined)).toBeNull();
		expect(resolvedIntentProvider({ _senly_provider: "shop" }, undefined)).toBe(
			"shop",
		);
	});

	test("only reconstructs a checkout request for historical Daraja prompts", () => {
		const attempt = {
			flow: "PUSH_PROMPT",
			provider: "bank",
			provider_reference: "reference",
			raw: { initiation_attempt: 2 },
		} as const;
		expect(attemptProviderMetadata(attempt)).toBeNull();
		const historical = { ...attempt, provider: "DARAJA" };
		expect(attemptProviderMetadata(historical)).toEqual({
			checkout_request_id: "reference",
		});
		expect(
			attemptProviderMetadata({
				...historical,
				raw: { checkout_request_id: "original" },
			}),
		).toEqual({ checkout_request_id: "original" });
		expect(
			attemptProviderMetadata({
				...historical,
				raw: { configured_charge: "private" },
			}),
		).toBeNull();
	});

	test("preserves private delivery state when replacing provider metadata", () => {
		const raw = mergeAttemptRawWithProviderMetadata(
			{ charge_delivery: "pending", previous: "reference" },
			{ receipt: "new" },
		);
		expect(raw).toEqual({ charge_delivery: "pending", receipt: "new" });
		expect(
			attemptProviderMetadata({
				raw,
				provider: "bank",
				flow: "PUSH_PROMPT",
				provider_reference: null,
			}),
		).toEqual({ receipt: "new" });
	});
});
