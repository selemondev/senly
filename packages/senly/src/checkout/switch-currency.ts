import {
	ApiError,
	CHECKOUT_PROMPT_PENDING_GUIDANCE,
	PAYMENT_ERROR_DEFINITIONS,
} from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	type Currency,
	EventsEnum,
	InvoiceStatus,
	parseCurrency,
	PaymentIntentStatus,
	Price,
	SubscriptionStatus,
} from "@senly/shared";

import { checkoutPaymentDescription } from "@/core/api/routes/pay/link-payment";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import {
	computeCheckoutAlternateCurrencies,
	readCurrencySwitchCount,
	readTrackedDiscountRedemptionIds,
	withCurrencySwitchCount,
	withTrackedDiscountRedemptionIds,
} from "@/core/checkout/alternate-currencies";
import {
	withCheckoutChargeSnapshot,
	withoutCheckoutChargeSnapshot,
} from "@/core/checkout/charge-snapshot";
import {
	checkoutRefusal,
	closedSessionRefusal,
	isCheckoutSessionOpen,
} from "@/core/checkout/expire-session";
import {
	type CheckoutDiscountInput,
	findSessionDiscounts,
	priceCheckoutLines,
} from "@/core/checkout/session-discount";
import {
	type AbandonedCheckoutSubscription,
	abandonCheckoutSubscriptionInTransaction,
	runAbandonedCheckoutSubscriptionEffects,
} from "@/core/checkout/subscription-checkout";
import { withSupersededPaymentIntent } from "@/core/checkout/superseded-payment-intents";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { internalMetadataOf } from "@/core/db/adapters/internal/responses/billing";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { requireDiscountAmountsIn } from "@/core/discounts/currency-options";
import { resolveDiscountStacking } from "@/core/discounts/stack";
import { sessionDiscountRefs } from "@/core/discounts/stored-stack";
import { lineTaxCalculator } from "@/core/ledger/tax-allocation";
import {
	closeLiveAttempts,
	isLivePaymentAttempt,
} from "@/core/payments/attempts/attempt-rounds";
import { scheduleAttemptExpireJob } from "@/core/queue/queues/jobs";
import type {
	CheckoutSessionResponse,
	EventResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import { parsePublishedCurrency } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type {
	CheckoutSessionLineAmount,
	PaymentAttemptStatus,
	PaymentContext,
} from "@/core/types/context";
import type { DbDiscountRedemption } from "@/core/types/db/schema/db";
import { subscriptionTrialDays } from "@/core/utils/trial";

export const MAX_CHECKOUT_CURRENCY_SWITCHES = 4;

const FALLBACK_PAYER_TRANSFER_WATCH_MS = 60 * 60_000;

const LIVE_PUSH_PROMPT_STATUSES: ReadonlySet<PaymentAttemptStatus> = new Set([
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
]);

const TRANSACTION_IN_PROGRESS_CODE =
	PAYMENT_ERROR_DEFINITIONS.transaction_in_progress.code;

const transactionInProgressRefusal = (message: string): ApiError => {
	const error = new ApiError(message, TRANSACTION_IN_PROGRESS_CODE, 409);
	error.guidance = CHECKOUT_PROMPT_PENDING_GUIDANCE;
	return error;
};

const linesChargedAtSwitch = (
	session: { mode: string; trial_period_days: number | null },
	lines: readonly CheckoutSessionLineAmount[],
): CheckoutSessionLineAmount[] => {
	const startsTrial =
		session.mode === CheckoutSessionMode.SUBSCRIPTION &&
		subscriptionTrialDays(session.trial_period_days, lines) > 0;
	return lines.map((line) =>
		startsTrial || line.type === Price.METERED
			? { ...line, price_amount: 0, amount: 0, tax_amount: 0 }
			: line,
	);
};

export interface SwitchCheckoutCurrencyResult {
	switched: boolean;
	session: CheckoutSessionResponse;
}

interface CanceledIntentRecord {
	paymentIntent: PaymentIntentResponse;
	previousStatus: PaymentIntentStatus;
	event: EventResponse;
}

interface ScheduledTransferExpire {
	attemptId: string;
	network: string;
	runAt: Date;
}

interface SwitchTransactionOutcome {
	switched: boolean;
	session: CheckoutSessionResponse;
	canceledIntents: CanceledIntentRecord[];
	abandonedSubscription: AbandonedCheckoutSubscription | null;
	createdIntent: {
		paymentIntent: PaymentIntentResponse;
		event: EventResponse;
	} | null;
	sessionEvent: EventResponse | null;
	scheduledTransferExpires: ScheduledTransferExpire[];
}

export const switchCheckoutSessionCurrency = async (
	ctx: {
		context: PaymentContext & { requestId?: string };
		request?: Request;
	},
	input: {
		sessionId: string;
		targetCurrency: Currency;
	},
): Promise<SwitchCheckoutCurrencyResult> => {
	const { adapter, internalAdapter } = ctx.context;
	const rawSessionId = stripPrefix(input.sessionId);
	const publicSessionId = addPrefix("checkout_sessions", rawSessionId);
	const requestId = ctx.context.requestId ?? `checkout:${publicSessionId}`;

	const outcome = await runWithTransaction(
		adapter,
		async (): Promise<SwitchTransactionOutcome> => {
			const ops = getAdapterOperations(adapter);
			const [lockedRow] = await ops.findMany(
				"checkout_sessions",
				[{ field: "id", value: rawSessionId }],
				{ limit: 1, lock: "update" },
			);
			if (!lockedRow) {
				throw new ApiError(
					"No checkout session found for this link.",
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			if (
				lockedRow.agent_order_id !== null ||
				(await internalAdapter.findAgentOrderByCheckoutSessionId(
					publicSessionId,
				))
			) {
				throw checkoutRefusal(
					{ reason: "agent_order" },
					"This checkout session belongs to an agent order; the agent order pays it.",
					409,
				);
			}

			const sessionStatusSnapshot = {
				status: lockedRow.status,
				payment_intent_id: lockedRow.payment_intent_id,
				expires_at: Math.floor(lockedRow.expires_at.getTime() / 1000),
				updated_at: lockedRow.updated_at
					? Math.floor(lockedRow.updated_at.getTime() / 1000)
					: null,
			};
			if (!isCheckoutSessionOpen(sessionStatusSnapshot)) {
				throw closedSessionRefusal(sessionStatusSnapshot);
			}

			const previousCurrency = parseCurrency(lockedRow.currency);
			if (previousCurrency === input.targetCurrency) {
				const current =
					await internalAdapter.findCheckoutSessionById(publicSessionId);
				if (!current) {
					throw new ApiError(
						"No checkout session found for this link.",
						"CHECKOUT_SESSION_NOT_FOUND",
						404,
					);
				}
				return {
					switched: false,
					session: current,
					canceledIntents: [],
					abandonedSubscription: null,
					createdIntent: null,
					sessionEvent: null,
					scheduledTransferExpires: [],
				};
			}

			const internalMetadata = internalMetadataOf(lockedRow);
			const switchCount = readCurrencySwitchCount(internalMetadata);
			if (switchCount >= MAX_CHECKOUT_CURRENCY_SWITCHES) {
				throw new ApiError(
					`This checkout session has reached the maximum of ${MAX_CHECKOUT_CURRENCY_SWITCHES} currency switches.`,
					"CURRENCY_SWITCH_LIMIT_EXCEEDED",
					409,
					{
						max_switches: MAX_CHECKOUT_CURRENCY_SWITCHES,
						switch_count: switchCount,
					},
				);
			}

			const lineItems = await ops.findAll("checkout_session_line_items", [
				{ field: "session_id", value: lockedRow.id },
			]);
			const alternateCurrencies = await computeCheckoutAlternateCurrencies(
				adapter,
				lockedRow,
				lineItems,
			);
			if (!alternateCurrencies.includes(input.targetCurrency)) {
				throw new ApiError(
					`Checkout session '${publicSessionId}' cannot switch to currency '${input.targetCurrency}'.`,
					"CURRENCY_MISMATCH",
					400,
					{ param: "currency", currency: input.targetCurrency },
				);
			}

			let nextInternalMetadata = { ...internalMetadata };
			const previousPaymentIntentId = lockedRow.payment_intent_id
				? addPrefix("payment_intents", lockedRow.payment_intent_id)
				: null;
			const canceledIntents: CanceledIntentRecord[] = [];
			const scheduledTransferExpires: ScheduledTransferExpire[] = [];
			let abandonedSubscription: AbandonedCheckoutSubscription | null = null;
			const rawIntentIdsToClose = new Set<string>();
			if (lockedRow.payment_intent_id) {
				rawIntentIdsToClose.add(lockedRow.payment_intent_id);
			}

			if (lockedRow.subscription_id) {
				await internalAdapter.lockSubscription(lockedRow.subscription_id);
				const existingSubscription = await internalAdapter.findSubscriptionById(
					lockedRow.subscription_id,
				);
				if (
					!existingSubscription ||
					existingSubscription.status !== SubscriptionStatus.INCOMPLETE
				) {
					throw transactionInProgressRefusal(
						"This checkout session already started a subscription that cannot switch currency.",
					);
				}
				const subscriptionInvoices = await ops.findAll("invoices", [
					{ field: "subscription_id", value: lockedRow.subscription_id },
				]);
				if (
					subscriptionInvoices.some(
						(invoice) =>
							invoice.status === InvoiceStatus.PAID || invoice.amount_paid > 0,
					)
				) {
					throw transactionInProgressRefusal(
						"A payment for this checkout session's subscription has already been recorded.",
					);
				}
				for (const invoice of subscriptionInvoices) {
					const invoiceIntents =
						await internalAdapter.findPaymentIntentsByInvoice(invoice.id);
					for (const intent of invoiceIntents) {
						rawIntentIdsToClose.add(stripPrefix(intent.id));
					}
				}
			}

			const sortedRawIntentIds = [...rawIntentIdsToClose].sort((a, b) =>
				a.localeCompare(b),
			);
			for (const rawOldIntentId of sortedRawIntentIds) {
				const oldIntentId = addPrefix("payment_intents", rawOldIntentId);
				await internalAdapter.lockPaymentIntent(oldIntentId);
				const attempts =
					await internalAdapter.lockPaymentAttemptsForIntent(oldIntentId);
				const oldIntent =
					await internalAdapter.findPaymentIntentById(oldIntentId);

				const hasAttemptReceipt = attempts.some(
					(attempt) => attempt.receipt_id !== null,
				);
				const directReceipt = hasAttemptReceipt
					? null
					: await ops.findOne("payment_receipts", [
							{
								field: "payment_intent_id",
								value: rawOldIntentId,
							},
						]);
				const intentAllocation =
					hasAttemptReceipt || directReceipt
						? null
						: await ops.findOne("payment_receipt_allocations", [
								{
									field: "payment_intent_id",
									value: rawOldIntentId,
								},
							]);
				const rawAttemptIds = attempts.map((attempt) =>
					stripPrefix(attempt.id),
				);
				const attemptAllocation =
					hasAttemptReceipt ||
					directReceipt ||
					intentAllocation ||
					rawAttemptIds.length === 0
						? null
						: await ops.findOne("payment_receipt_allocations", [
								{ field: "attempt_id", value: rawAttemptIds, operator: "in" },
							]);

				if (
					hasAttemptReceipt ||
					directReceipt !== null ||
					intentAllocation !== null ||
					attemptAllocation !== null ||
					oldIntent?.status === PaymentIntentStatus.SUCCEEDED
				) {
					throw transactionInProgressRefusal(
						"A payment for this checkout session already has a receipt and cannot switch currency.",
					);
				}

				const hasLivePushPrompt = attempts.some(
					(attempt) =>
						attempt.flow === "PUSH_PROMPT" &&
						LIVE_PUSH_PROMPT_STATUSES.has(attempt.status),
				);
				if (hasLivePushPrompt) {
					throw transactionInProgressRefusal(
						"A payment prompt for this checkout session is already in progress.",
					);
				}

				const currentTime = now();
				const fallbackWatchUntil = new Date(
					currentTime.getTime() + FALLBACK_PAYER_TRANSFER_WATCH_MS,
				);
				for (const attempt of attempts) {
					if (
						attempt.flow === "PAYER_TRANSFER" &&
						isLivePaymentAttempt(attempt) &&
						attempt.watch_until === null
					) {
						await ops.update(
							"payment_attempts",
							[{ field: "id", value: stripPrefix(attempt.id) }],
							{
								watch_until: fallbackWatchUntil,
								updated_at: realClock.now(),
							},
						);
						scheduledTransferExpires.push({
							attemptId: attempt.id,
							network: attempt.network,
							runAt: fallbackWatchUntil,
						});
					}
				}

				await closeLiveAttempts(
					{ adapter, internalAdapter },
					oldIntentId,
					"SUPERSEDE",
				);

				if (oldIntent && oldIntent.status !== PaymentIntentStatus.CANCELED) {
					const previousStatus = oldIntent.status;
					const canceled =
						await internalAdapter.updatePaymentIntentStatusIfCurrent(
							oldIntent.id,
							[previousStatus],
							{
								status: PaymentIntentStatus.CANCELED,
								canceled_at: now(),
								metadata: {
									...oldIntent.metadata,
									canceled_from_status: previousStatus,
									cancellation_reason: "currency_switched",
								},
							},
						);
					if (!canceled) {
						throw transactionInProgressRefusal(
							"The checkout session's payment changed while switching currency; retry.",
						);
					}
					const cancelEvent = await internalAdapter.createEvent({
						type: EventsEnum.PAYMENT_INTENT_CANCELED,
						data: { payment_intent: canceled },
						object_type: "payment_intent",
						object_id: canceled.id,
						api_version: ctx.context.version,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_CANCELED,
							canceled.id,
						),
					});
					await internalAdapter.createAuditLog({
						action: AuditAction.CANCEL,
						actor_type: AuditActor.API,
						object_type: "payment_intent",
						object_id: canceled.id,
						changes: {
							before: { status: previousStatus },
							after: {
								status: PaymentIntentStatus.CANCELED,
								cancellation_reason: "currency_switched",
							},
						},
						api_version: ctx.context.version,
						metadata: { request_id: requestId },
					});
					canceledIntents.push({
						paymentIntent: canceled,
						previousStatus,
						event: cancelEvent,
					});
				}

				nextInternalMetadata = withSupersededPaymentIntent(
					nextInternalMetadata,
					oldIntentId,
				);
			}

			if (lockedRow.subscription_id) {
				abandonedSubscription = await abandonCheckoutSubscriptionInTransaction(
					internalAdapter,
					lockedRow.subscription_id,
					{
						apiVersion: ctx.context.version,
						requestId,
						audit: {
							actor_type: AuditActor.API,
							metadata: { request_id: requestId },
						},
					},
				);
				if (!abandonedSubscription) {
					throw transactionInProgressRefusal(
						"The checkout session's subscription changed while switching currency; retry.",
					);
				}
				await ops.removeMany("discount_redemptions", [
					{ field: "subscription_id", value: lockedRow.subscription_id },
				]);
			}

			await ops.update(
				"checkout_sessions",
				[{ field: "id", value: lockedRow.id }],
				{
					currency: input.targetCurrency,
					subscription_id: null,
					updated_at: realClock.now(),
				},
			);

			const pricedLines =
				await internalAdapter.priceCheckoutSessionLineItems(publicSessionId);
			const chargedLines = linesChargedAtSwitch(
				{
					mode: lockedRow.mode,
					trial_period_days: lockedRow.trial_period_days,
				},
				pricedLines,
			);
			const discountRefs = sessionDiscountRefs(lockedRow);
			const sessionDiscounts = await findSessionDiscounts(internalAdapter, {
				discounts: discountRefs,
			});
			const eligibleDiscounts: Array<
				CheckoutDiscountInput & { eligible: boolean[] }
			> = [];
			for (const entry of sessionDiscounts) {
				let effectiveDiscount = entry.discount;
				const storedDiscount = await ops.findOne("discounts", [
					{ field: "id", value: stripPrefix(entry.discount.id) },
				]);
				if (storedDiscount) {
					const resolved = await requireDiscountAmountsIn(
						adapter,
						storedDiscount,
						input.targetCurrency,
					);
					effectiveDiscount = {
						...entry.discount,
						percent_off: resolved.percent_off,
						amount_off: resolved.amount_off,
						currency: resolved.currency
							? parsePublishedCurrency(resolved.currency)
							: null,
						minimum_amount: resolved.minimum_amount,
						maximum_discount_amount: resolved.maximum_discount_amount,
					};
				}
				const applicability = await resolveDiscountApplicability(adapter, {
					discount_id: entry.discount.id,
					customer_id: addPrefix("customers", lockedRow.customer_id),
					items: chargedLines.map((line) => ({
						price_id: line.price_id,
						product_id: line.product_id,
					})),
					include_deleted: true,
				});
				eligibleDiscounts.push({
					...entry,
					discount: effectiveDiscount,
					eligible: applicability.eligible,
				});
			}

			const totals = priceCheckoutLines(chargedLines, eligibleDiscounts, {
				lineTax: lineTaxCalculator(ctx.context.options),
				customerId: addPrefix("customers", lockedRow.customer_id),
				stacking: resolveDiscountStacking(ctx.context.options).stacking,
			});

			let createdIntent: {
				paymentIntent: PaymentIntentResponse;
				event: EventResponse;
			} | null = null;
			if (totals.total > 0) {
				const newIntent = await internalAdapter.createPaymentIntent({
					amount: totals.total,
					currency: input.targetCurrency,
					customer_id: addPrefix("customers", lockedRow.customer_id),
					description: checkoutPaymentDescription(
						publicSessionId,
						chargedLines,
					),
					metadata: { checkout_session_id: publicSessionId },
				});
				const createdEvent = await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_INTENT_CREATED,
					data: { payment_intent: newIntent },
					object_type: "payment_intent",
					object_id: newIntent.id,
					api_version: ctx.context.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_CREATED,
						newIntent.id,
					),
				});
				await internalAdapter.createAuditLog({
					action: AuditAction.CREATE,
					actor_type: AuditActor.API,
					object_type: "payment_intent",
					object_id: newIntent.id,
					changes: { after: newIntent },
					api_version: ctx.context.version,
					metadata: { request_id: requestId },
				});
				nextInternalMetadata = withCheckoutChargeSnapshot(
					nextInternalMetadata,
					{
						payment_intent_id: newIntent.id,
						net_amount: totals.net,
						tax_amount: totals.tax,
						discount_amount: totals.discount,
						discounts: totals.discounts.filter((entry) => entry.amount > 0),
					},
				);
				createdIntent = { paymentIntent: newIntent, event: createdEvent };
			} else {
				nextInternalMetadata =
					withoutCheckoutChargeSnapshot(nextInternalMetadata);
			}

			const ownedRedemptions: DbDiscountRedemption[] = [];
			const trackedIds = readTrackedDiscountRedemptionIds(internalMetadata);
			if (trackedIds.length > 0) {
				const trackedRows = await ops.findAll(
					"discount_redemptions",
					[{ field: "id", value: trackedIds, operator: "in" }],
					{ lock: "update" },
				);
				for (const row of trackedRows) {
					if (row.customer_id === lockedRow.customer_id) {
						ownedRedemptions.push(row);
					}
				}
			}

			const nextTrackedRedemptionIds: string[] = [];
			for (const row of ownedRedemptions) {
				const nextDiscountAmount =
					totals.discounts.find(
						(entry) => stripPrefix(entry.discount_id) === row.discount_id,
					)?.amount ?? 0;
				await ops.removeMany("discount_redemptions", [
					{ field: "id", value: row.id },
				]);
				const replacement = await ops.create("discount_redemptions", {
					discount_id: row.discount_id,
					customer_id: row.customer_id,
					invoice_id: row.invoice_id,
					subscription_id: null,
					discount_code_id: row.discount_code_id,
					discount_amount: nextDiscountAmount,
					currency: input.targetCurrency,
				});
				nextTrackedRedemptionIds.push(replacement.id);
			}

			if (nextTrackedRedemptionIds.length > 0 || trackedIds.length > 0) {
				nextInternalMetadata = withTrackedDiscountRedemptionIds(
					nextInternalMetadata,
					nextTrackedRedemptionIds,
				);
			}
			nextInternalMetadata = withCurrencySwitchCount(
				nextInternalMetadata,
				switchCount + 1,
			);

			await ops.update(
				"checkout_sessions",
				[{ field: "id", value: lockedRow.id }],
				{
					currency: input.targetCurrency,
					subscription_id: null,
					payment_intent_id: createdIntent
						? stripPrefix(createdIntent.paymentIntent.id)
						: null,
					internal_metadata: nextInternalMetadata,
					updated_at: realClock.now(),
				},
			);

			const updatedSession =
				await internalAdapter.findCheckoutSessionById(publicSessionId);
			if (!updatedSession) {
				throw new Error(`Checkout session ${publicSessionId} not found`);
			}

			const sessionEvent = await internalAdapter.createEvent({
				type: EventsEnum.CHECKOUT_SESSION_UPDATED,
				data: {
					checkout_session: updatedSession,
					previous_attributes: {
						currency: previousCurrency,
						payment_intent_id: previousPaymentIntentId,
					},
				},
				object_type: "checkout_session",
				object_id: updatedSession.id,
				api_version: ctx.context.version,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.CHECKOUT_SESSION_UPDATED,
					`${updatedSession.id}:currency:${input.targetCurrency}:${switchCount + 1}`,
				),
			});
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.API,
				object_type: "checkout_session",
				object_id: updatedSession.id,
				changes: {
					before: {
						currency: previousCurrency,
						payment_intent_id: previousPaymentIntentId,
					},
					after: {
						currency: updatedSession.currency,
						payment_intent_id: updatedSession.payment_intent_id,
					},
				},
				api_version: ctx.context.version,
				metadata: { request_id: requestId },
			});

			return {
				switched: true,
				session: updatedSession,
				canceledIntents,
				abandonedSubscription,
				createdIntent,
				sessionEvent,
				scheduledTransferExpires,
			};
		},
		{ requireTransaction: true },
	);

	if (ctx.context.internalQueues) {
		for (const scheduled of outcome.scheduledTransferExpires) {
			await scheduleAttemptExpireJob(
				ctx.context.internalQueues,
				{ attempt_id: scheduled.attemptId, network: scheduled.network },
				scheduled.runAt,
			);
		}
	}

	if (outcome.abandonedSubscription) {
		await runAbandonedCheckoutSubscriptionEffects(
			ctx.context,
			outcome.abandonedSubscription,
		);
	}

	for (const canceled of outcome.canceledIntents) {
		await runPostCommitEffects(ctx, {
			event: canceled.event,
			scope: "checkout.session.currency.cancel_intent",
			task: async () => {
				emitEvent(ctx.context, {
					type: "payment_intent.canceled",
					data: buildEventData({
						domain: "payment_intent",
						action: "canceled",
						resource: canceled.paymentIntent,
						apiEvent: getApiEventMeta(canceled.event),
						details: {
							previousStatus: canceled.previousStatus,
							cancellation_reason: "currency_switched",
						},
					}),
				});
			},
		});
	}

	if (outcome.createdIntent) {
		const created = outcome.createdIntent;
		await runPostCommitEffects(ctx, {
			event: created.event,
			scope: "checkout.session.currency.create_intent",
			task: async () => {
				emitEvent(ctx.context, {
					type: "payment_intent.created",
					data: buildEventData({
						domain: "payment_intent",
						action: "created",
						resource: created.paymentIntent,
						apiEvent: getApiEventMeta(created.event),
					}),
				});
			},
		});
	}

	if (outcome.sessionEvent) {
		await runPostCommitEffects(ctx, {
			event: outcome.sessionEvent,
			scope: "checkout.session.currency",
		});
	}

	return {
		switched: outcome.switched,
		session: outcome.session,
	};
};
