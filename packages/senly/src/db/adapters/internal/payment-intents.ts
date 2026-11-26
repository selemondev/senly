import { SenlyError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import type { Currency } from "@senly/shared";
import { InvoiceStatus, PaymentIntentStatus } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { SUPERSEDED_PAYMENT_RECOVERY_MS } from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	CONFIRMABLE_PAYMENT_INTENT_STATUSES,
	UPDATABLE_PAYMENT_INTENT_STATUSES,
} from "@/core/db/adapters/internal/adapter-statuses";
import { latestAttemptsOf } from "@/core/db/adapters/internal/payment-attempts";
import { paymentIntentResponse } from "@/core/db/adapters/internal/responses/billing";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	claimStkSend,
	openStkRound,
	readAttemptRound,
	stkNotBefore,
	stkSendPhase,
} from "@/core/payments/attempts/attempt-rounds";
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import type {
	PaymentIntentConfirmRequest,
	PaymentIntentResponse as PublicPaymentIntentResponse,
} from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbPaymentIntent } from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

type PaymentIntentsMethodKeys =
	| "createPaymentIntent"
	| "findPaymentIntentById"
	| "findPaymentIntentByIdempotencyKey"
	| "findPaymentIntentByProviderTransactionId"
	| "updatePaymentIntent"
	| "updatePaymentIntentIfUpdatable"
	| "listPaymentIntents"
	| "findPaymentIntentDunningAttempt"
	| "findPaymentIntentLatestAttemptId"
	| "setPaymentIntentLatestAttempt"
	| "addPaymentIntentAmountReceived"
	| "confirmPaymentIntent"
	| "findPaymentIntentsByCustomer"
	| "findSucceededPaymentIntentsCompletedBetween"
	| "findStalePaymentIntents"
	| "markPaymentIntentsStatusChecked"
	| "findPaymentIntentsAwaitingStkResult"
	| "findLivePaymentIntentsInFlight"
	| "findUnconfirmedPaymentInitiations"
	| "updatePaymentIntentStatusIfCurrent"
	| "lockPaymentIntent"
	| "updatePaymentIntentUnderLock"
	| "claimPaymentInitiationAttempt";

export const createPaymentIntentsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentIntentsMethodKeys> => {
	const {
		adapter,
		amountRules,
		checkPaymentInstanceMode,
		create,
		cursorPage,
		customerTestClockId,
		findAll,
		findMany,
		findOne,
		increment,
		internalAdapter,
		update,
	} = ctx;
	return {
		createPaymentIntent: async (
			intent: {
				amount: number;
				currency: Currency;
				phone_number: string;
				customer_id: string;
				provider: string;
				description?: string;
				subscription_id?: string;
				invoice_id?: string;
				idempotency_key?: string;
				metadata?: Metadata;
			},
			options?: { receivedPayment?: boolean },
		) => {
			const { currency, provider, ...rest } = intent;
			if (!options?.receivedPayment) {
				refuseAmountOffStep(intent.amount, currency, amountRules(currency));
			}
			const timestamps = createTimestampPair();

			const result = await create("payment_intents", {
				...rest,
				test_clock_id: await customerTestClockId(intent.customer_id),
				currency,
				metadata: intent.metadata ?? {},
				payment_provider: provider,
				...timestamps,
			});
			return paymentIntentResponse(result);
		},

		findPaymentIntentById: async (intentId) => {
			const result = await findOne("payment_intents", [
				{ field: "id", value: intentId },
			]);

			if (!result) return null;

			return paymentIntentResponse(result);
		},

		findPaymentIntentByIdempotencyKey: async (key) => {
			const result = await findOne("payment_intents", [
				{ field: "idempotency_key", value: key },
			]);

			if (!result) return null;

			return paymentIntentResponse(result);
		},

		findPaymentIntentByProviderTransactionId: async (transactionId) => {
			const result = await findOne("payment_intents", [
				{ field: "provider_transaction_id", value: transactionId },
			]);

			if (!result) return null;

			return paymentIntentResponse(result);
		},

		updatePaymentIntent: async (
			intentId: string,
			data: {
				amount?: number;
				phone_number?: string;
				description?: string;
				metadata?: Metadata;
				provider_transaction_id?: string;
				provider_metadata?: Record<string, unknown>;
				last_error?: PaymentError | null;
				completed_at?: Date;
				canceled_at?: Date;
				reconciliation_required_at?: Date | null;
			},
		) => {
			const result = await update(
				"payment_intents",
				[{ field: "id", value: intentId }],
				data,
			);
			if (!result) {
				throw new Error(`Payment intent ${intentId} not found`);
			}
			return paymentIntentResponse(result);
		},

		updatePaymentIntentIfUpdatable: async (
			intentId: string,
			data: {
				amount?: number;
				phone_number?: string;
				description?: string;
				metadata?: Metadata;
				provider_metadata?: Record<string, unknown>;
			},
		) => {
			const result = await update(
				"payment_intents",
				[
					{ field: "id", value: intentId },
					{
						field: "status",
						value: UPDATABLE_PAYMENT_INTENT_STATUSES,
						operator: "in",
					},
				],
				data,
			);
			return result ? paymentIntentResponse(result) : null;
		},

		listPaymentIntents: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						customer_id?: string;
						status?: PaymentIntentStatus;
						reconciliation?: boolean;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.reconciliation)
				filters.push({
					field: "reconciliation_required_at",
					value: null,
					operator: "ne",
				});
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"payment_intents",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(paymentIntentResponse),
				has_more: hasMore,
			};
		},

		findPaymentIntentDunningAttempt: async (paymentIntentId: string) => {
			const latestId =
				await internalAdapter.findPaymentIntentLatestAttemptId(paymentIntentId);
			if (latestId === null) return null;
			return (
				(await internalAdapter.findPaymentAttempt(latestId))?.dunning_attempt ??
				null
			);
		},

		findPaymentIntentLatestAttemptId: async (paymentIntentId) => {
			const intent = await findOne("payment_intents", [
				{ field: "id", value: paymentIntentId },
			]);
			return intent?.latest_attempt_id
				? addPrefix("payment_attempts", intent.latest_attempt_id)
				: null;
		},

		setPaymentIntentLatestAttempt: async (paymentIntentId, attemptId) => {
			const updated = await update(
				"payment_intents",
				[{ field: "id", value: paymentIntentId }],
				{ latest_attempt_id: stripPrefix(attemptId) },
			);
			if (!updated) {
				throw new SenlyError(
					`Payment intent ${paymentIntentId} does not exist, so attempt ${attemptId} can't become its latest attempt.`,
				);
			}
		},

		addPaymentIntentAmountReceived: async (paymentIntentId, delta) => {
			const received = await increment(
				"payment_intents",
				[{ field: "id", value: paymentIntentId }],
				"amount_received",
				delta,
			);
			if (received === null) {
				throw new SenlyError(
					`Payment intent ${paymentIntentId} does not exist, so its received amount can't change.`,
				);
			}
			return received;
		},

		confirmPaymentIntent: async (
			paymentIntentId: string,
			_data?: PaymentIntentConfirmRequest,
			options?: {
				require_auto_advance?: boolean;
				dunning_attempt?: number;
				not_before?: Date;
			},
		) =>
			runWithTransaction(
				adapter,
				async () => {
					const intent = await findOne("payment_intents", [
						{ field: "id", value: paymentIntentId },
					]);
					if (!intent) return null;
					if (intent.invoice_id) {
						const payable = await update(
							"invoices",
							[
								{ field: "id", value: intent.invoice_id },
								...(options?.require_auto_advance
									? [
											{ field: "status", value: InvoiceStatus.OPEN },
											{ field: "auto_advance", value: true },
										]
									: [
											{
												field: "status",
												value: [
													InvoiceStatus.OPEN,
													InvoiceStatus.UNCOLLECTIBLE,
												],
												operator: "in" as const,
											},
										]),
							],
							{ updated_at: realClock.now() },
						);
						if (!payable || intent.amount > Number(payable.amount_due)) {
							return null;
						}
					}
					const result = await update(
						"payment_intents",
						[
							{ field: "id", value: paymentIntentId },
							{
								field: "status",
								value: CONFIRMABLE_PAYMENT_INTENT_STATUSES,
								operator: "in",
							},
						],
						{ status: PaymentIntentStatus.PROCESSING },
					);
					if (!result) return null;
					const confirmed = paymentIntentResponse(result);
					await openStkRound(
						{
							adapter,
							internalAdapter,
							promptTiming: ctx.options.promptTiming,
						},
						confirmed,
						{
							notBefore: options?.not_before,
							dunningAttempt: options?.dunning_attempt ?? null,
						},
					);
					return confirmed;
				},
				{ requireTransaction: true },
			),

		findPaymentIntentsByCustomer: async (customerId, status) => {
			const filters: Where[] = [{ field: "customer_id", value: customerId }];
			if (status) filters.push({ field: "status", value: status });
			const results = await findMany("payment_intents", filters);
			return results.map(paymentIntentResponse);
		},

		findSucceededPaymentIntentsCompletedBetween: async (from, to) => {
			const results = await findAll("payment_intents", [
				{ field: "status", value: PaymentIntentStatus.SUCCEEDED },
				{ field: "completed_at", value: from, operator: "gte" },
				{ field: "completed_at", value: to, operator: "lte" },
			]);
			return results.map(paymentIntentResponse);
		},

		findStalePaymentIntents: async (before, limit) => {
			const supersededSince = new Date(
				realClock.now().getTime() - SUPERSEDED_PAYMENT_RECOVERY_MS,
			);
			const sources: Array<{ where: Where[]; supersededOnly: boolean }> = [
				{
					supersededOnly: false,
					where: [
						{
							field: "status",
							value: [
								PaymentIntentStatus.PROCESSING,
								PaymentIntentStatus.REQUIRES_ACTION,
							],
							operator: "in",
						},
						{ field: "provider_transaction_id", value: null, operator: "ne" },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
				},
				{
					supersededOnly: true,
					where: [
						{ field: "status", value: PaymentIntentStatus.CANCELED },
						{ field: "provider_transaction_id", value: null, operator: "ne" },
						{ field: "canceled_at", value: supersededSince, operator: "gte" },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
				},
			];
			if (limit <= 0) return [];
			const unchecked: DbPaymentIntent[] = [];
			const checked: Array<{ row: DbPaymentIntent; at: number }> = [];
			for (const source of sources) {
				for (let offset = 0; ; offset += limit) {
					const page = await findMany("payment_intents", source.where, {
						limit,
						offset,
						sortBy: { field: "updated_at", direction: "asc" },
					});
					const rows = page.filter(
						(row) =>
							!source.supersededOnly ||
							row.metadata?.cancellation_reason === "payment_superseded",
					);
					const latest = await latestAttemptsOf(findMany, rows);
					for (const row of rows) {
						const at = latest
							.get(addPrefix("payment_intents", row.id))
							?.checked_at?.getTime();
						if (at === undefined) unchecked.push(row);
						else if (at <= before.getTime()) checked.push({ row, at });
					}
					if (page.length < limit) break;
				}
			}
			return [
				...unchecked,
				...checked.sort((a, b) => a.at - b.at).map(({ row }) => row),
			]
				.slice(0, limit)
				.map(paymentIntentResponse);
		},

		markPaymentIntentsStatusChecked: async (paymentIntentIds) => {
			if (paymentIntentIds.length === 0) return 0;
			const checkedAt = realClock.now();
			return runWithTransaction(adapter, async () => {
				const latest =
					await internalAdapter.findLatestPaymentAttempts(paymentIntentIds);
				let marked = 0;
				for (const attempt of latest.values()) {
					await checkPaymentInstanceMode(
						async () => attempt.payment_intent_id,
						async () => ({
							provider: attempt.provider,
							network: attempt.network,
						}),
					);
					const stamped = await update(
						"payment_attempts",
						[{ field: "id", value: attempt.id }],
						{ checked_at: checkedAt },
					);
					if (stamped) marked += 1;
				}
				return marked;
			});
		},

		findPaymentIntentsAwaitingStkResult: async (
			phoneNumbers: string[],
			since: Date,
		) => {
			const payer = {
				field: "phone_number",
				value: phoneNumbers,
				operator: "in" as const,
			};
			const processing = await findAll("payment_intents", [
				{ field: "status", value: PaymentIntentStatus.PROCESSING },
				payer,
			]);
			const ended = [];
			for (const status of [
				PaymentIntentStatus.FAILED,
				PaymentIntentStatus.CANCELED,
			]) {
				ended.push(
					...(await findAll("payment_intents", [
						{ field: "status", value: status },
						{ field: "created_at", value: since, operator: "gte" },
						payer,
					])),
				);
			}
			return [
				...new Map(
					[...processing, ...ended].map((intent) => [intent.id, intent]),
				).values(),
			].map(paymentIntentResponse);
		},

		findLivePaymentIntentsInFlight: async (
			customerId: string,
			phoneNumber: string,
		) => {
			const inFlight = new Map<string, DbPaymentIntent>();
			for (const owner of [
				{ field: "customer_id", value: customerId },
				{ field: "phone_number", value: phoneNumber },
			]) {
				const rows = await findMany(
					"payment_intents",
					[
						{ field: "status", value: PaymentIntentStatus.PROCESSING },
						{ field: "test_clock_id", value: null },
						owner,
					],
					{ sortBy: { field: "updated_at", direction: "desc" }, limit: 20 },
				);
				for (const row of rows) inFlight.set(row.id, row);
			}
			return [...inFlight.values()].map(paymentIntentResponse);
		},

		findUnconfirmedPaymentInitiations: async (before: Date, limit: number) => {
			const due: PublicPaymentIntentResponse[] = [];
			for (let offset = 0; due.length < limit; offset += limit) {
				const page = await findMany(
					"payment_intents",
					[
						{ field: "status", value: PaymentIntentStatus.PROCESSING },
						{ field: "provider_transaction_id", value: null },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
					{ limit, offset, sortBy: { field: "updated_at", direction: "asc" } },
				);
				const latest = await internalAdapter.findLatestPaymentAttempts(
					page.map((row) => addPrefix("payment_intents", row.id)),
				);
				for (const row of page) {
					const attempt = latest.get(addPrefix("payment_intents", row.id));
					const notBefore = stkNotBefore(attempt);
					if (
						(!notBefore || notBefore <= before) &&
						(!attempt?.sent_at || attempt.sent_at <= before)
					) {
						due.push(paymentIntentResponse(row));
					}
				}
				if (page.length < limit) break;
			}
			return due.slice(0, limit);
		},

		updatePaymentIntentStatusIfCurrent: async (
			intentId: string,
			currentStatuses: PaymentIntentStatus[],
			data: {
				status: PaymentIntentStatus;
				metadata?: Metadata;
				provider_transaction_id?: string;
				provider_metadata?: Record<string, unknown>;
				last_error?: PaymentError | null;
				completed_at?: Date | null;
				canceled_at?: Date | null;
				updated_at?: Date;
			},
		) => {
			const result = await update(
				"payment_intents",
				[
					{ field: "id", value: intentId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? paymentIntentResponse(result) : null;
		},

		lockPaymentIntent: async (paymentIntentId) => {
			await findMany(
				"payment_intents",
				[{ field: "id", value: paymentIntentId }],
				{ limit: 1, lock: "update" },
			);
		},

		updatePaymentIntentUnderLock: async (paymentIntentId, change, written) =>
			await runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				const data = change(paymentIntentResponse(row));
				if (!data) return null;
				const updated = await update(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					data,
				);
				if (!updated) return null;
				const response = paymentIntentResponse(updated);
				await written?.(response);
				return response;
			}),

		claimPaymentInitiationAttempt: async (
			paymentIntentId: string,
			attempt: string | undefined,
		) =>
			await runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) {
					return {
						claimed: false as const,
						paymentIntent: null,
						phase: "superseded" as const,
					};
				}
				const paymentIntent = paymentIntentResponse(row);
				if (paymentIntent.status !== PaymentIntentStatus.PROCESSING) {
					return {
						claimed: false as const,
						paymentIntent,
						phase: stkSendPhase(
							await readAttemptRound(internalAdapter, paymentIntentId),
							attempt,
						),
					};
				}
				const claim = await claimStkSend(
					{ adapter, internalAdapter },
					paymentIntentId,
					attempt,
					realClock.now(),
				);
				return claim.claimed
					? { claimed: true as const, paymentIntent }
					: { claimed: false as const, paymentIntent, phase: claim.phase };
			}),
	};
};
