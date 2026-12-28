import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { getCurrentAdapter, runWithTransaction } from "@/core/context";
import { SUPERSEDED_PAYMENT_RECOVERY_MS } from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	createTimestampPair,
	integerDecimal,
} from "@/core/db/adapters/internal/adapter-shared";
import { paymentAttemptResponse } from "@/core/db/adapters/internal/responses/billing";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	attemptWindowAt,
	promptWindowMs,
} from "@/core/payments/attempts/windows";
import { receiptHintKey } from "@/core/payments/receipt-hint-key";
import type {
	InternalAdapter,
	PaymentAttemptFlow,
	PaymentAttemptRecord,
	PaymentAttemptStatus,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbPaymentAttempt,
	DbPaymentIntent,
} from "@/core/types/db/schema/db";
import { DEFAULT_VERSION } from "@/core/utils/version";

type PaymentAttemptsMethodKeys =
	| "createPaymentAttempt"
	| "findPaymentAttempt"
	| "findDuePaymentAttemptChecks"
	| "findPaymentAttemptByProviderReference"
	| "listPaymentAttemptsForIntent"
	| "listPaymentAttemptsForIntents"
	| "lockPaymentAttemptsForIntent"
	| "findLatestPaymentAttempts"
	| "updatePaymentAttemptStatusIfCurrent"
	| "extendLivePayerTransferAttemptsForNetwork"
	| "extendAttemptWatchUntil";

const byCreation = (a: PaymentAttemptRecord, b: PaymentAttemptRecord) =>
	a.created_at.getTime() - b.created_at.getTime() ||
	(a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const SETTLED: Partial<Record<PaymentAttemptStatus, true>> = {
	SUCCEEDED: true,
	SUCCEEDED_LATE: true,
};

type AssetAmountColumn =
	| "asset_amount"
	| "asset_offset"
	| "asset_amount_received";

const assetAmount = (row: DbPaymentAttempt, column: AssetAmountColumn) =>
	integerDecimal("payment_attempts", column, row[column]);

export const paymentAttemptRecord = (
	row: DbPaymentAttempt,
): PaymentAttemptRecord => ({
	id: addPrefix("payment_attempts", row.id),
	payment_intent_id: addPrefix("payment_intents", row.payment_intent_id),
	provider: row.provider,
	network: row.network,
	account: row.account,
	// SAFETY: the payment_attempt_flow enum allows only PaymentAttemptFlow values.
	flow: row.flow as PaymentAttemptFlow,
	// SAFETY: the payment_attempt_status enum allows only PaymentAttemptStatus values.
	status: row.status as PaymentAttemptStatus,
	reference: row.reference,
	provider_reference: row.provider_reference,
	link_reference: row.link_reference,
	payer_type: row.payer_type,
	payer_identifier: row.payer_identifier,
	payer_hash: row.payer_hash,
	claimed_payer: row.claimed_payer ?? null,
	payer_removed_at: row.payer_removed_at,
	amount: row.amount,
	currency: row.currency,
	asset_id: row.asset_id,
	asset_symbol: row.asset_symbol,
	asset_decimals: row.asset_decimals,
	asset_unit: row.asset_unit,
	asset_amount: assetAmount(row, "asset_amount"),
	asset_offset: assetAmount(row, "asset_offset"),
	asset_amount_received: assetAmount(row, "asset_amount_received"),
	next_action: row.next_action,
	last_error: row.last_error,
	raw: row.raw,
	receipt_id:
		row.receipt_id === null
			? null
			: addPrefix("payment_receipts", row.receipt_id),
	hint_reference: row.hint_reference,
	hint_checked_at: row.hint_checked_at,
	dunning_attempt: row.dunning_attempt,
	sent_at: row.sent_at,
	checked_at: row.checked_at,
	reconciliation_required_at: row.reconciliation_required_at,
	expires_at: row.expires_at,
	watch_until: row.watch_until,
	next_check_at: row.next_check_at,
	created_at: row.created_at,
	updated_at: row.updated_at,
});

const ATTEMPT_LOOKUP_CHUNK = 500;

export const latestAttemptsOf = async (
	findMany: AdapterContext["findMany"],
	intents: readonly DbPaymentIntent[],
): Promise<Map<string, PaymentAttemptRecord>> => {
	const latest = new Map<string, PaymentAttemptRecord>();
	const attemptIds = [
		...new Set(
			intents.flatMap((row) =>
				row.latest_attempt_id === null ? [] : [row.latest_attempt_id],
			),
		),
	];
	for (
		let offset = 0;
		offset < attemptIds.length;
		offset += ATTEMPT_LOOKUP_CHUNK
	) {
		const chunk = attemptIds.slice(offset, offset + ATTEMPT_LOOKUP_CHUNK);
		const attempts = await findMany(
			"payment_attempts",
			[{ field: "id", value: chunk, operator: "in" }],
			{ limit: chunk.length },
		);
		for (const row of attempts) {
			const attempt = paymentAttemptRecord(row);
			latest.set(attempt.payment_intent_id, attempt);
		}
	}
	return latest;
};

export const createPaymentAttemptsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentAttemptsMethodKeys> => {
	const {
		adapter,
		checkPaymentInstanceMode,
		create,
		findAll,
		findMany,
		findOne,
		guardPaymentInstanceMode,
		internalAdapter,
		options: adapterOptions,
		update,
		stampTestOnTwinSettle,
	} = ctx;

	const emitAttemptEvent = async (
		type:
			| typeof EventsEnum.PAYMENT_ATTEMPT_CREATED
			| typeof EventsEnum.PAYMENT_ATTEMPT_SUCCEEDED
			| typeof EventsEnum.PAYMENT_ATTEMPT_FAILED
			| typeof EventsEnum.PAYMENT_ATTEMPT_SUPERSEDED,
		attempt: PaymentAttemptRecord,
	) => {
		const serialized = paymentAttemptResponse(
			attempt,
			adapterOptions.paymentErrorRegistry?.(),
		);
		const apiVersion = adapterOptions.apiVersion ?? DEFAULT_VERSION;
		const idempotencyKey = generateEventIdempotencyKey(
			type,
			`${stripPrefix(attempt.id)}:${attempt.status}`,
		);
		if (type === EventsEnum.PAYMENT_ATTEMPT_FAILED) {
			const failedData = {
				payment_attempt: serialized,
				// SAFETY: PaymentAttemptResponse["last_error"] matches the payment_attempt.failed event error schema.
				error: serialized.last_error as never,
			};
			const created = await internalAdapter.createEvent({
				type,
				data: failedData,
				object_type: "payment_attempt",
				object_id: attempt.id,
				api_version: apiVersion,
				idempotency_key: idempotencyKey,
			});
			await adapterOptions.onInternalEventCreated?.(created);
			return;
		}
		const created = await internalAdapter.createEvent({
			type,
			data: { payment_attempt: serialized },
			object_type: "payment_attempt",
			object_id: attempt.id,
			api_version: apiVersion,
			idempotency_key: idempotencyKey,
		});
		await adapterOptions.onInternalEventCreated?.(created);
	};

	const windowStart = async (paymentIntentId: string): Promise<Date> => {
		const intent = await findOne("payment_intents", [
			{ field: "id", value: stripPrefix(paymentIntentId) },
		]);
		const clock = intent?.test_clock_id
			? await findOne("test_clocks", [
					{ field: "id", value: intent.test_clock_id },
				])
			: null;
		return clock
			? new Date(clock.frozen_time.getTime())
			: (await getCurrentAdapter(adapter)).now();
	};

	return {
		createPaymentAttempt: async (data, options) => {
			const { asset_amount, asset_offset, asset_amount_received, ...rest } =
				data;
			const stamps = createTimestampPair();
			return runWithTransaction(
				adapter,
				async () => {
					await guardPaymentInstanceMode(rest.payment_intent_id, {
						provider: rest.provider,
						network: rest.network,
						pinIfMissing: true,
					});
					// Locking the intent first costs a row lock, but MySQL would otherwise deadlock two attempts upgrading the insert's shared parent lock.
					await internalAdapter.lockPaymentIntent(rest.payment_intent_id);
					const promptTiming =
						rest.flow === "PUSH_PROMPT" && !rest.watch_until
							? (adapterOptions.paymentRegistry?.().timing(rest.provider) ??
								adapterOptions.promptTiming?.(rest.provider, null) ??
								null)
							: null;
					const windowMs =
						options?.window ??
						(promptTiming ? promptWindowMs(promptTiming) : null);
					const window = windowMs
						? attemptWindowAt(
								await windowStart(rest.payment_intent_id),
								windowMs,
							)
						: null;
					const expiresAt =
						(options?.window ? window?.expires_at : undefined) ??
						rest.expires_at ??
						window?.expires_at ??
						null;
					const parsedNextAction = z
						.looseObject({
							expires_at: z.number().nullable().optional(),
						})
						.safeParse(rest.next_action);
					const nextAction =
						parsedNextAction.success &&
						(parsedNextAction.data.expires_at === undefined ||
							parsedNextAction.data.expires_at === null)
							? {
									...parsedNextAction.data,
									expires_at: expiresAt
										? Math.floor(expiresAt.getTime() / 1000)
										: null,
								}
							: rest.next_action;
					const attempt = paymentAttemptRecord(
						await create("payment_attempts", {
							...rest,
							next_action: nextAction,
							expires_at: expiresAt,
							watch_until: window?.watch_until ?? rest.watch_until,
							asset_amount: asset_amount.toString(),
							asset_offset: asset_offset?.toString(),
							asset_amount_received: asset_amount_received?.toString(),
							hint_key: receiptHintKey(rest.hint_reference ?? null),
							...stamps,
						}),
					);
					await internalAdapter.setPaymentIntentLatestAttempt(
						attempt.payment_intent_id,
						attempt.id,
					);
					await emitAttemptEvent(EventsEnum.PAYMENT_ATTEMPT_CREATED, attempt);
					if (SETTLED[attempt.status]) {
						await emitAttemptEvent(
							EventsEnum.PAYMENT_ATTEMPT_SUCCEEDED,
							attempt,
						);
						await stampTestOnTwinSettle(attempt.payment_intent_id);
					} else if (attempt.status === "FAILED") {
						await emitAttemptEvent(EventsEnum.PAYMENT_ATTEMPT_FAILED, attempt);
					} else if (attempt.status === "SUPERSEDED") {
						await emitAttemptEvent(
							EventsEnum.PAYMENT_ATTEMPT_SUPERSEDED,
							attempt,
						);
					}
					return attempt;
				},
				{ requireTransaction: true },
			);
		},

		findPaymentAttempt: async (attemptId) => {
			const row = await findOne("payment_attempts", [
				{ field: "id", value: attemptId },
			]);
			return row ? paymentAttemptRecord(row) : null;
		},

		findDuePaymentAttemptChecks: async (asOf, limit) => {
			const due: Where[] = [
				{ field: "next_check_at", value: asOf, operator: "lte" },
				{
					field: "payment_intent_id",
					operator: "in",
					value: {
						model: "payment_intents",
						field: "id",
						where: [{ field: "test_clock_id", value: null }],
					},
				},
			];
			const findDue = (where: Where[]) =>
				findMany("payment_attempts", [...due, ...where], {
					limit,
					sortBy: { field: "next_check_at", direction: "asc" },
				});
			const [active, closed] = await Promise.all([
				findDue([
					{
						field: "status",
						value: ["STARTED", "PENDING", "OUTCOME_UNKNOWN"],
						operator: "in",
					},
				]),
				findDue([
					{ field: "status", value: ["FAILED", "SUPERSEDED"], operator: "in" },
					{
						field: "reconciliation_required_at",
						value: new Date(asOf.getTime() - SUPERSEDED_PAYMENT_RECOVERY_MS),
						operator: "gte",
					},
					{ field: "provider_reference", value: null, operator: "ne" },
					{ field: "receipt_id", value: null },
					{ field: "payer_removed_at", value: null },
				]),
			]);
			const attempts = new Map(
				[...active, ...closed].map((row) => [row.id, row]),
			);
			return [...attempts.values()]
				.sort((a, b) => a.next_check_at!.getTime() - b.next_check_at!.getTime())
				.slice(0, limit)
				.map(paymentAttemptRecord);
		},

		findPaymentAttemptByProviderReference: async (
			provider,
			providerReference,
		) => {
			const row = await findOne("payment_attempts", [
				{ field: "provider", value: provider },
				{ field: "provider_reference", value: providerReference },
			]);
			return row ? paymentAttemptRecord(row) : null;
		},

		listPaymentAttemptsForIntent: async (paymentIntentId) => {
			const rows = await findAll("payment_attempts", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			return rows.map(paymentAttemptRecord).sort(byCreation);
		},

		listPaymentAttemptsForIntents: async (paymentIntentIds) => {
			const uniqueIds = [
				...new Set(
					paymentIntentIds.map((id) => addPrefix("payment_intents", id)),
				),
			];
			const byIntent = new Map<string, PaymentAttemptRecord[]>(
				uniqueIds.map((id) => [id, []]),
			);
			for (
				let offset = 0;
				offset < uniqueIds.length;
				offset += ATTEMPT_LOOKUP_CHUNK
			) {
				const rows = await findAll("payment_attempts", [
					{
						field: "payment_intent_id",
						value: uniqueIds.slice(offset, offset + ATTEMPT_LOOKUP_CHUNK),
						operator: "in",
					},
				]);
				for (const row of rows) {
					const attempt = paymentAttemptRecord(row);
					byIntent.get(attempt.payment_intent_id)?.push(attempt);
				}
			}
			for (const attempts of byIntent.values()) attempts.sort(byCreation);
			return byIntent;
		},

		lockPaymentAttemptsForIntent: async (paymentIntentId) => {
			const rows = await findAll(
				"payment_attempts",
				[{ field: "payment_intent_id", value: paymentIntentId }],
				{ lock: "update" },
			);
			return rows.map(paymentAttemptRecord).sort(byCreation);
		},

		findLatestPaymentAttempts: async (paymentIntentIds) => {
			if (paymentIntentIds.length === 0) return new Map();
			const uniqueIds = [...new Set(paymentIntentIds)];
			const intents: DbPaymentIntent[] = [];
			for (
				let offset = 0;
				offset < uniqueIds.length;
				offset += ATTEMPT_LOOKUP_CHUNK
			) {
				const chunk = uniqueIds.slice(offset, offset + ATTEMPT_LOOKUP_CHUNK);
				intents.push(
					...(await findMany(
						"payment_intents",
						[{ field: "id", value: chunk, operator: "in" }],
						{ limit: chunk.length },
					)),
				);
			}
			return latestAttemptsOf(findMany, intents);
		},

		updatePaymentAttemptStatusIfCurrent: async (
			attemptId,
			currentStatuses,
			data,
		) =>
			runWithTransaction(adapter, async () => {
				const existing = await findOne("payment_attempts", [
					{ field: "id", value: attemptId },
				]);
				await checkPaymentInstanceMode(
					async () => existing?.payment_intent_id,
					async () =>
						existing
							? { provider: existing.provider, network: existing.network }
							: null,
				);
				const { asset_amount_received, ...restData } = data;
				const dbPatch = {
					...restData,
					...(asset_amount_received !== undefined && {
						asset_amount_received: asset_amount_received.toString(),
					}),
					...(data.hint_reference !== undefined && {
						hint_key: receiptHintKey(data.hint_reference),
					}),
				};
				const row = await update(
					"payment_attempts",
					[
						{ field: "id", value: attemptId },
						{ field: "status", value: currentStatuses, operator: "in" },
					],
					dbPatch,
				);
				if (!row) return null;
				const attempt = paymentAttemptRecord(row);
				if (existing && existing.status !== attempt.status) {
					if (SETTLED[attempt.status]) {
						await emitAttemptEvent(
							EventsEnum.PAYMENT_ATTEMPT_SUCCEEDED,
							attempt,
						);
					} else if (attempt.status === "FAILED") {
						await emitAttemptEvent(EventsEnum.PAYMENT_ATTEMPT_FAILED, attempt);
					} else if (attempt.status === "SUPERSEDED") {
						await emitAttemptEvent(
							EventsEnum.PAYMENT_ATTEMPT_SUPERSEDED,
							attempt,
						);
					}
				}
				if (SETTLED[attempt.status]) {
					await stampTestOnTwinSettle(attempt.payment_intent_id);
				}
				return attempt;
			}),

		extendLivePayerTransferAttemptsForNetwork: async (
			provider,
			network,
			durationMs,
			createdBefore,
		) => {
			if (durationMs <= 0) return [];
			return runWithTransaction(adapter, async () => {
				const rows = await findAll(
					"payment_attempts",
					[
						{ field: "provider", value: provider },
						{ field: "network", value: network },
						{ field: "flow", value: "PAYER_TRANSFER" },
						{
							field: "status",
							value: ["STARTED", "PENDING", "OUTCOME_UNKNOWN"],
							operator: "in",
						},
						{
							field: "created_at",
							value: createdBefore,
							operator: "lte",
						},
					],
					{ lock: "update" },
				);
				const updated: PaymentAttemptRecord[] = [];
				for (const row of rows) {
					const nextExpiresAt =
						row.expires_at !== null
							? new Date(row.expires_at.getTime() + durationMs)
							: null;
					const nextWatchUntil =
						row.watch_until !== null
							? new Date(row.watch_until.getTime() + durationMs)
							: null;
					const parsedNextAction = z
						.looseObject({
							expires_at: z.number().nullable().optional(),
						})
						.safeParse(row.next_action);
					const nextAction =
						parsedNextAction.success && nextExpiresAt !== null
							? {
									...parsedNextAction.data,
									expires_at: Math.floor(nextExpiresAt.getTime() / 1000),
								}
							: row.next_action;
					const saved = await update(
						"payment_attempts",
						[{ field: "id", value: row.id }],
						{
							expires_at: nextExpiresAt,
							watch_until: nextWatchUntil,
							next_action: nextAction,
						},
					);
					if (saved) updated.push(paymentAttemptRecord(saved));
				}
				return updated;
			});
		},

		extendAttemptWatchUntil: async (attemptId, minWatchUntil) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_attempts",
					[
						{ field: "id", value: attemptId },
						{
							field: "status",
							value: ["STARTED", "PENDING", "OUTCOME_UNKNOWN"],
							operator: "in",
						},
					],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				if (
					row.watch_until !== null &&
					row.watch_until.getTime() >= minWatchUntil.getTime()
				) {
					return paymentAttemptRecord(row);
				}
				const saved = await update(
					"payment_attempts",
					[{ field: "id", value: row.id }],
					{ watch_until: minWatchUntil },
				);
				return saved ? paymentAttemptRecord(saved) : null;
			}),
	};
};
