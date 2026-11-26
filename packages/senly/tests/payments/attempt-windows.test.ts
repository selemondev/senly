import { describe, expect, test } from "vitest";

import { openStkRound } from "@/core/payments/attempts/attempt-rounds";
import {
	attemptWindowAt,
	type AttemptWindowMs,
	promptWindowMs,
	transferWindowMs,
} from "@/core/payments/attempts/windows";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { stkPromptWindow } from "@/core/payments/stk-prompt-charge-check";
import type {
	InternalAdapter,
	PaymentAttemptInsert,
	PaymentAttemptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { createTestDarajaAdapter } from "@/test-support/daraja";

const WINDOW = {
	expiresAfterMs: 900_000,
	minExpiresAfterMs: 300_000,
	watchGraceMs: 3_600_000,
	minWatchGraceMs: 600_000,
};

describe("attempt windows", () => {
	test("a prompt window keeps the provider's lifetime and is watched at least until it expires", () => {
		expect(
			promptWindowMs({ promptExpiresAfterMs: 1_000, promptWatchAfterMs: 500 }),
		).toEqual({ expiresAfterMs: 1_000, watchAfterMs: 1_000 });
	});

	test("a provider with no prompt lifetime gives no window", () => {
		expect(
			promptWindowMs({ promptExpiresAfterMs: null, promptWatchAfterMs: null }),
		).toBeNull();
	});

	test("a crowded amount gets the 300 s reservation and 600 s grace", () => {
		expect(transferWindowMs(WINDOW, true)).toEqual({
			expiresAfterMs: 300_000,
			watchAfterMs: 900_000,
		});
	});

	test("a quiet amount gets the configured 900 s reservation and 3600 s grace", () => {
		expect(transferWindowMs(WINDOW, false)).toEqual({
			expiresAfterMs: 900_000,
			watchAfterMs: 4_500_000,
		});
	});

	test("a tunable below its minimum is raised to the minimum", () => {
		expect(
			transferWindowMs(
				{ ...WINDOW, expiresAfterMs: 1, watchGraceMs: 1 },
				false,
			),
		).toEqual({ expiresAfterMs: 300_000, watchAfterMs: 900_000 });
	});

	test("expires_at and watch_until count from the creation time", () => {
		expect(
			attemptWindowAt(new Date("2026-11-21T00:00:00.000Z"), {
				expiresAfterMs: 300_000,
				watchAfterMs: 86_400_000,
			}),
		).toEqual({
			expires_at: new Date("2026-11-21T00:05:00.000Z"),
			watch_until: new Date("2026-11-22T00:00:00.000Z"),
		});
	});

	test("openStkRound sets push-prompt expires_at and watch_until from adapter.describe().timing", async () => {
		const base = createTestDarajaAdapter();
		const customTiming = {
			...base.describe().timing,
			promptExpiresAfterMs: 42_000,
			promptWatchAfterMs: 120_000,
		};
		const customAdapter = {
			...base,
			describe: () => ({
				...base.describe(),
				timing: customTiming,
			}),
		};
		const registry = new ProviderRegistry().register(customAdapter);
		const createdAt = new Date("2026-11-21T00:00:00.000Z");
		let capturedWindow: AttemptWindowMs | undefined;

		// SAFETY: openStkRound only invokes adapter.transaction and the two attempt methods stubbed below.
		const adapter: DBAdapter = {
			transaction: async <R>(fn: (tx: DBAdapter) => Promise<R>) => fn(adapter),
		} as never;
		// SAFETY: openStkRound only calls lockPaymentAttemptsForIntent and createPaymentAttempt.
		const internalAdapter: InternalAdapter = {
			lockPaymentAttemptsForIntent: async () => [],
			createPaymentAttempt: async (
				data: PaymentAttemptInsert,
				options?: { window?: AttemptWindowMs },
			): Promise<PaymentAttemptRecord> => {
				capturedWindow = options?.window;
				const window = options?.window
					? attemptWindowAt(createdAt, options.window)
					: null;
				return {
					id: "pat_custom",
					payment_intent_id: data.payment_intent_id,
					provider: data.provider,
					network: data.network,
					account: data.account,
					flow: data.flow,
					status: data.status ?? "STARTED",
					reference: data.reference ?? null,
					provider_reference: null,
					link_reference: null,
					payer_type: data.payer_type ?? null,
					payer_identifier: data.payer_identifier ?? null,
					payer_hash: null,
					amount: data.amount,
					currency: data.currency,
					asset_id: data.asset_id,
					asset_symbol: data.asset_symbol,
					asset_decimals: data.asset_decimals,
					asset_unit: data.asset_unit,
					asset_amount: data.asset_amount,
					asset_offset: 0n,
					asset_amount_received: 0n,
					next_action: null,
					last_error: null,
					raw: data.raw ?? {},
					receipt_id: null,
					hint_reference: null,
					hint_checked_at: null,
					dunning_attempt: data.dunning_attempt ?? null,
					sent_at: null,
					checked_at: null,
					reconciliation_required_at: null,
					expires_at: window?.expires_at ?? null,
					watch_until: window?.watch_until ?? null,
					next_check_at: null,
					created_at: createdAt,
					updated_at: createdAt,
				};
			},
		} as never;

		const created = await openStkRound(
			{ adapter, internalAdapter, paymentRegistry: registry },
			{
				id: "pi_custom_timing",
				status: "PROCESSING",
				amount: 100_000,
				currency: "KES",
				phone_number: "+254708374149",
				provider: "DARAJA",
				provider_metadata: {},
				last_error: null,
			},
			{ dunningAttempt: null },
		);

		expect(capturedWindow).toEqual({
			expiresAfterMs: 42_000,
			watchAfterMs: 120_000,
		});
		expect(created.expires_at).toEqual(new Date("2026-11-21T00:00:42.000Z"));
		expect(created.watch_until).toEqual(new Date("2026-11-21T00:02:00.000Z"));
		expect(
			stkPromptWindow(
				{ created_at: createdAt, expires_at: null, watch_until: null },
				customTiming,
			),
		).toEqual({
			expires_at: new Date("2026-11-21T00:00:42.000Z"),
			watch_until: new Date("2026-11-21T00:02:00.000Z"),
		});
	});

	test("openStkRound leaves expires_at and watch_until null when adapter promptExpiresAfterMs is null", async () => {
		const base = createTestDarajaAdapter();
		const nullTiming = {
			...base.describe().timing,
			promptExpiresAfterMs: null,
			promptWatchAfterMs: null,
		};
		const customAdapter = {
			...base,
			describe: () => ({
				...base.describe(),
				timing: nullTiming,
			}),
		};
		const registry = new ProviderRegistry().register(customAdapter);
		const createdAt = new Date("2026-11-21T00:00:00.000Z");
		let capturedWindow: AttemptWindowMs | undefined;

		// SAFETY: openStkRound only invokes adapter.transaction and the two attempt methods stubbed below.
		const adapter: DBAdapter = {
			transaction: async <R>(fn: (tx: DBAdapter) => Promise<R>) => fn(adapter),
		} as never;
		// SAFETY: openStkRound only calls lockPaymentAttemptsForIntent and createPaymentAttempt.
		const internalAdapter: InternalAdapter = {
			lockPaymentAttemptsForIntent: async () => [],
			createPaymentAttempt: async (
				data: PaymentAttemptInsert,
				options?: { window?: AttemptWindowMs },
			): Promise<PaymentAttemptRecord> => {
				capturedWindow = options?.window;
				return {
					id: "pat_null_timing",
					payment_intent_id: data.payment_intent_id,
					provider: data.provider,
					network: data.network,
					account: data.account,
					flow: data.flow,
					status: data.status ?? "STARTED",
					reference: data.reference ?? null,
					provider_reference: null,
					link_reference: null,
					payer_type: data.payer_type ?? null,
					payer_identifier: data.payer_identifier ?? null,
					payer_hash: null,
					amount: data.amount,
					currency: data.currency,
					asset_id: data.asset_id,
					asset_symbol: data.asset_symbol,
					asset_decimals: data.asset_decimals,
					asset_unit: data.asset_unit,
					asset_amount: data.asset_amount,
					asset_offset: 0n,
					asset_amount_received: 0n,
					next_action: null,
					last_error: null,
					raw: data.raw ?? {},
					receipt_id: null,
					hint_reference: null,
					hint_checked_at: null,
					dunning_attempt: data.dunning_attempt ?? null,
					sent_at: null,
					checked_at: null,
					reconciliation_required_at: null,
					expires_at: null,
					watch_until: null,
					next_check_at: null,
					created_at: createdAt,
					updated_at: createdAt,
				};
			},
		} as never;

		const created = await openStkRound(
			{ adapter, internalAdapter, paymentRegistry: registry },
			{
				id: "pi_null_timing",
				status: "PROCESSING",
				amount: 100_000,
				currency: "KES",
				phone_number: "+254708374149",
				provider: "DARAJA",
				provider_metadata: {},
				last_error: null,
			},
			{ dunningAttempt: null },
		);

		expect(capturedWindow).toBeUndefined();
		expect(created.expires_at).toBeNull();
		expect(created.watch_until).toBeNull();
		expect(
			stkPromptWindow(
				{ created_at: createdAt, expires_at: null, watch_until: null },
				nullTiming,
			),
		).toBeNull();
	});
});
