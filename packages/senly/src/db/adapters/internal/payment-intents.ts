import type { PaymentError } from "@senly/errors/types";
import type { Currency, Providers } from "@senly/shared";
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
import { paymentIntentResponse } from "@/core/db/adapters/internal/responses/billing";
import {
	stkAttemptAccount,
	syncStkAttempts,
} from "@/core/payments/attempts/stk-attempts";
import {
	claimedInitiationMetadata,
	initiationNotBefore,
	withNewInitiationAttempt,
} from "@/core/payments/initiation-attempt";
import { refuseUnchargeableAmount } from "@/core/payments/money-scale";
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
		create,
		cursorPage,
		customerTestClockId,
		findAll,
		findMany,
		findOne,
		internalAdapter,
		options,
		update,
		updateMany,
	} = ctx;

	const syncAttempts = (row: DbPaymentIntent) =>
		syncStkAttempts(
			{ adapter, internalAdapter },
			{
				id: row.id,
				status: row.status,
				amount: row.amount,
				currency: row.currency,
				phone_number: row.phone_number,
				provider_transaction_id: row.provider_transaction_id,
				provider_metadata: row.provider_metadata,
				last_error: row.last_error,
				dunning_attempt: row.dunning_attempt,
				status_checked_at: row.status_checked_at,
				reconciliation_required_at: row.reconciliation_required_at,
				metadata: row.metadata,
			},
			stkAttemptAccount(options.stk),
		);

	const writeIntent = (write: () => Promise<DbPaymentIntent | null>) =>
		runWithTransaction(adapter, async () => {
			const row = await write();
			if (row) await syncAttempts(row);
			return row;
		});

	return {
		createPaymentIntent: async (
			intent: {
				amount: number;
				currency: Currency.KES;
				phone_number: string;
				customer_id: string;
				provider: Providers;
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
				refuseUnchargeableAmount(intent.amount);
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
			const result = await writeIntent(() =>
				update("payment_intents", [{ field: "id", value: intentId }], data),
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
			const result = await writeIntent(() =>
				update(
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
				),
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
			const intent = await findOne("payment_intents", [
				{ field: "id", value: paymentIntentId },
			]);
			return intent?.dunning_attempt ?? null;
		},

		confirmPaymentIntent: async (
			paymentIntentId: string,
			_data?: PaymentIntentConfirmRequest,
			options?: { require_auto_advance?: boolean; dunning_attempt?: number },
		) => {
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
										value: [InvoiceStatus.OPEN, InvoiceStatus.UNCOLLECTIBLE],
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
			const result = await writeIntent(() =>
				update(
					"payment_intents",
					[
						{ field: "id", value: paymentIntentId },
						{
							field: "status",
							value: CONFIRMABLE_PAYMENT_INTENT_STATUSES,
							operator: "in",
						},
					],
					{
						status: PaymentIntentStatus.PROCESSING,
						dunning_attempt: options?.dunning_attempt ?? null,
						provider_metadata: withNewInitiationAttempt({
							provider_metadata: intent.provider_metadata,
						}),
					},
				),
			);
			return result ? paymentIntentResponse(result) : null;
		},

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
			const phases: Array<{
				where: Where;
				sortBy: { field: string; direction: "asc" };
			}> = [
				{
					where: { field: "status_checked_at", value: null },
					sortBy: { field: "updated_at", direction: "asc" },
				},
				{
					where: { field: "status_checked_at", value: before, operator: "lte" },
					sortBy: { field: "status_checked_at", direction: "asc" },
				},
			];
			const due: DbPaymentIntent[] = [];
			for (const phase of phases) {
				for (const source of sources) {
					for (let offset = 0; due.length < limit; offset += limit) {
						const page = await findMany(
							"payment_intents",
							[...source.where, phase.where],
							{ limit, offset, sortBy: phase.sortBy },
						);
						for (const row of page) {
							if (due.length >= limit) break;
							if (
								!source.supersededOnly ||
								row.metadata?.cancellation_reason === "payment_superseded"
							) {
								due.push(row);
							}
						}
						if (page.length < limit) break;
					}
				}
			}
			return due.map(paymentIntentResponse);
		},

		markPaymentIntentsStatusChecked: async (paymentIntentIds) => {
			if (paymentIntentIds.length === 0) return 0;
			const checkedAt = realClock.now();
			const rows = await findMany("payment_intents", [
				{ field: "id", value: paymentIntentIds, operator: "in" },
			]);
			let marked = 0;
			for (const row of rows) {
				marked += await runWithTransaction(adapter, async () => {
					// Writing updated_at back keeps the row's own time: the column stamps itself on every update.
					const changed = await updateMany(
						"payment_intents",
						[
							{ field: "id", value: row.id },
							{
								field: "status",
								value: [
									PaymentIntentStatus.PROCESSING,
									PaymentIntentStatus.REQUIRES_ACTION,
									PaymentIntentStatus.CANCELED,
								],
								operator: "in",
							},
							{
								field: "updated_at",
								value: new Date(row.updated_at.getTime() + 1),
								operator: "lte",
							},
						],
						{ status_checked_at: checkedAt, updated_at: row.updated_at },
					);
					if (changed > 0) {
						await syncAttempts({ ...row, status_checked_at: checkedAt });
					}
					return changed;
				});
			}
			return marked;
		},

		findPaymentIntentsAwaitingStkResult: async (since: Date, limit: number) => {
			const processing = await findMany(
				"payment_intents",
				[{ field: "status", value: PaymentIntentStatus.PROCESSING }],
				{ limit },
			);
			const failed = await findMany(
				"payment_intents",
				[
					{ field: "status", value: PaymentIntentStatus.FAILED },
					{ field: "created_at", value: since, operator: "gte" },
				],
				{ limit, sortBy: { field: "created_at", direction: "desc" } },
			);
			return [
				...new Map(
					[...processing, ...failed].map((intent) => [intent.id, intent]),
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
				for (const row of page) {
					const intent = paymentIntentResponse(row);
					const notBefore = initiationNotBefore(intent);
					if (!notBefore || notBefore <= before) due.push(intent);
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
			const result = await writeIntent(() =>
				update(
					"payment_intents",
					[
						{ field: "id", value: intentId },
						{ field: "status", value: currentStatuses, operator: "in" },
					],
					data,
				),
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

		updatePaymentIntentUnderLock: async (paymentIntentId, change) =>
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
				if (updated && row.status !== PaymentIntentStatus.SUCCEEDED) {
					await syncAttempts(updated);
				}
				return updated ? paymentIntentResponse(updated) : null;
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
				if (!row) return { claimed: false as const, paymentIntent: null };
				const paymentIntent = paymentIntentResponse(row);
				const metadata = claimedInitiationMetadata(
					paymentIntent,
					attempt,
					realClock.now(),
				);
				if (!metadata) return { claimed: false as const, paymentIntent };
				const claimed = await update(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					{ provider_metadata: metadata },
				);
				await syncAttempts(claimed!);
				return {
					claimed: true as const,
					paymentIntent: paymentIntentResponse(claimed!),
				};
			}),
	};
};
