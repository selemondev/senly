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
import {
	mergeIntentUserMetadata,
	resolvedIntentProvider,
	storedIntentPhone,
	storedIntentProvider,
	withIntentPayerMetadata,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import {
	hydrateReporting,
	hydrateReportingMap,
} from "@/core/db/adapters/internal/responses/reporting";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	claimPromptSend,
	openPromptRound,
	type PreparedAttemptData,
	readAttemptRound,
	promptAttemptReference,
	promptNotBefore,
	promptSendPhase,
	writeDirectAttemptState,
} from "@/core/payments/attempts/attempt-rounds";
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import { assertCatalogProvider } from "@/core/payments/provider-registry";
import { requireSaleCurrency } from "@/core/payments/sale-currency";
import type {
	PaymentIntentConfirmRequest,
	PaymentIntentResponse as PublicPaymentIntentResponse,
} from "@/core/schemas";
import type { InternalAdapter, ProviderMetadata } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbPaymentIntent,
	DbPaymentIntentInsert,
} from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

import { type ListOrder, matchAny } from "./pagination";

type PaymentIntentsMethodKeys =
	| "createPaymentIntent"
	| "findPaymentIntentById"
	| "findPaymentIntentPayer"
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
	| "findPaymentIntentsAwaitingPromptResult"
	| "findLivePaymentIntentsInFlight"
	| "findUnconfirmedPaymentInitiations"
	| "updatePaymentIntentStatusIfCurrent"
	| "lockPaymentIntent"
	| "updatePaymentIntentUnderLock"
	| "claimPaymentInitiationAttempt";

const LIVE_ATTEMPT_STATUSES = [
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
] as const;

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

	const runningMode = ctx.options.runningPaymentMode;
	const paymentRegistry = () => ctx.options.paymentErrorRegistry?.();

	const hydrateMany = async (
		rows: readonly DbPaymentIntent[],
	): Promise<PublicPaymentIntentResponse[]> => {
		if (rows.length === 0) return [];
		const [latest, reportingMap] = await Promise.all([
			latestAttemptsOf(findMany, rows),
			hydrateReportingMap(
				adapter,
				"payment_intent",
				rows.map((row) => row.id),
			),
		]);
		const registry = paymentRegistry();
		return rows.map((row) =>
			paymentIntentResponse(
				row,
				latest.get(addPrefix("payment_intents", row.id)),
				runningMode,
				reportingMap.get(row.id) ?? null,
				registry,
			),
		);
	};

	const hydrateOne = async (
		row: DbPaymentIntent,
	): Promise<PublicPaymentIntentResponse> => {
		const [attempt, reporting] = await Promise.all([
			row.latest_attempt_id === null
				? Promise.resolve(null)
				: internalAdapter.findPaymentAttempt(
						addPrefix("payment_attempts", row.latest_attempt_id),
					),
			hydrateReporting(adapter, "payment_intent", row.id),
		]);
		return paymentIntentResponse(
			row,
			attempt ?? undefined,
			runningMode,
			reporting,
			paymentRegistry(),
		);
	};

	const sameAttemptState = (read: DbPaymentIntent, current: DbPaymentIntent) =>
		read.status === current.status &&
		read.latest_attempt_id === current.latest_attempt_id;

	// Re-reading the row instead of share-locking it costs one query per read but never blocks the writers that lock the intent.
	const hydrateSettled = async (
		row: DbPaymentIntent,
	): Promise<PublicPaymentIntentResponse> => {
		const hydrated = await hydrateOne(row);
		if (row.latest_attempt_id === null) return hydrated;
		const current = await findOne("payment_intents", [
			{ field: "id", value: row.id },
		]);
		return current && !sameAttemptState(row, current)
			? hydrateSettled(current)
			: hydrated;
	};

	const hydrateManySettled = async (
		rows: readonly DbPaymentIntent[],
	): Promise<PublicPaymentIntentResponse[]> => {
		const hydrated = await hydrateMany(rows);
		const tracked = rows.flatMap((row) =>
			row.latest_attempt_id === null ? [] : [row.id],
		);
		if (tracked.length === 0) return hydrated;
		const current = new Map(
			(
				await findMany(
					"payment_intents",
					[{ field: "id", value: tracked, operator: "in" }],
					{ limit: tracked.length },
				)
			).map((row) => [row.id, row]),
		);
		const moved = rows.flatMap((row) => {
			const now = current.get(row.id);
			return now && !sameAttemptState(row, now) ? [now] : [];
		});
		if (moved.length === 0) return hydrated;
		const settled = new Map(
			(await hydrateManySettled(moved)).map((intent) => [intent.id, intent]),
		);
		return hydrated.map((intent) => settled.get(intent.id) ?? intent);
	};

	const attemptIntent = (
		row: DbPaymentIntent,
		hydrated: PublicPaymentIntentResponse,
	) => ({
		...hydrated,
		phone_number: storedIntentPhone(row.metadata),
		provider: storedIntentProvider(row.metadata),
	});

	const buildNextMetadata = (
		existingMetadata: DbPaymentIntent["metadata"],
		userMetadata: Metadata | undefined,
		phoneNumber: string | undefined,
	): Metadata => {
		const merged =
			userMetadata !== undefined
				? mergeIntentUserMetadata(existingMetadata, userMetadata)
				: withIntentPayerMetadata(
						// SAFETY: payment_intents.metadata is persisted as a JSON metadata object.
						(existingMetadata ?? {}) as Metadata,
						{},
					);
		return phoneNumber !== undefined
			? withIntentPayerMetadata(merged, { phoneNumber })
			: merged;
	};

	return {
		createPaymentIntent: async (
			intent: {
				amount: number;
				currency: Currency;
				phone_number?: string;
				customer_id: string;
				provider?: string;
				description?: string;
				subscription_id?: string;
				invoice_id?: string;
				idempotency_key?: string;
				metadata?: Metadata;
			},
			options?: { receivedPayment?: boolean },
		) => {
			const { currency, provider, phone_number, metadata, ...rest } = intent;
			if (provider !== undefined) {
				const registry = ctx.options.paymentRegistry?.();
				assertCatalogProvider(
					provider,
					registry?.configured,
					registry?.catalog,
				);
			}
			if (!options?.receivedPayment) {
				requireSaleCurrency(currency);
				refuseAmountOffStep(intent.amount, currency, amountRules(currency));
			}
			const timestamps = createTimestampPair();

			const payerMeta: Parameters<typeof withIntentPayerMetadata>[1] = {};
			if (phone_number !== undefined) payerMeta.phoneNumber = phone_number;
			if (provider !== undefined) payerMeta.provider = provider;

			const result = await create("payment_intents", {
				...rest,
				test_clock_id: await customerTestClockId(intent.customer_id),
				currency,
				metadata: withIntentPayerMetadata(metadata ?? {}, payerMeta),
				...timestamps,
			});
			return paymentIntentResponse(
				result,
				undefined,
				runningMode,
				null,
				paymentRegistry(),
			);
		},

		findPaymentIntentById: async (intentId) => {
			const result = await findOne("payment_intents", [
				{ field: "id", value: intentId },
			]);

			if (!result) return null;

			return hydrateSettled(result);
		},

		findPaymentIntentPayer: async (intentId) => {
			const result = await findOne("payment_intents", [
				{ field: "id", value: intentId },
			]);
			if (!result) return null;
			const attempt = result.latest_attempt_id
				? await internalAdapter.findPaymentAttempt(
						addPrefix("payment_attempts", result.latest_attempt_id),
					)
				: null;
			return {
				phone_number:
					storedIntentPhone(result.metadata) ??
					(attempt?.payer_type === "phone" ? attempt.payer_identifier : null),
				provider: resolvedIntentProvider(result.metadata, attempt ?? undefined),
			};
		},

		findPaymentIntentByIdempotencyKey: async (key) => {
			const result = await findOne("payment_intents", [
				{ field: "idempotency_key", value: key },
			]);

			if (!result) return null;

			return hydrateSettled(result);
		},

		findPaymentIntentByProviderTransactionId: async (
			provider,
			transactionId,
		) => {
			const attempt = await findOne("payment_attempts", [
				{ field: "provider", value: provider },
				{ field: "provider_reference", value: transactionId },
			]);
			if (!attempt) return null;
			const result = await findOne("payment_intents", [
				{ field: "id", value: attempt.payment_intent_id },
			]);
			if (!result) return null;
			return hydrateOne(result);
		},

		updatePaymentIntent: async (
			intentId: string,
			data: {
				amount?: number;
				phone_number?: string;
				description?: string;
				metadata?: Metadata;
				provider_transaction_id?: string;
				provider_metadata?: ProviderMetadata;
				last_error?: PaymentError | null;
				completed_at?: Date;
				canceled_at?: Date;
				reconciliation_required_at?: Date | null;
			},
		) => {
			const {
				phone_number,
				provider_transaction_id,
				provider_metadata,
				last_error,
				metadata,
				...intentFields
			} = data;
			const hasAttemptPatch =
				provider_transaction_id !== undefined ||
				provider_metadata !== undefined ||
				last_error !== undefined;
			const needsMetadata =
				phone_number !== undefined || metadata !== undefined;

			const applyUpdate = async () => {
				const existing =
					needsMetadata || hasAttemptPatch
						? await findOne("payment_intents", [
								{ field: "id", value: intentId },
							])
						: null;
				if ((needsMetadata || hasAttemptPatch) && !existing) {
					throw new Error(`Payment intent ${intentId} not found`);
				}
				const updateRow: Partial<DbPaymentIntentInsert> = { ...intentFields };
				if (needsMetadata) {
					updateRow.metadata = buildNextMetadata(
						existing?.metadata,
						metadata,
						phone_number,
					);
				}
				const hasIntentFields = Object.keys(updateRow).length > 0;
				const updated = hasIntentFields
					? await update(
							"payment_intents",
							[{ field: "id", value: intentId }],
							updateRow,
						)
					: await update(
							"payment_intents",
							[{ field: "id", value: intentId }],
							{ updated_at: realClock.now() },
						);
				if (!updated) {
					throw new Error(`Payment intent ${intentId} not found`);
				}
				if (hasAttemptPatch) {
					const hydrated = await hydrateOne(updated);
					await writeDirectAttemptState(
						{
							adapter,
							internalAdapter,
							paymentRegistry: ctx.options.paymentRegistry?.(),
						},
						attemptIntent(updated, hydrated),
						{
							provider_transaction_id,
							provider_metadata,
							last_error,
							reconciliation_required_at:
								intentFields.reconciliation_required_at,
						},
					);
					const refreshed = await findOne("payment_intents", [
						{ field: "id", value: intentId },
					]);
					return hydrateOne(refreshed ?? updated);
				}
				return hydrateOne(updated);
			};

			return hasAttemptPatch || needsMetadata
				? runWithTransaction(adapter, applyUpdate)
				: applyUpdate();
		},

		updatePaymentIntentIfUpdatable: async (
			intentId: string,
			data: {
				amount?: number;
				phone_number?: string;
				description?: string;
				metadata?: Metadata;
				provider_metadata?: ProviderMetadata;
			},
		) => {
			const { phone_number, provider_metadata, metadata, ...intentFields } =
				data;
			const hasAttemptPatch = provider_metadata !== undefined;
			const needsMetadata =
				phone_number !== undefined || metadata !== undefined;

			const applyUpdate = async () => {
				const existing = needsMetadata
					? await findOne("payment_intents", [{ field: "id", value: intentId }])
					: null;
				if (needsMetadata && !existing) return null;
				const updateRow: Partial<DbPaymentIntentInsert> = { ...intentFields };
				if (needsMetadata) {
					updateRow.metadata = buildNextMetadata(
						existing?.metadata,
						metadata,
						phone_number,
					);
				}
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
					Object.keys(updateRow).length > 0
						? updateRow
						: { updated_at: realClock.now() },
				);
				if (!result) return null;
				if (hasAttemptPatch) {
					const hydrated = await hydrateOne(result);
					await writeDirectAttemptState(
						{
							adapter,
							internalAdapter,
							paymentRegistry: ctx.options.paymentRegistry?.(),
						},
						attemptIntent(result, hydrated),
						{ provider_metadata },
					);
					const refreshed = await findOne("payment_intents", [
						{ field: "id", value: intentId },
					]);
					return hydrateOne(refreshed ?? result);
				}
				return hydrateOne(result);
			};

			return hasAttemptPatch || needsMetadata
				? runWithTransaction(adapter, applyUpdate)
				: applyUpdate();
		},

		listPaymentIntents: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						customer_id?: string;
						status?: PaymentIntentStatus | readonly PaymentIntentStatus[];
						reconciliation?: boolean;
				  }
				| undefined,
			order?: ListOrder,
		) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.reconciliation) {
				const marked: Where = {
					field: "reconciliation_required_at",
					value: null,
					operator: "ne",
				};
				filters.push({
					field: "id",
					operator: "in",
					value: {
						model: "payment_intents",
						field: "id",
						where: [
							{ ...marked, connector: "OR" },
							{
								field: "id",
								operator: "in",
								connector: "OR",
								value: {
									model: "payment_attempts",
									field: "payment_intent_id",
									where: [marked],
								},
							},
						],
					},
				});
			}
			filters.push(...matchAny("status", where?.status));
			const { rows: results, hasMore } = await cursorPage(
				"payment_intents",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
					order,
				},
			);

			return {
				object: "list" as const,
				data: await hydrateManySettled(results),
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
			data?: PaymentIntentConfirmRequest,
			options?: {
				require_auto_advance?: boolean;
				dunning_attempt?: number;
				not_before?: Date;
				prepared?: PreparedAttemptData;
			},
		) =>
			runWithTransaction(
				adapter,
				async () => {
					const intent = await findOne("payment_intents", [
						{ field: "id", value: paymentIntentId },
					]);
					if (!intent) return null;
					const expected = data?.expected_money ?? intent;
					if (
						intent.amount !== expected.amount ||
						intent.currency !== expected.currency
					)
						return null;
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
					const confirmUpdate: Partial<DbPaymentIntentInsert> = {
						status: PaymentIntentStatus.PROCESSING,
					};
					const nextPhone =
						data?.phone_number ??
						(options?.prepared?.payer_type === "phone"
							? (options.prepared.payer_identifier ?? undefined)
							: undefined);
					const nextProvider = options?.prepared?.provider;
					if (nextPhone !== undefined || nextProvider !== undefined) {
						const payerMeta: Parameters<typeof withIntentPayerMetadata>[1] = {};
						if (nextPhone !== undefined) payerMeta.phoneNumber = nextPhone;
						if (nextProvider !== undefined) payerMeta.provider = nextProvider;
						confirmUpdate.metadata = withIntentPayerMetadata(
							// SAFETY: payment_intents.metadata is persisted as a JSON metadata object.
							(intent.metadata ?? {}) as Metadata,
							payerMeta,
						);
					}
					const result = await update(
						"payment_intents",
						[
							{ field: "id", value: paymentIntentId },
							{ field: "amount", value: expected.amount },
							{ field: "currency", value: expected.currency },
							{
								field: "status",
								value: CONFIRMABLE_PAYMENT_INTENT_STATUSES,
								operator: "in",
							},
						],
						confirmUpdate,
					);
					if (!result) return null;
					const beforeAttempt = await hydrateOne(result);
					const attempt = await openPromptRound(
						{
							adapter,
							internalAdapter,
							paymentRegistry: ctx.options.paymentRegistry?.(),
							promptTiming: ctx.options.promptTiming,
						},
						attemptIntent(result, beforeAttempt),
						{
							notBefore: options?.not_before,
							dunningAttempt: options?.dunning_attempt ?? null,
							prepared: options?.prepared,
						},
					);
					return paymentIntentResponse(
						{ ...result, latest_attempt_id: stripPrefix(attempt.id) },
						attempt,
						runningMode,
						beforeAttempt.reporting,
						paymentRegistry(),
					);
				},
				{ requireTransaction: true },
			),

		findPaymentIntentsByCustomer: async (customerId, status) => {
			const filters: Where[] = [{ field: "customer_id", value: customerId }];
			if (status) filters.push({ field: "status", value: status });
			const results = await findAll("payment_intents", filters);
			return hydrateMany(results);
		},

		findSucceededPaymentIntentsCompletedBetween: async (from, to) => {
			const results = await findAll("payment_intents", [
				{ field: "status", value: PaymentIntentStatus.SUCCEEDED },
				{ field: "completed_at", value: from, operator: "gte" },
				{ field: "completed_at", value: to, operator: "lte" },
			]);
			return hydrateMany(results);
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
						{ field: "latest_attempt_id", value: null, operator: "ne" },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
				},
				{
					supersededOnly: true,
					where: [
						{ field: "status", value: PaymentIntentStatus.CANCELED },
						{ field: "latest_attempt_id", value: null, operator: "ne" },
						{ field: "canceled_at", value: supersededSince, operator: "gte" },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
				},
			];
			if (limit <= 0) return [];
			const unchecked: PublicPaymentIntentResponse[] = [];
			const checked: Array<{ row: PublicPaymentIntentResponse; at: number }> =
				[];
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
						const attempt = latest.get(addPrefix("payment_intents", row.id));
						if (!attempt || promptAttemptReference(attempt) === null) continue;
						const hydrated = paymentIntentResponse(
							row,
							attempt,
							runningMode,
							null,
							paymentRegistry(),
						);
						const at = attempt.checked_at?.getTime();
						if (at === undefined) unchecked.push(hydrated);
						else if (at <= before.getTime())
							checked.push({ row: hydrated, at });
					}
					if (page.length < limit) break;
				}
			}
			return [
				...unchecked,
				...checked.sort((a, b) => a.at - b.at).map(({ row }) => row),
			].slice(0, limit);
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

		findPaymentIntentsAwaitingPromptResult: async (
			phoneNumbers: string[],
			since: Date,
		) => {
			if (phoneNumbers.length === 0) return [];
			const payerTypeFilter: Where = { field: "payer_type", value: "phone" };
			const payerFilter: Where = {
				field: "payer_identifier",
				value: phoneNumbers,
				operator: "in",
			};
			const [liveAttempts, recentAttempts] = await Promise.all([
				findAll("payment_attempts", [
					payerTypeFilter,
					payerFilter,
					{
						field: "status",
						value: [...LIVE_ATTEMPT_STATUSES],
						operator: "in",
					},
				]),
				findAll("payment_attempts", [
					payerTypeFilter,
					payerFilter,
					{ field: "created_at", value: since, operator: "gte" },
				]),
			]);
			const intentIds = [
				...new Set(
					[...liveAttempts, ...recentAttempts].map(
						(attempt) => attempt.payment_intent_id,
					),
				),
			];
			if (intentIds.length === 0) return [];
			const candidates = await findAll("payment_intents", [
				{ field: "id", value: intentIds, operator: "in" },
			]);
			const matching = candidates.filter(
				(intent) =>
					intent.status === PaymentIntentStatus.PROCESSING ||
					((intent.status === PaymentIntentStatus.REQUIRES_CONFIRMATION ||
						intent.status === PaymentIntentStatus.FAILED ||
						intent.status === PaymentIntentStatus.CANCELED) &&
						intent.created_at.getTime() >= since.getTime()),
			);
			return hydrateMany(matching);
		},

		findLivePaymentIntentsInFlight: async (
			customerId: string,
			phoneNumber: string,
		) => {
			const inFlight = new Map<string, DbPaymentIntent>();
			const customerRows = await findMany(
				"payment_intents",
				[
					{ field: "status", value: PaymentIntentStatus.PROCESSING },
					{ field: "test_clock_id", value: null },
					{ field: "customer_id", value: customerId },
				],
				{ sortBy: { field: "updated_at", direction: "desc" }, limit: 20 },
			);
			for (const row of customerRows) inFlight.set(row.id, row);

			const phoneAttempts = await findMany(
				"payment_attempts",
				[
					{ field: "payer_type", value: "phone" },
					{ field: "payer_identifier", value: phoneNumber },
					{
						field: "status",
						value: [...LIVE_ATTEMPT_STATUSES],
						operator: "in",
					},
				],
				{ sortBy: { field: "updated_at", direction: "desc" }, limit: 20 },
			);
			const phoneIntentIds = [
				...new Set(phoneAttempts.map((attempt) => attempt.payment_intent_id)),
			].filter((id) => !inFlight.has(id));
			if (phoneIntentIds.length > 0) {
				const phoneRows = await findMany(
					"payment_intents",
					[
						{ field: "id", value: phoneIntentIds, operator: "in" },
						{ field: "status", value: PaymentIntentStatus.PROCESSING },
						{ field: "test_clock_id", value: null },
					],
					{ sortBy: { field: "updated_at", direction: "desc" }, limit: 20 },
				);
				for (const row of phoneRows) inFlight.set(row.id, row);
			}
			return hydrateMany([...inFlight.values()]);
		},

		findUnconfirmedPaymentInitiations: async (before: Date, limit: number) => {
			const due: PublicPaymentIntentResponse[] = [];
			for (let offset = 0; due.length < limit; offset += limit) {
				const page = await findMany(
					"payment_intents",
					[
						{ field: "status", value: PaymentIntentStatus.PROCESSING },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
					{ limit, offset, sortBy: { field: "updated_at", direction: "asc" } },
				);
				const latest = await latestAttemptsOf(findMany, page);
				for (const row of page) {
					const attempt = latest.get(addPrefix("payment_intents", row.id));
					if (attempt && promptAttemptReference(attempt) !== null) continue;
					const notBefore = promptNotBefore(attempt);
					if (
						(!notBefore || notBefore <= before) &&
						(!attempt?.sent_at || attempt.sent_at <= before)
					) {
						due.push(
							paymentIntentResponse(
								row,
								attempt,
								runningMode,
								null,
								paymentRegistry(),
							),
						);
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
				provider_metadata?: ProviderMetadata;
				last_error?: PaymentError | null;
				completed_at?: Date | null;
				canceled_at?: Date | null;
				updated_at?: Date;
			},
		) => {
			const {
				provider_transaction_id,
				provider_metadata,
				last_error,
				metadata,
				...intentFields
			} = data;
			const hasAttemptPatch =
				provider_transaction_id !== undefined ||
				provider_metadata !== undefined ||
				last_error !== undefined;
			const needsMetadata = metadata !== undefined;

			const applyUpdate = async () => {
				const existing = needsMetadata
					? await findOne("payment_intents", [{ field: "id", value: intentId }])
					: null;
				if (needsMetadata && !existing) return null;
				const updateRow: Partial<DbPaymentIntentInsert> = { ...intentFields };
				if (needsMetadata) {
					updateRow.metadata = mergeIntentUserMetadata(
						existing?.metadata,
						metadata,
					);
				}
				const result = await update(
					"payment_intents",
					[
						{ field: "id", value: intentId },
						{ field: "status", value: currentStatuses, operator: "in" },
					],
					updateRow,
				);
				if (!result) return null;
				if (hasAttemptPatch) {
					const hydrated = await hydrateOne(result);
					await writeDirectAttemptState(
						{
							adapter,
							internalAdapter,
							paymentRegistry: ctx.options.paymentRegistry?.(),
						},
						attemptIntent(result, hydrated),
						{
							provider_transaction_id,
							provider_metadata,
							last_error,
						},
					);
					const refreshed = await findOne("payment_intents", [
						{ field: "id", value: intentId },
					]);
					return hydrateOne(refreshed ?? result);
				}
				return hydrateOne(result);
			};

			return hasAttemptPatch || needsMetadata
				? runWithTransaction(adapter, applyUpdate)
				: applyUpdate();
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
				const current = await hydrateOne(row);
				const data = change(current);
				if (!data) return null;
				await writeDirectAttemptState(
					{
						adapter,
						internalAdapter,
						paymentRegistry: ctx.options.paymentRegistry?.(),
					},
					attemptIntent(row, current),
					{
						provider_transaction_id: data.provider_transaction_id,
						provider_metadata: data.provider_metadata,
						last_error: data.last_error,
					},
				);
				const updated = await update(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					{ updated_at: realClock.now() },
				);
				if (!updated) return null;
				const response = await hydrateOne(updated);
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
				const paymentIntent = await hydrateOne(row);
				if (paymentIntent.status !== PaymentIntentStatus.PROCESSING) {
					return {
						claimed: false as const,
						paymentIntent,
						phase: promptSendPhase(
							await readAttemptRound(internalAdapter, paymentIntentId),
							attempt,
						),
					};
				}
				const claim = await claimPromptSend(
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
