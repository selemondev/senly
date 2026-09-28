import { ApiError, createProviderError } from "@senly/errors";
import { transitionPaymentIntent } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { transitionRefund } from "@senly/machines/refund/refund.transition.machine";
import type { PaymentProvider } from "@senly/shared";
import {
	AgentOrderStatus,
	AuditAction,
	AuditActor,
	BenefitFulfillmentStatus,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	Currency,
	EventsEnum,
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	PaymentProviders,
	ProrationBehavior,
	RefundStatus,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";

import { getCompletedAgentOrderUpdate } from "@/core/agents/order-state-machine";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { emitBenefitFulfillmentEvent } from "@/core/benefits/fulfillment-events";
import {
	grantBenefitsForPurchase,
	retryBenefitsForPayment,
	revokeBenefitsForScope,
} from "@/core/benefits/grant-service";
import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { queueAfterTransactionHook } from "@/core/context";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { VoidedInvoice } from "@/core/invoices/void-invoice";
import {
	runVoidedInvoiceEffects,
	voidSubscriptionInvoicesInTransaction,
} from "@/core/invoices/void-invoice";
import {
	captureTaxPortion,
	getVatBasis,
	paymentCapturedPosting,
	postLedgerGroup,
	refundSettledPosting,
	refundTaxPortion,
} from "@/core/ledger";
import { isCallbackAmountAcceptable } from "@/core/payments/callback-amount";
import {
	DUNNING_SCAN_LEAD_DAYS,
	planDunningAction,
} from "@/core/payments/dunning-cadence";
import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import { quantizeToShillingMinorUnits } from "@/core/payments/money-scale";
import { ProviderCapability, paymentRegistry } from "@/core/payments/registry";
import { dispatchPluginLifecycleHook } from "@/core/plugins/runtime";
import {
	getCallbackTokenSecret,
	signCallbackToken,
} from "@/core/providers/daraja/callback-token";
import {
	classifyProviderInitiationFailure,
	outcomeUnknownMessage,
	outcomeUnknownResolution,
	PROVIDER_OUTCOME_UNKNOWN_CODE,
} from "@/core/providers/daraja/initiation-outcome";
import type { DarajaClient } from "@/core/providers/daraja/types";
import {
	hashProviderPayload,
	serializeProviderPayload,
} from "@/core/providers/provider-events";
import { withDuplicateWorkGuard } from "@/core/redis";
import type {
	BenefitGrantResponse,
	BenefitResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import {
	requeueHeldCollection,
	resumeSubscriptionInTransaction,
	startRestartedPeriod,
} from "@/core/subscriptions/resume";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	InvoiceJobData,
	PaymentCallbackJobData,
	PaymentInitiationJobData,
	PaymentStatusCheckJobData,
	RefundInitiationJobData,
	RefundResultJobData,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";
import { getCurrentUnixTimestamp } from "@/core/utils/time";
import type { ApiVersion } from "@/core/utils/version";
import { DEFAULT_VERSION } from "@/core/utils/version";

import {
	enqueueEmail,
	enqueueInvoiceAutoCharge,
	enqueueInvoiceFinalize,
	enqueuePaymentCallback,
	enqueueSubscriptionResume,
	scheduleNextDunningAttempt,
	schedulePaymentStatusCheck,
	scheduleSubscriptionRenewal,
} from "../queues/jobs";

// STK query only bridges the wait for the callback, so keep the window tight.
const STK_STATUS_RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const;

const TERMINAL_DARAJA_QUERY_RESULT_CODES = new Set([
	"1",
	"2",
	"3",
	"4",
	"8",
	"17",
	"1019",
	"1025",
	"1032",
	"1037",
	"2001",
	"2028",
	"8006",
	"SFC_IC0003",
]);

const getPaymentStatusRetryDelay = (attempt: number) =>
	STK_STATUS_RETRY_DELAYS_MS[
		Math.min(Math.max(attempt - 1, 0), STK_STATUS_RETRY_DELAYS_MS.length - 1)
	];

const reschedulePaymentStatusCheck = async (
	queues: InternalQueues,
	data: PaymentStatusCheckJobData,
) => {
	if (data.attempt >= data.max_attempts) {
		return false;
	}

	await schedulePaymentStatusCheck(
		queues,
		{
			...data,
			attempt: data.attempt + 1,
		},
		getPaymentStatusRetryDelay(data.attempt + 1),
	);
	return true;
};

export const enqueueProviderPaymentResult = async (
	queues: InternalQueues,
	data: {
		provider: PaymentProvider;
		provider_account_id: string;
		payment_intent_id: string;
		provider_transaction_id: string;
		result_code: number;
		result_description: string;
		raw_callback: Record<string, unknown>;
	},
) => {
	const providerEventPayload = {
		provider: data.provider,
		provider_account_id: data.provider_account_id,
		checkout_request_id: data.provider_transaction_id,
		result_code: data.result_code,
		raw_callback: data.raw_callback,
	};

	await enqueuePaymentCallback(queues, {
		...data,
		provider_event_id: hashProviderPayload(providerEventPayload),
		provider_event_payload_hash: hashProviderPayload(data.raw_callback),
	});
};

const recordPaymentIntentQueryIssue = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	code: string,
	message: string,
) => {
	await internalAdapter.updatePaymentIntent(paymentIntentId, {
		last_error: {
			code,
			message,
			timestamp: new Date().toISOString(),
		},
	});
};

const recoverWorkerPaymentIntentInitiationFailure = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	cause: unknown,
) => {
	const message =
		cause instanceof Error
			? cause.message
			: "Failed to initiate provider payment.";

	await internalAdapter.updatePaymentIntentStatusIfCurrent(
		paymentIntentId,
		[PaymentIntentStatus.PROCESSING],
		{
			status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			last_error: {
				code: "PAYMENT_INITIATION_FAILED",
				message,
				timestamp: new Date().toISOString(),
			},
		},
	);
};

const runWorkerPostCommitEffects = async (
	context: PaymentContext,
	event?: { id: string } | null,
	scope?: string,
	task?: () => Promise<unknown>,
) => {
	await runPostCommitEffects(
		{ context },
		{
			event,
			scope,
			task,
		},
	);
};
const getCheckoutBenefitSnapshot = (metadata: unknown): string[] | null => {
	if (!metadata || typeof metadata !== "object") return null;
	const snapshot = (metadata as Record<string, unknown>)._senly_benefit_ids;
	return Array.isArray(snapshot) &&
		snapshot.every((benefitId) => typeof benefitId === "string")
		? (snapshot as string[])
		: null;
};

const getWorkerApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type: string | null;
		object_id: string | null;
		api_version: string | null;
	} | null,
) =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

const getWorkerAuditMetadata = (requestId?: string | null) =>
	requestId ? { metadata: { request_id: requestId } } : {};

const runWorkerResourceTransitionEffects = async (options: {
	context: PaymentContext;
	internalAdapter: InternalAdapter;
	change: {
		result: Record<string, unknown>;
		event: {
			id: string;
			type: string;
			object_type: string | null;
			object_id: string | null;
			api_version: string | null;
			request_id?: string | null;
		} | null;
	};
	scope: string;
	runtimeType: string;
	domain: string;
	action: string;
	objectType: string;
	objectId: string;
	before?: Record<string, unknown>;
	auditAction?: AuditAction;
}) => {
	await runWorkerPostCommitEffects(
		options.context,
		options.change.event,
		options.scope,
		async () => {
			emitEvent(options.context, {
				type: options.runtimeType,
				data: buildEventData({
					domain: options.domain,
					action: options.action,
					resource: options.change.result,
					apiEvent: getWorkerApiEventMeta(options.change.event),
				}),
			});

			const auditApiVersion = options.change.event
				? (options.change.event.api_version ?? DEFAULT_VERSION)
				: DEFAULT_VERSION;

			await options.internalAdapter.createAuditLog({
				action: options.auditAction ?? AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: options.objectType,
				object_id: options.objectId,
				changes: options.before
					? {
							before: options.before,
							after: options.change.result,
						}
					: {
							after: options.change.result,
						},
				api_version: auditApiVersion,
				...getWorkerAuditMetadata(options.change.event?.request_id),
			});
		},
	);
};

const requireCustomer = async (
	internalAdapter: InternalAdapter,
	customerId: string,
) => {
	const customer = await internalAdapter.findCustomerById(customerId);
	if (!customer) {
		throw new Error(`Customer ${customerId} not found`);
	}

	return customer;
};

// Collection is suspended while the invoice's subscription is PAUSED: the job
// completes without work, and resuming re-queues what was held.
const isCollectionSuspended = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string | null,
) => {
	if (!subscriptionId) return false;
	const subscription =
		await internalAdapter.findSubscriptionById(subscriptionId);
	return subscription?.status === SubscriptionStatus.PAUSED;
};

export const handlePaymentInitiation = async (
	data: PaymentInitiationJobData,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaClient: DarajaClient,
) => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		data.payment_intent_id,
	);
	if (!paymentIntent) {
		throw new Error(`Payment intent ${data.payment_intent_id} not found`);
	}

	if (["SUCCEEDED", "CANCELED", "FAILED"].includes(paymentIntent.status)) {
		return;
	}

	// Opt-in callback token: defense-in-depth on top of the Safaricom IP allowlist.
	const callbackSecret = getCallbackTokenSecret();
	const callbackToken = callbackSecret
		? signCallbackToken(data.payment_intent_id, callbackSecret)
		: undefined;

	try {
		const result = await breakers.darajaFn.fire(() =>
			darajaClient.stkPush({
				phone_number: data.phone_number,
				amount: data.amount,
				account_reference: data.account_reference ?? data.payment_intent_id,
				transaction_desc: data.description,
				callback_token: callbackToken,
			}),
		);

		const stkResult = result as Awaited<
			ReturnType<typeof darajaClient.stkPush>
		>;

		await internalAdapter.updatePaymentIntent(data.payment_intent_id, {
			provider_transaction_id: stkResult.CheckoutRequestID,
			provider_metadata: {
				...(paymentIntent.provider_metadata as Record<string, unknown>),
				merchant_request_id: stkResult.MerchantRequestID,
				checkout_request_id: stkResult.CheckoutRequestID,
			},
		});

		await schedulePaymentStatusCheck(
			queues,
			{
				payment_intent_id: data.payment_intent_id,
				provider: data.provider,
				provider_account_id: data.provider_account_id,
				provider_transaction_id: stkResult.CheckoutRequestID,
				attempt: 1,
				max_attempts: STK_STATUS_RETRY_DELAYS_MS.length,
			},
			getPaymentStatusRetryDelay(1),
		);
	} catch (err) {
		if (
			classifyProviderInitiationFailure(err).kind ===
			"ambiguous_transport_failure"
		) {
			// The request may have reached Daraja: do not terminalize or re-send (that can
			// duplicate the prompt). A delayed callback still settles from PROCESSING.
			await internalAdapter.updatePaymentIntent(data.payment_intent_id, {
				last_error: {
					code: PROVIDER_OUTCOME_UNKNOWN_CODE,
					message: outcomeUnknownMessage(err),
					timestamp: new Date().toISOString(),
				},
				provider_metadata: {
					...(paymentIntent.provider_metadata as Record<string, unknown>),
					initiation_outcome: "unknown",
					resolution: outcomeUnknownResolution,
				},
			});
			return;
		}

		const errorInfo = createProviderError(
			data.provider,
			(err as { code?: string })?.code ?? "unknown_error",
		);

		await internalAdapter.updatePaymentIntent(data.payment_intent_id, {
			last_error: {
				code: errorInfo.error.code,
				message: errorInfo.error.message,
				timestamp: new Date().toISOString(),
			},
		});

		throw err;
	}
};

/**
 * VAT portion of a captured payment for the VAT_PAYABLE leg (cash basis); zero
 * when the basis is not cash or no linked invoice resolves.
 */
const resolveCaptureTaxPortion = async (
	paymentIntent: { id: string; amount: number; invoice_id?: string | null },
	internalAdapter: InternalAdapter,
	context: PaymentContext,
): Promise<number> => {
	if (getVatBasis(context.options) !== "cash") {
		return 0;
	}
	if (!paymentIntent.invoice_id) {
		context.logger.warn(
			"Payment capture has no linked invoice; posting full gross to REVENUE — flag for review",
			{ payment: { paymentIntentId: paymentIntent.id } },
		);
		return 0;
	}
	const invoice = await internalAdapter.findInvoiceById(
		paymentIntent.invoice_id,
	);
	if (!invoice) {
		context.logger.warn(
			"Payment capture references a missing invoice; posting full gross to REVENUE — flag for review",
			{
				payment: { paymentIntentId: paymentIntent.id },
				invoice: { invoiceId: paymentIntent.invoice_id },
			},
		);
		return 0;
	}
	return captureTaxPortion({
		gross: paymentIntent.amount,
		invoiceTotal: invoice.total,
		invoiceTax: invoice.tax,
	});
};

const sumLedgerLegs = (
	legs: ReadonlyArray<Record<string, unknown>>,
	account: LedgerAccount,
	direction: LedgerDirection,
): number =>
	legs.reduce(
		(sum, leg) =>
			leg.account === account && leg.direction === direction
				? sum + (leg.amount as number)
				: sum,
		0,
	);

/**
 * VAT portion to un-book for this refund: the original capture's posted VAT leg
 * minus what prior refunds already un-booked.
 *
 * Race-free only because `refunds_in_flight_idx` allows one in-flight refund per
 * intent; if that index is dropped this read-then-post can over-drain VAT_PAYABLE.
 */
export const resolveRefundTaxPortion = async (
	refund: { id: string; amount: number; payment_intent_id: string },
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
): Promise<number> => {
	const { findMany } = getAdapterOperations(adapter);
	const captureLegs = await findMany("ledger_entries", [
		{ field: "source_type", value: "payment_intent" },
		{ field: "source_id", value: refund.payment_intent_id },
	]);
	const capturedTax = sumLedgerLegs(
		captureLegs,
		LedgerAccount.VAT_PAYABLE,
		LedgerDirection.CREDIT,
	);
	if (capturedTax <= 0) {
		return 0;
	}
	const capturedGross = sumLedgerLegs(
		captureLegs,
		LedgerAccount.MPESA_CLEARING,
		LedgerDirection.DEBIT,
	);

	const siblingRefunds = await internalAdapter.findRefundsByPaymentIntent(
		refund.payment_intent_id,
	);
	const priorRefundIds = siblingRefunds
		.filter(
			(sibling) =>
				sibling.status === RefundStatus.SUCCEEDED && sibling.id !== refund.id,
		)
		.map((sibling) => sibling.id);

	let previouslyRefundedTax = 0;
	let previouslyRefundedGross = 0;
	if (priorRefundIds.length > 0) {
		const priorLegs = await findMany("ledger_entries", [
			{ field: "source_type", value: "refund" },
			{ field: "source_id", value: priorRefundIds, operator: "in" },
		]);
		previouslyRefundedTax = sumLedgerLegs(
			priorLegs,
			LedgerAccount.VAT_PAYABLE,
			LedgerDirection.DEBIT,
		);
		previouslyRefundedGross = sumLedgerLegs(
			priorLegs,
			LedgerAccount.MPESA_CLEARING,
			LedgerDirection.CREDIT,
		);
	}

	return refundTaxPortion({
		refundAmount: refund.amount,
		capturedGross,
		capturedTax,
		previouslyRefundedGross,
		previouslyRefundedTax,
	});
};

export const handlePaymentCallbackDurable = async (
	data: PaymentCallbackJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		data.payment_intent_id,
	);
	if (!paymentIntent) {
		throw new Error(`Payment intent ${data.payment_intent_id} not found`);
	}

	const success = data.result_code === 0;

	// M-Pesa callbacks are IP-allowlisted, not signed: never settle a success whose amount
	// is missing or differs from the requested one; leave it for the status sweep.
	if (
		success &&
		!isCallbackAmountAcceptable(paymentIntent.amount, data.amount)
	) {
		context.logger.warn(
			"Refusing to settle STK callback: reported amount is missing or does not match the requested amount",
			{
				payment: { paymentIntentId: paymentIntent.id },
				amountMismatch: {
					reported: data.amount,
					expected: paymentIntent.amount,
				},
			},
		);
		return;
	}

	if (success) {
		// Cash-basis VAT: peel the tax portion into VAT_PAYABLE. Invoice tax is
		// immutable once payable, so this read is race-safe.
		const captureTax = await resolveCaptureTaxPortion(
			paymentIntent,
			internalAdapter,
			context,
		);
		const paymentIntentSucceeded = await (async () => {
			try {
				return await atomicStateChange(adapter, internalAdapter, {
					execute: async () => {
						const providerEvent =
							await internalAdapter.createProviderEventRecord({
								provider: data.provider,
								provider_account_id: data.provider_account_id,
								event_id: data.provider_event_id,
								event_type: "stk.callback",
								payment_intent_id: data.payment_intent_id,
								raw_payload: serializeProviderPayload(data.raw_callback),
								payload_hash: data.provider_event_payload_hash,
								status: "processing",
							});

						const transitioned =
							await internalAdapter.updatePaymentIntentStatusIfCurrent(
								data.payment_intent_id,
								[
									PaymentIntentStatus.REQUIRES_CONFIRMATION,
									PaymentIntentStatus.REQUIRES_ACTION,
									PaymentIntentStatus.PROCESSING,
								],
								{
									status: PaymentIntentStatus.SUCCEEDED,
									provider_transaction_id: data.provider_transaction_id,
									provider_metadata: {
										...data.raw_callback,
										merchant_request_id: data.merchant_request_id,
										checkout_request_id: data.provider_transaction_id,
										provider_receipt_number: data.provider_receipt_number,
									},
									completed_at: new Date(),
								},
							);

						if (!transitioned) {
							await internalAdapter.updateProviderEventRecord(
								providerEvent.id,
								{
									status: "ignored",
									processed_at: new Date(),
								},
							);
						} else {
							// Exactly-once: same transaction as the SUCCEEDED CAS and the unique
							// provider_event_records insert. M-PESA settles whole shillings, so book
							// the ceil'd amount collected and credit the over-collection to the customer.
							const collected = quantizeToShillingMinorUnits(
								paymentIntent.amount,
							);
							await postLedgerGroup(
								adapter,
								paymentCapturedPosting({
									amount: paymentIntent.amount,
									tax: captureTax,
									settlementExcess: collected - paymentIntent.amount,
									sourceId: data.payment_intent_id,
								}),
							);
						}

						return {
							paymentIntent: transitioned,
							providerEvent,
						};
					},
					event: (result) =>
						result.paymentIntent
							? {
									type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
									data: { payment_intent: result.paymentIntent },
									object_type: "payment_intent",
									object_id: data.payment_intent_id,
									api_version: apiVersion,
									request_id: `cb:${data.provider_transaction_id}`,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYMENT_INTENT_SUCCEEDED,
										data.payment_intent_id,
									),
								}
							: null,
					afterEvent: async ({ result, event }) => {
						if (!result.paymentIntent) return;

						await internalAdapter.updateProviderEventRecord(
							result.providerEvent.id,
							{
								status: "processed",
								processed_at: new Date(),
							},
						);

						await internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.SYSTEM,
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							changes: {
								before: paymentIntent,
								after: result.paymentIntent,
							},
							api_version: event.api_version,
							metadata: {
								request_id: `cb:${data.provider_transaction_id}`,
							},
						});
					},
				});
			} catch (error) {
				if (isUniqueConstraintViolation(error)) {
					return {
						result: {
							paymentIntent: null,
							providerEvent: null,
						},
						event: null,
					};
				}
				throw error;
			}
		})();

		const newlySucceededPaymentIntent =
			paymentIntentSucceeded.result.paymentIntent;
		if (!newlySucceededPaymentIntent) {
			const currentPaymentIntent = await internalAdapter.findPaymentIntentById(
				data.payment_intent_id,
			);
			if (currentPaymentIntent?.status !== PaymentIntentStatus.SUCCEEDED) {
				return;
			}
		} else {
			await runWorkerPostCommitEffects(
				context,
				paymentIntentSucceeded.event,
				"payment_intent.succeeded",
				async () => {
					emitEvent(context, {
						type: "payment_intent.succeeded",
						data: buildEventData({
							domain: "payment_intent",
							action: "succeeded",
							resource: newlySucceededPaymentIntent,
							apiEvent: getWorkerApiEventMeta(paymentIntentSucceeded.event),
						}),
					});
				},
			);
		}

		// Complete a linked checkout session so workflows such as agent orders
		// inherit the terminal payment state.
		const checkoutSession =
			await internalAdapter.findCheckoutSessionByPaymentIntentId(
				data.payment_intent_id,
			);

		if (checkoutSession) {
			let completedCheckoutSession =
				checkoutSession.status === CheckoutSessionStatus.COMPLETE
					? checkoutSession
					: null;
			if (checkoutSession.status !== CheckoutSessionStatus.COMPLETE) {
				const completedAt = getCurrentUnixTimestamp();

				const checkoutSessionCompleted = await atomicStateChange(
					adapter,
					internalAdapter,
					{
						execute: async () => {
							let completionMetadata:
								| typeof checkoutSession.metadata
								| undefined;
							if (
								checkoutSession.mode === CheckoutSessionMode.PAYMENT &&
								getCheckoutBenefitSnapshot(checkoutSession.metadata) === null
							) {
								const lineItems =
									await internalAdapter.findCheckoutSessionLineItemsBySession(
										stripPrefix(checkoutSession.id),
									);
								const productIds = new Set<string>();
								for (const lineItem of lineItems.data) {
									const price = await internalAdapter.findPriceById(
										lineItem.price_id,
									);
									if (price) productIds.add(price.product_id);
								}
								const benefits = await internalAdapter.findBenefitsForProducts([
									...productIds,
								]);
								completionMetadata = {
									...checkoutSession.metadata,
									_senly_benefit_ids: benefits.map((benefit) => benefit.id),
								};
							}

							return internalAdapter.completeOpenCheckoutSession(
								stripPrefix(checkoutSession.id),
								completedAt,
								completionMetadata,
							);
						},
						event: (session) =>
							session
								? {
										type: EventsEnum.CHECKOUT_SESSION_COMPLETED,
										data: { checkout_session: session },
										object_type: "checkout_session",
										object_id: stripPrefix(checkoutSession.id),
										api_version: apiVersion,
										request_id: `cb:${data.provider_transaction_id}`,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.CHECKOUT_SESSION_COMPLETED,
											stripPrefix(checkoutSession.id),
										),
									}
								: null,
						afterEvent: async () => {
							const agentOrder =
								await internalAdapter.findAgentOrderByCheckoutSessionId(
									stripPrefix(checkoutSession.id),
								);

							if (
								agentOrder &&
								agentOrder.status !== AgentOrderStatus.COMPLETED
							) {
								const completedOrderChange = await atomicStateChange(
									adapter,
									internalAdapter,
									{
										execute: () =>
											internalAdapter.updateAgentOrderIfStatus(
												stripPrefix(agentOrder.id),
												[AgentOrderStatus.CHECKOUT_CREATED],
												getCompletedAgentOrderUpdate(agentOrder),
											),
										event: (order) =>
											order
												? {
														type: EventsEnum.AGENT_ORDER_UPDATED,
														data: {
															agent_order: order,
															previous_attributes: {
																status: agentOrder.status,
															},
														},
														object_type: "agent_order",
														object_id: stripPrefix(agentOrder.id),
														api_version: apiVersion,
														request_id: `cb:${data.provider_transaction_id}`,
														idempotency_key: generateEventIdempotencyKey(
															EventsEnum.AGENT_ORDER_UPDATED,
															`${stripPrefix(agentOrder.id)}:completed`,
														),
													}
												: null,
									},
								);

								const completedOrder = completedOrderChange.result;
								if (!completedOrder) return;

								await internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.SYSTEM,
									object_type: "agent_order",
									object_id: agentOrder.id,
									changes: {
										before: agentOrder,
										after: completedOrder,
									},
									api_version: apiVersion,
									metadata: {
										request_id: `cb:${data.provider_transaction_id}`,
									},
								});

								await queueAfterTransactionHook(() =>
									runPostCommitEffects(
										{ context },
										{
											event: completedOrderChange.event,
											scope: "agent.order.complete",
											task: async () => {
												emitEvent(context, {
													type: "agent_order.updated",
													data: buildEventData({
														domain: "agent_order",
														action: "updated",
														resource: completedOrder,
														apiEvent: completedOrderChange.event
															? {
																	id: completedOrderChange.event.id,
																	type: completedOrderChange.event.type,
																	objectType:
																		completedOrderChange.event.object_type ??
																		null,
																	objectId:
																		completedOrderChange.event.object_id ??
																		null,
																	apiVersion:
																		completedOrderChange.event.api_version ??
																		null,
																}
															: null,
													}),
												});
											},
										},
									),
								);
							}
						},
					},
				);

				const completedSession = checkoutSessionCompleted.result;

				if (!completedSession) {
					const currentSession = await internalAdapter.findCheckoutSessionById(
						stripPrefix(checkoutSession.id),
					);
					completedCheckoutSession =
						currentSession?.status === CheckoutSessionStatus.COMPLETE
							? currentSession
							: null;
					context.logger.warn(
						"Payment succeeded for a checkout session that is no longer OPEN; skipping session completion side effects",
						{
							checkout_session_id: checkoutSession.id,
							payment_intent_id: data.payment_intent_id,
							provider_transaction_id: data.provider_transaction_id,
						},
					);
				} else {
					completedCheckoutSession = completedSession;
					await runWorkerPostCommitEffects(
						context,
						checkoutSessionCompleted.event,
						"checkout_session.completed",
						async () => {
							emitEvent(context, {
								type: "checkout_session.completed",
								data: buildEventData({
									domain: "checkout_session",
									action: "completed",
									resource: completedSession,
									apiEvent: getWorkerApiEventMeta(
										checkoutSessionCompleted.event,
									),
								}),
							});

							await internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.SYSTEM,
								object_type: "checkout_session",
								object_id: checkoutSession.id,
								changes: {
									before: checkoutSession,
									after: completedSession,
								},
								api_version: apiVersion,
								metadata: {
									request_id: `cb:${data.provider_transaction_id}`,
								},
							});
						},
					);
				}
			} else {
				const agentOrder =
					await internalAdapter.findAgentOrderByCheckoutSessionId(
						stripPrefix(checkoutSession.id),
					);

				if (agentOrder && agentOrder.status !== AgentOrderStatus.COMPLETED) {
					const completedOrderChange = await atomicStateChange(
						adapter,
						internalAdapter,
						{
							execute: () =>
								internalAdapter.updateAgentOrderIfStatus(
									stripPrefix(agentOrder.id),
									[AgentOrderStatus.CHECKOUT_CREATED],
									getCompletedAgentOrderUpdate(agentOrder),
								),
							event: (order) =>
								order
									? {
											type: EventsEnum.AGENT_ORDER_UPDATED,
											data: {
												agent_order: order,
												previous_attributes: {
													status: agentOrder.status,
												},
											},
											object_type: "agent_order",
											object_id: stripPrefix(agentOrder.id),
											api_version: apiVersion,
											request_id: `cb:${data.provider_transaction_id}`,
											idempotency_key: generateEventIdempotencyKey(
												EventsEnum.AGENT_ORDER_UPDATED,
												`${stripPrefix(agentOrder.id)}:completed`,
											),
										}
									: null,
							afterEvent: async ({ result, event }) => {
								if (!result) return;
								await internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.SYSTEM,
									object_type: "agent_order",
									object_id: agentOrder.id,
									changes: {
										before: agentOrder,
										after: result,
									},
									api_version: event.api_version,
									metadata: {
										request_id: `cb:${data.provider_transaction_id}`,
									},
								});
							},
						},
					);

					const completedOrder = completedOrderChange.result;

					if (completedOrder) {
						await runPostCommitEffects(
							{ context },
							{
								event: completedOrderChange.event,
								scope: "agent.order.complete.repair",
								task: async () => {
									emitEvent(context, {
										type: "agent_order.updated",
										data: buildEventData({
											domain: "agent_order",
											action: "updated",
											resource: completedOrder,
											apiEvent: completedOrderChange.event
												? {
														id: completedOrderChange.event.id,
														type: completedOrderChange.event.type,
														objectType:
															completedOrderChange.event.object_type ?? null,
														objectId:
															completedOrderChange.event.object_id ?? null,
														apiVersion:
															completedOrderChange.event.api_version ?? null,
													}
												: null,
										}),
									});
								},
							},
						);
					}
				}
			}

			if (completedCheckoutSession?.mode === CheckoutSessionMode.PAYMENT) {
				const benefitIds = getCheckoutBenefitSnapshot(
					completedCheckoutSession.metadata,
				);
				if (benefitIds) {
					await grantBenefitsForPurchase(context, {
						customerId: completedCheckoutSession.customer_id,
						benefitIds,
						paymentIntentId: data.payment_intent_id,
					});
				} else {
					// Pre-snapshot sessions can retry only grants already recorded for
					// this payment. Catalog discovery here would grant later additions.
					await retryBenefitsForPayment(context, {
						customerId: completedCheckoutSession.customer_id,
						paymentIntentId: data.payment_intent_id,
					});
				}
			}
		}

		if (paymentIntent.invoice_id) {
			const invoiceId = paymentIntent.invoice_id;
			const invoice = await internalAdapter.findInvoiceById(invoiceId);

			if (invoice && invoice.status !== "PAID") {
				const invoicePaid = await atomicStateChange(adapter, internalAdapter, {
					execute: () =>
						internalAdapter.payInvoiceIfCurrent(
							invoiceId,
							[InvoiceStatus.OPEN],
							{
								paid_at: getCurrentUnixTimestamp(),
								...(invoice.payment_method_id !== null && {
									payment_method_id: invoice.payment_method_id,
								}),
							},
						),
					event: (invoiceResult) =>
						invoiceResult
							? {
									type: EventsEnum.INVOICE_PAID,
									data: { invoice: invoiceResult },
									object_type: "invoice",
									object_id: invoiceId,
									api_version: apiVersion,
									request_id: `cb:${data.provider_transaction_id}`,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.INVOICE_PAID,
										invoiceId,
									),
								}
							: null,
				});

				const paidInvoice = invoicePaid.result;

				if (paidInvoice) {
					await runWorkerPostCommitEffects(
						context,
						invoicePaid.event,
						"invoice.paid",
						async () => {
							emitEvent(context, {
								type: "invoice.paid",
								data: buildEventData({
									domain: "invoice",
									action: "paid",
									resource: paidInvoice,
									apiEvent: getWorkerApiEventMeta(invoicePaid.event),
								}),
							});

							await internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.SYSTEM,
								object_type: "invoice",
								object_id: invoice.id,
								changes: {
									before: invoice,
									after: paidInvoice,
								},
								api_version: apiVersion,
								metadata: {
									request_id: `cb:${data.provider_transaction_id}`,
								},
							});
						},
					);
				}
			}
		}
	} else {
		const errorInfo = createProviderError(
			data.provider,
			String(data.result_code),
		);

		const paymentIntentFailed = await (async () => {
			try {
				return await atomicStateChange(adapter, internalAdapter, {
					execute: async () => {
						const providerEvent =
							await internalAdapter.createProviderEventRecord({
								provider: data.provider,
								provider_account_id: data.provider_account_id,
								event_id: data.provider_event_id,
								event_type: "stk.callback",
								payment_intent_id: data.payment_intent_id,
								raw_payload: serializeProviderPayload(data.raw_callback),
								payload_hash: data.provider_event_payload_hash,
								status: "processing",
							});

						const transitioned =
							await internalAdapter.updatePaymentIntentStatusIfCurrent(
								data.payment_intent_id,
								[
									PaymentIntentStatus.REQUIRES_CONFIRMATION,
									PaymentIntentStatus.REQUIRES_ACTION,
									PaymentIntentStatus.PROCESSING,
								],
								{
									status: PaymentIntentStatus.FAILED,
									provider_metadata: {
										...data.raw_callback,
										merchant_request_id: data.merchant_request_id,
										checkout_request_id: data.provider_transaction_id,
										provider_receipt_number: data.provider_receipt_number,
									},
									last_error: {
										code: errorInfo.error.code as string,
										message: errorInfo.error.message,
										timestamp: new Date().toISOString(),
									},
								},
							);

						if (!transitioned) {
							await internalAdapter.updateProviderEventRecord(
								providerEvent.id,
								{
									status: "ignored",
									processed_at: new Date(),
								},
							);
						}

						return {
							paymentIntent: transitioned,
							providerEvent,
						};
					},
					event: (result) =>
						result.paymentIntent
							? {
									type: EventsEnum.PAYMENT_INTENT_FAILED,
									data: {
										payment_intent: result.paymentIntent,
										error: errorInfo.error,
									},
									object_type: "payment_intent",
									object_id: data.payment_intent_id,
									api_version: apiVersion,
									request_id: `cb:${data.provider_transaction_id}`,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYMENT_INTENT_FAILED,
										data.payment_intent_id,
									),
								}
							: null,
					afterEvent: async ({ result, event }) => {
						if (!result.paymentIntent) return;

						await internalAdapter.updateProviderEventRecord(
							result.providerEvent.id,
							{
								status: "processed",
								processed_at: new Date(),
							},
						);

						await internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.SYSTEM,
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							changes: {
								before: paymentIntent,
								after: result.paymentIntent,
							},
							api_version: event.api_version,
							metadata: {
								request_id: `cb:${data.provider_transaction_id}`,
							},
						});
					},
				});
			} catch (error) {
				if (isUniqueConstraintViolation(error)) {
					return {
						result: {
							paymentIntent: null,
							providerEvent: null,
						},
						event: null,
					};
				}
				throw error;
			}
		})();

		if (!paymentIntentFailed.result.paymentIntent) {
			return;
		}

		await runWorkerPostCommitEffects(
			context,
			paymentIntentFailed.event,
			"payment_intent.failed",
			async () => {
				const failedPaymentIntent = paymentIntentFailed.result.paymentIntent!;

				emitEvent(context, {
					type: "payment_intent.failed",
					data: buildEventData({
						domain: "payment_intent",
						action: "failed",
						outcome: "failed",
						resource: failedPaymentIntent,
						apiEvent: getWorkerApiEventMeta(paymentIntentFailed.event),
						error: {
							name: "ProviderError",
							message: errorInfo.error.message,
							code: errorInfo.error.code,
							statusCode: 402,
						},
					}),
				});
			},
		);
	}
};

export const handlePaymentCallback = async (
	data: PaymentCallbackJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) =>
	withDuplicateWorkGuard(
		{
			redis: context.options.redis,
			key: `coord:payment:callback:${data.provider}:${data.provider_event_id}`,
			ttlMs: 30_000,
			logger: context.logger,
			runWhenContended: true,
			fields: {
				provider: {
					provider: data.provider,
					providerEventId: data.provider_event_id,
					providerTransactionId: data.provider_transaction_id,
					providerAccountId: data.provider_account_id,
					callbackType: "stk.callback",
				},
				payment: {
					paymentIntentId: data.payment_intent_id,
				},
				queue: {
					queueName: "payment",
					workerName: "payment-worker",
				},
				details: {
					coordinationMode: "best_effort",
					correctnessBoundary: "database",
				},
			},
		},
		() =>
			handlePaymentCallbackDurable(
				data,
				context,
				internalAdapter,
				adapter,
				apiVersion,
			),
	);

const handlePaymentStatusCheckDurable = async (
	data: PaymentStatusCheckJobData,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaClient: DarajaClient,
) => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		data.payment_intent_id,
	);
	if (!paymentIntent) return;

	if (["SUCCEEDED", "CANCELED", "FAILED"].includes(paymentIntent.status)) {
		return;
	}

	const recordFinalStatusCheckIssue = async (code: string, message: string) => {
		await recordPaymentIntentQueryIssue(
			internalAdapter,
			data.payment_intent_id,
			code,
			message,
		);
	};

	try {
		const result = await breakers.darajaFn.fire(() =>
			darajaClient.stkQuery({
				checkout_request_id: data.provider_transaction_id,
			}),
		);

		const queryResult = result as Awaited<
			ReturnType<typeof darajaClient.stkQuery>
		>;
		const responseCode = queryResult.ResponseCode;
		const resultCode = queryResult.ResultCode;

		if (responseCode !== "0") {
			const retried = await reschedulePaymentStatusCheck(queues, data);

			if (!retried) {
				await recordFinalStatusCheckIssue(
					responseCode || "DARAJA_STK_QUERY_FAILED",
					queryResult.ResponseDescription ||
						"Daraja did not accept the STK query request.",
				);
			}
			return;
		}

		if (resultCode === "0") {
			await enqueueProviderPaymentResult(queues, {
				provider: data.provider,
				provider_account_id: data.provider_account_id,
				payment_intent_id: data.payment_intent_id,
				provider_transaction_id: data.provider_transaction_id,
				result_code: 0,
				result_description: queryResult.ResultDesc,
				raw_callback: queryResult as unknown as Record<string, unknown>,
			});
			return;
		}

		if (TERMINAL_DARAJA_QUERY_RESULT_CODES.has(resultCode)) {
			await enqueueProviderPaymentResult(queues, {
				provider: data.provider,
				provider_account_id: data.provider_account_id,
				payment_intent_id: data.payment_intent_id,
				provider_transaction_id: data.provider_transaction_id,
				result_code: Number.isNaN(Number(resultCode)) ? -1 : Number(resultCode),
				result_description: queryResult.ResultDesc,
				raw_callback: queryResult as unknown as Record<string, unknown>,
			});
			return;
		}

		const retried = await reschedulePaymentStatusCheck(queues, data);
		if (!retried) {
			await recordFinalStatusCheckIssue(
				"DARAJA_STK_QUERY_INCONCLUSIVE",
				queryResult.ResultDesc ||
					"Daraja STK query remained non-terminal after the retry window.",
			);
		}
	} catch (error) {
		const retried = await reschedulePaymentStatusCheck(queues, data);

		if (!retried) {
			await recordFinalStatusCheckIssue(
				"DARAJA_STK_STATUS_CHECK_FAILED",
				error instanceof Error
					? error.message
					: "Daraja STK reconciliation failed after the retry window.",
			);
		}
	}
};

export const handlePaymentStatusCheck = async (
	data: PaymentStatusCheckJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaClient: DarajaClient,
) =>
	withDuplicateWorkGuard(
		{
			redis: context.options.redis,
			key: `coord:payment:status_check:${data.provider}:${data.provider_transaction_id}`,
			ttlMs: 25_000,
			logger: context.logger,
			skipReason: "status_check_already_in_progress",
			fields: {
				provider: {
					provider: data.provider,
					providerTransactionId: data.provider_transaction_id,
					providerAccountId: data.provider_account_id,
				},
				payment: {
					paymentIntentId: data.payment_intent_id,
				},
				queue: {
					queueName: "payment",
					workerName: "payment-worker",
				},
				details: {
					coordinationMode: "best_effort",
					correctnessBoundary: "database",
					attempt: data.attempt,
				},
			},
		},
		() =>
			handlePaymentStatusCheckDurable(
				data,
				internalAdapter,
				queues,
				breakers,
				darajaClient,
			),
	);

const emitRefundLifecycle = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	change: {
		result: Record<string, unknown>;
		event: {
			id: string;
			type: string;
			object_type: string | null;
			object_id: string | null;
			api_version: string | null;
			request_id?: string | null;
		} | null;
	},
	options: {
		scope: string;
		runtimeType: string;
		action: string;
		objectId: string;
		outcome?: "succeeded" | "failed";
		error?: { name: string; message: string; code: string; statusCode: number };
		before?: Record<string, unknown>;
	},
) => {
	await runWorkerPostCommitEffects(
		context,
		change.event,
		options.scope,
		async () => {
			emitEvent(context, {
				type: options.runtimeType,
				data: buildEventData({
					domain: "refund",
					action: options.action,
					outcome: options.outcome ?? "succeeded",
					resource: change.result,
					apiEvent: getWorkerApiEventMeta(change.event),
					error: options.error ?? null,
				}),
			});

			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "refund",
				object_id: options.objectId,
				changes: options.before
					? { before: options.before, after: change.result }
					: { after: change.result },
				api_version: change.event?.api_version ?? DEFAULT_VERSION,
				...getWorkerAuditMetadata(change.event?.request_id),
			});
		},
	);
};

/**
 * CAS a refund PROCESSING→FAILED and emit `refund.failed`, for reversals that
 * could not even be attempted.
 */
export const markRefundInitiationFailed = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	refund: { id: string; status: string; provider_metadata: unknown },
	failureReason: string,
	extraMetadata?: Record<string, unknown>,
) => {
	if (refund.status === RefundStatus.PROCESSING) {
		transitionRefund(RefundStatus.PROCESSING, { type: "REFUND_FAILED" });
	}

	const change = await atomicStateChange(adapter, internalAdapter, {
		execute: () =>
			internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				[RefundStatus.PROCESSING],
				{
					status: RefundStatus.FAILED,
					failed_at: new Date(),
					failure_reason: failureReason,
					provider_metadata: {
						...(refund.provider_metadata as Record<string, unknown>),
						...extraMetadata,
					},
				},
			),
		event: (result) =>
			result
				? {
						type: EventsEnum.REFUND_FAILED,
						data: {
							refund: result,
							error: { code: "REFUND_FAILED", message: failureReason },
						},
						object_type: "refund",
						object_id: refund.id,
						api_version: apiVersion,
						request_id: `refund:${refund.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.REFUND_FAILED,
							`${refund.id}:failed`,
						),
					}
				: null,
	});

	const failedRefund = change.result;
	if (!failedRefund) return;

	await emitRefundLifecycle(
		context,
		internalAdapter,
		{ result: failedRefund, event: change.event },
		{
			scope: "refund.failed",
			runtimeType: "refund.failed",
			action: "failed",
			objectId: refund.id,
			outcome: "failed",
			error: {
				name: "ProviderError",
				message: failureReason,
				code: "REFUND_FAILED",
				statusCode: 402,
			},
		},
	);
};

export const handleRefundInitiation = async (
	data: RefundInitiationJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	breakers: ProviderCircuitBreakers,
) => {
	const refund = await internalAdapter.findRefundById(data.refund_id);
	if (!refund) {
		throw new Error(`Refund ${data.refund_id} not found`);
	}

	// A replayed job for an already-terminal refund is a no-op.
	if (refund.status !== RefundStatus.PROCESSING) {
		return;
	}

	const paymentIntent = await internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	const providerTransactionId = paymentIntent?.provider_transaction_id ?? null;

	if (!providerTransactionId) {
		await markRefundInitiationFailed(
			context,
			internalAdapter,
			adapter,
			apiVersion,
			refund,
			"Original payment has no provider transaction id to reverse.",
		);
		return;
	}

	try {
		const provider = paymentRegistry.assertSupports(
			refund.provider,
			ProviderCapability.REVERSE,
		);

		const ack = (await breakers.darajaFn.fire(() =>
			provider.reverse!({
				providerTransactionId,
				amount: refund.amount,
				remarks: refund.description ?? undefined,
			}),
		)) as Awaited<ReturnType<NonNullable<typeof provider.reverse>>>;

		if (!ack.accepted) {
			await markRefundInitiationFailed(
				context,
				internalAdapter,
				adapter,
				apiVersion,
				refund,
				"Provider did not accept the reversal request.",
				{ reversal_ack: ack.raw },
			);
			return;
		}

		// Persist correlation keys so the async reversal Result can be matched back;
		// the OriginatorConversationID goes on the queryable `provider_reference`.
		await internalAdapter.updateRefund(data.refund_id, {
			...(ack.originatorConversationId
				? { provider_reference: ack.originatorConversationId }
				: {}),
			provider_metadata: {
				...(refund.provider_metadata as Record<string, unknown>),
				originator_conversation_id: ack.originatorConversationId,
				conversation_id: ack.conversationId,
				reversal_ack: ack.raw,
			},
		});
	} catch (err) {
		if (
			classifyProviderInitiationFailure(err).kind ===
			"ambiguous_transport_failure"
		) {
			// The reversal may have been accepted; the acknowledgement was lost. Do
			// not mark the refund failed and do not re-send (that can double-reverse).
			// Leave it PROCESSING and surface it for reconciliation.
			await internalAdapter.updateRefund(data.refund_id, {
				failure_reason:
					"Reversal outcome unknown: acknowledgement not received.",
				provider_metadata: {
					...(refund.provider_metadata as Record<string, unknown>),
					initiation_outcome: "unknown",
					resolution: outcomeUnknownResolution,
				},
			});
			return;
		}

		await internalAdapter.updateRefund(data.refund_id, {
			failure_reason:
				err instanceof Error ? err.message : "Reversal initiation failed.",
		});
		throw err;
	}
};

const handleRefundResultDurable = async (
	data: RefundResultJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const refund = await internalAdapter.findRefundById(data.refund_id);
	if (!refund) {
		throw new Error(`Refund ${data.refund_id} not found`);
	}

	const success = data.result_code === 0;
	const nextStatus = success ? RefundStatus.SUCCEEDED : RefundStatus.FAILED;
	const failureReason = success
		? null
		: `Reversal failed (code ${data.result_code}): ${data.result_description}`;

	const change = await (async () => {
		try {
			return await atomicStateChange(adapter, internalAdapter, {
				execute: async () => {
					const providerEvent = await internalAdapter.createProviderEventRecord(
						{
							provider: data.provider,
							provider_account_id: data.provider_account_id,
							event_id: data.provider_event_id,
							event_type: "reversal.result",
							payment_intent_id: refund.payment_intent_id,
							raw_payload: serializeProviderPayload(data.raw_callback),
							payload_hash: data.provider_event_payload_hash,
							status: "processing",
						},
					);

					if (refund.status === RefundStatus.PROCESSING) {
						transitionRefund(RefundStatus.PROCESSING, {
							type: success ? "REFUND_SUCCEEDED" : "REFUND_FAILED",
						});
					}

					const transitioned =
						await internalAdapter.updateRefundStatusIfCurrent(
							data.refund_id,
							[RefundStatus.PROCESSING],
							{
								status: nextStatus,
								...(success
									? {
											succeeded_at: new Date(),
											...(data.provider_transaction_id
												? { provider_reference: data.provider_transaction_id }
												: {}),
										}
									: { failed_at: new Date(), failure_reason: failureReason }),
								provider_metadata: {
									...(refund.provider_metadata as Record<string, unknown>),
									reversal_result: data.raw_callback,
									reversal_result_code: data.result_code,
									reversal_result_desc: data.result_description,
									reversal_transaction_id: data.provider_transaction_id ?? null,
								},
							},
						);

					if (!transitioned) {
						await internalAdapter.updateProviderEventRecord(providerEvent.id, {
							status: "ignored",
							processed_at: new Date(),
						});
					} else if (success) {
						// Un-book VAT in proportion to the original capture's posted split so
						// a refund never leaves phantom VAT_PAYABLE.
						const refundTax = await resolveRefundTaxPortion(
							refund,
							internalAdapter,
							adapter,
						);
						// Exactly-once: same transaction as the SUCCEEDED CAS and the unique
						// provider_event_records row.
						await postLedgerGroup(
							adapter,
							refundSettledPosting({
								amount: refund.amount,
								tax: refundTax,
								sourceId: refund.id,
							}),
						);
					}

					return { refund: transitioned, providerEvent };
				},
				event: (result) =>
					result.refund
						? {
								type: success
									? EventsEnum.REFUND_SUCCEEDED
									: EventsEnum.REFUND_FAILED,
								data: success
									? { refund: result.refund }
									: {
											refund: result.refund,
											error: {
												code: "REFUND_FAILED",
												message: failureReason ?? "Reversal failed.",
											},
										},
								object_type: "refund",
								object_id: refund.id,
								api_version: apiVersion,
								request_id: `cb:${data.provider_event_id}`,
								idempotency_key: generateEventIdempotencyKey(
									success
										? EventsEnum.REFUND_SUCCEEDED
										: EventsEnum.REFUND_FAILED,
									refund.id,
								),
							}
						: null,
				afterEvent: async ({ result }) => {
					if (!result.refund) return;
					await internalAdapter.updateProviderEventRecord(
						result.providerEvent.id,
						{ status: "processed", processed_at: new Date() },
					);
				},
			});
		} catch (error) {
			if (isUniqueConstraintViolation(error)) {
				return {
					result: { refund: null, providerEvent: null },
					event: null,
				};
			}
			throw error;
		}
	})();

	if (!change.result.refund) return;

	await emitRefundLifecycle(
		context,
		internalAdapter,
		{ result: change.result.refund, event: change.event },
		{
			scope: success ? "refund.succeeded" : "refund.failed",
			runtimeType: success ? "refund.succeeded" : "refund.failed",
			action: success ? "succeeded" : "failed",
			objectId: refund.id,
			outcome: success ? "succeeded" : "failed",
			before: refund,
			error: success
				? undefined
				: {
						name: "ProviderError",
						message: failureReason ?? "Reversal failed.",
						code: "REFUND_FAILED",
						statusCode: 402,
					},
		},
	);
};

export const handleRefundResult = async (
	data: RefundResultJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) =>
	withDuplicateWorkGuard(
		{
			redis: context.options.redis,
			key: `coord:refund:result:${data.provider}:${data.provider_event_id}`,
			ttlMs: 30_000,
			logger: context.logger,
			runWhenContended: true,
			fields: {
				provider: {
					provider: data.provider,
					providerEventId: data.provider_event_id,
					providerAccountId: data.provider_account_id,
					callbackType: "reversal.result",
				},
				queue: {
					queueName: "payment",
					workerName: "payment-worker",
				},
				details: {
					coordinationMode: "best_effort",
					correctnessBoundary: "database",
				},
			},
		},
		() =>
			handleRefundResultDurable(
				data,
				context,
				internalAdapter,
				adapter,
				apiVersion,
			),
	);

export const handleInvoiceFinalize = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "finalize" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) {
		throw new Error(`Invoice ${data.invoice_id} not found`);
	}

	if (invoice.status !== "DRAFT") return;
	if (await isCollectionSuspended(internalAdapter, invoice.subscription_id)) {
		return;
	}

	const invoiceFinalized = await atomicStateChange(adapter, internalAdapter, {
		execute: () => {
			return internalAdapter.finalizeInvoice(data.invoice_id);
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_FINALIZED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_FINALIZED,
							data.invoice_id,
						),
					}
				: null,
	});

	const result = invoiceFinalized.result;
	if (!result) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result, event: invoiceFinalized.event },
		scope: "invoice.finalized",
		runtimeType: "invoice.finalized",
		domain: "invoice",
		action: "finalized",
		objectType: "invoice",
		objectId: data.invoice_id,
		before: invoice,
	});

	if (
		result.auto_advance &&
		result.collection_method === "CHARGE_AUTOMATICALLY"
	) {
		await enqueueInvoiceAutoCharge(queues, {
			invoice_id: data.invoice_id,
		});
	}

	const customer = await requireCustomer(internalAdapter, result.customer_id);

	// Only SEND_INVOICE arrears invoices are collected via an emailed pay link.
	const paymentToken =
		result.collection_method === "SEND_INVOICE"
			? await internalAdapter.findInvoicePaymentToken(data.invoice_id)
			: null;
	const paymentLink =
		paymentToken && context.baseURL
			? buildInvoicePaymentUrl(context.baseURL, paymentToken)
			: undefined;

	// A SEND_INVOICE invoice without a pay link can never be collected. That is a
	// misconfiguration (usually a missing baseURL/SENLY_URL), so surface it loudly.
	if (result.collection_method === "SEND_INVOICE" && !paymentLink) {
		context.logger.warn(
			"Finalized a SEND_INVOICE invoice without a payment link; customers cannot pay it over email. Ensure baseURL (SENLY_URL) is configured.",
			{
				invoice: { invoiceId: data.invoice_id },
				details: {
					hasBaseUrl: Boolean(context.baseURL),
					hasPaymentToken: Boolean(paymentToken),
				},
			},
		);
	}

	await enqueueEmail(queues, {
		type: "invoice.finalized",
		to: customer.email,
		customer_id: result.customer_id,
		data: {
			invoice_id: result.id,
			invoice_number: result.number,
			amount_due: result.amount_due,
			...(paymentLink ? { payment_link: paymentLink } : {}),
			...(result.due_date ? { due_date: result.due_date } : {}),
		},
	});
};

export const handleInvoiceAutoCharge = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) {
		throw new Error(`Invoice ${data.invoice_id} not found`);
	}

	if (invoice.status !== "OPEN") return;
	if (invoice.amount_due <= 0) return;
	if (await isCollectionSuspended(internalAdapter, invoice.subscription_id)) {
		return;
	}

	const customer = await requireCustomer(internalAdapter, invoice.customer_id);
	if (!customer.phone_number) {
		throw new Error(
			`Customer ${invoice.customer_id} has no phone number — cannot auto-charge invoice ${data.invoice_id}`,
		);
	}
	const paymentIntentId = data.payment_intent_id ?? invoice.payment_intent_id;
	let paymentIntent = paymentIntentId
		? await internalAdapter.findPaymentIntentById(paymentIntentId)
		: null;

	if (paymentIntentId && !paymentIntent) {
		throw new Error(`Payment intent ${paymentIntentId} not found`);
	}

	const shouldCreatePaymentIntent =
		!paymentIntent ||
		[
			PaymentIntentStatus.SUCCEEDED,
			PaymentIntentStatus.FAILED,
			PaymentIntentStatus.CANCELED,
		].includes(paymentIntent.status as PaymentIntentStatus);

	if (shouldCreatePaymentIntent) {
		const createdPaymentIntent = await internalAdapter.createPaymentIntent({
			amount: invoice.amount_due,
			currency: Currency.KES,
			phone_number: customer.phone_number,
			customer_id: invoice.customer_id,
			provider: PaymentProviders.DARAJA,
			invoice_id: data.invoice_id,
			subscription_id: invoice.subscription_id ?? undefined,
			description: `Payment for invoice ${invoice.number}`,
		});

		const paymentIntentCreated = await internalAdapter.createEvent({
			type: EventsEnum.PAYMENT_INTENT_CREATED,
			data: { payment_intent: createdPaymentIntent },
			object_type: "payment_intent",
			object_id: createdPaymentIntent.id,
			api_version: context.version,
			request_id: `job:${job.id}`,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PAYMENT_INTENT_CREATED,
				createdPaymentIntent.id,
			),
		});

		await runWorkerPostCommitEffects(
			context,
			paymentIntentCreated,
			"payment_intent.created.auto_charge",
			async () => {
				emitEvent(context, {
					type: "payment_intent.created",
					data: buildEventData({
						domain: "payment_intent",
						action: "created",
						resource: createdPaymentIntent,
						apiEvent: getWorkerApiEventMeta(paymentIntentCreated),
					}),
				});

				await internalAdapter.createAuditLog({
					action: AuditAction.CREATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "payment_intent",
					object_id: createdPaymentIntent.id,
					changes: { after: createdPaymentIntent },
					api_version: context.version,
					...getWorkerAuditMetadata(paymentIntentCreated.request_id),
				});
			},
		);

		const linkedInvoice = await internalAdapter.updateInvoice(data.invoice_id, {
			payment_intent_id: createdPaymentIntent.id,
		});

		await runWorkerPostCommitEffects(
			context,
			null,
			"invoice.payment_initiated.auto_charge",
			async () => {
				emitEvent(context, {
					type: "invoice.payment_initiated",
					data: buildEventData({
						domain: "invoice",
						action: "payment_initiated",
						resource: linkedInvoice,
						details: {
							previousStatus: invoice.status,
							payment_intent_id: createdPaymentIntent.id,
						},
					}),
				});

				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "invoice",
					object_id: invoice.id,
					changes: {
						before: invoice,
						after: linkedInvoice,
					},
					api_version: context.version,
					...getWorkerAuditMetadata(`job:${job.id}`),
				});
			},
		);

		paymentIntent = createdPaymentIntent;
	}

	if (!paymentIntent) {
		return;
	}

	if (paymentIntent.status === PaymentIntentStatus.SUCCEEDED) {
		return;
	}

	if (paymentIntent.status === PaymentIntentStatus.PROCESSING) {
		return;
	}

	transitionPaymentIntent(paymentIntent.status as PaymentIntentStatus, {
		type: "CONFIRM",
	});

	const paymentIntentConfirmed = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			execute: () => internalAdapter.confirmPaymentIntent(paymentIntent.id),
			event: (updatedPaymentIntent) =>
				updatedPaymentIntent
					? {
							type: EventsEnum.PAYMENT_INTENT_UPDATED,
							data: {
								payment_intent: updatedPaymentIntent,
								previous_attributes: { status: paymentIntent.status },
							},
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							api_version: context.version,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_UPDATED,
								`${paymentIntent.id}:confirmed`,
							),
						}
					: null,
		},
	);

	const confirmedPaymentIntent = paymentIntentConfirmed.result;
	if (!confirmedPaymentIntent) return;

	await runWorkerPostCommitEffects(
		context,
		paymentIntentConfirmed.event,
		"payment_intent.confirmed.auto_charge",
		async () => {
			emitEvent(context, {
				type: "payment_intent.confirmed",
				data: buildEventData({
					domain: "payment_intent",
					action: "confirmed",
					resource: confirmedPaymentIntent,
					apiEvent: getWorkerApiEventMeta(paymentIntentConfirmed.event),
				}),
			});

			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				changes: {
					before: paymentIntent,
					after: confirmedPaymentIntent,
				},
				api_version: context.version,
				...getWorkerAuditMetadata(paymentIntentConfirmed.event?.request_id),
			});
		},
	);

	try {
		await initiateProviderPayment(queues, confirmedPaymentIntent);
	} catch (error) {
		await recoverWorkerPaymentIntentInitiationFailure(
			internalAdapter,
			paymentIntent.id,
			error,
		);

		throw error;
	}
};

export const handleInvoiceVoid = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "void" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) return;

	if (invoice.status === "VOID" || invoice.status === "PAID") return;

	const invoiceVoided = await atomicStateChange(adapter, internalAdapter, {
		execute: () => internalAdapter.voidInvoice(data.invoice_id),
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_VOIDED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion, // To be changed later
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_VOIDED,
							data.invoice_id,
						),
					}
				: null,
	});

	const voidedInvoice = invoiceVoided.result;
	if (!voidedInvoice) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: voidedInvoice, event: invoiceVoided.event },
		scope: "invoice.voided",
		runtimeType: "invoice.voided",
		domain: "invoice",
		action: "voided",
		objectType: "invoice",
		objectId: data.invoice_id,
		before: invoice,
	});
};

// Per-run cap; the next scheduled run picks up the remainder.
const DUNNING_SWEEP_BATCH_LIMIT = 100;
const MS_PER_DAY = 86_400_000;

/**
 * Sends SEND_INVOICE dunning reminders on the dunning-cadence.ts schedule and moves
 * overdue invoices OPEN -> UNCOLLECTIBLE at the grace deadline (no ledger postings).
 *
 * Re-runs never double-send: `attempt_count` and `next_payment_attempt` are repurposed
 * as the idempotency marker, advanced only after a reminder is enqueued.
 */
export const handleInvoiceDunningSweep = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const nowMs = Date.now();
	const nowSeconds = Math.floor(nowMs / 1000);
	// Widen the scan past `now` so invoices entering their earliest ("upcoming")
	// reminder window before due_date are caught.
	const before = new Date(nowMs + DUNNING_SCAN_LEAD_DAYS * MS_PER_DAY);

	// Oldest-due-first, so a backlog larger than one batch progresses across runs.
	const batch = await internalAdapter.findInvoicesForDunning(
		before,
		DUNNING_SWEEP_BATCH_LIMIT,
	);

	let reminded = 0;
	let uncollectible = 0;

	for (const invoice of batch) {
		// Re-check: a concurrent settle/void may have moved the row, and due_date
		// must exist to anchor the cadence.
		if (
			invoice.status !== "OPEN" ||
			invoice.collection_method !== "SEND_INVOICE" ||
			invoice.due_date === null
		) {
			continue;
		}

		try {
			const action = planDunningAction({
				dueDate: invoice.due_date,
				attemptCount: invoice.attempt_count,
				now: nowSeconds,
			});

			if (action.kind === "uncollectible") {
				const marked = await atomicStateChange(adapter, internalAdapter, {
					execute: () => internalAdapter.markUncollectible(invoice.id),
					event: (inv) =>
						inv
							? {
									type: EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
									data: { invoice: inv },
									object_type: "invoice",
									object_id: invoice.id,
									api_version: apiVersion,
									request_id: "job:invoice_dunning_sweep",
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
										invoice.id,
									),
								}
							: null,
				});

				const result = marked.result;
				// Lost the OPEN CAS to a concurrent settle/void — nothing to emit.
				if (!result) continue;

				await runWorkerResourceTransitionEffects({
					context,
					internalAdapter,
					change: { result, event: marked.event },
					scope: "invoice.marked_uncollectible",
					runtimeType: "invoice.marked_uncollectible",
					domain: "invoice",
					action: "marked_uncollectible",
					objectType: "invoice",
					objectId: invoice.id,
					before: invoice,
				});
				uncollectible += 1;
				continue;
			}

			if (action.kind === "remind") {
				if (!invoice.customer_email) {
					// No address to remind — still advance the marker so this stage is
					// not re-evaluated every run.
					await internalAdapter.updateInvoicePaymentAttempt(invoice.id, {
						attempt_count: action.attemptCount,
						next_payment_attempt: action.nextAttemptAt,
					});
					continue;
				}

				const token = await internalAdapter.findInvoicePaymentToken(invoice.id);
				const paymentLink =
					token && context.baseURL
						? buildInvoicePaymentUrl(context.baseURL, token)
						: undefined;
				// Skip WITHOUT advancing the marker so a later run retries once a baseURL
				// exists; warn so the misconfiguration is visible.
				if (!paymentLink) {
					context.logger.warn(
						"Skipping dunning reminder: no payment link (missing baseURL or payment token). The invoice cannot be collected over email until this is fixed.",
						{
							invoice: { invoiceId: invoice.id },
							details: {
								hasBaseUrl: Boolean(context.baseURL),
								hasPaymentToken: Boolean(token),
							},
						},
					);
					continue;
				}

				await enqueueEmail(queues, {
					type: "invoice.reminder",
					to: invoice.customer_email,
					customer_id: invoice.customer_id,
					data: {
						invoice_id: invoice.id,
						invoice_number: invoice.number,
						amount_due: invoice.amount_due,
						payment_link: paymentLink,
						due_date: invoice.due_date,
						stage: action.stage,
					},
				});

				// Advance the marker only after enqueue: a crash before enqueue re-sends
				// rather than skipping the stage.
				await internalAdapter.updateInvoicePaymentAttempt(invoice.id, {
					attempt_count: action.attemptCount,
					next_payment_attempt: action.nextAttemptAt,
				});
				reminded += 1;
			}
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					invoice: { invoiceId: invoice.id },
					details: { operation: "invoice_dunning_sweep" },
				},
			);
		}
	}

	return {
		scanned: batch.length,
		processed: batch.length,
		reminded,
		uncollectible,
	};
};

// Per-run cap; the next run picks up the remainder oldest-first.
const FULFILLMENT_SWEEP_BATCH_LIMIT = 100;
// Only fulfillments untouched for this long are considered stuck — well past
// the delivery job's own retry window, so we never race an in-flight attempt.
const FULFILLMENT_STALE_MS = 15 * 60_000;
// Give up once a fulfillment has sat PENDING this long. Age, not attempts, is the
// signal: PENDING rows never accumulate attempts, and an OAuth benefit whose
// customer has not connected yet legitimately stays PENDING.
const MAX_FULFILLMENT_ATTEMPTS = 10;
const MAX_FULFILLMENT_PENDING_MS = 30 * 24 * 60 * 60_000;

// Replay the grant hook so the owning plugin re-enqueues its own idempotent
// delivery job; core cannot enqueue onto a plugin queue.
const reDriveBenefitDelivery = (
	context: PaymentContext,
	grant: BenefitGrantResponse,
	benefit: BenefitResponse,
): Promise<void> =>
	dispatchPluginLifecycleHook(context.plugins, "onBenefitGranted", {
		benefitGrantId: grant.id,
		benefitId: grant.benefit_id,
		customerId: grant.customer_id,
		benefitType: benefit.type,
		subscriptionId: grant.subscription_id,
	});

// Recovers deliveries wedged in PENDING after a crashed plugin job: force-fails
// rows past the give-up age and re-drives the rest via `onBenefitGranted`.
export const handleBenefitFulfillmentSweep = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	_queues: InternalQueues,
	_adapter: DBAdapter,
	_apiVersion: ApiVersion,
) => {
	const now = Date.now();
	const staleBefore = new Date(now - FULFILLMENT_STALE_MS);
	const giveUpBeforeMs = now - MAX_FULFILLMENT_PENDING_MS;

	const batch = await internalAdapter.findStalePendingBenefitFulfillments(
		staleBefore,
		FULFILLMENT_SWEEP_BATCH_LIMIT,
	);

	let redriven = 0;
	let failed = 0;

	for (const fulfillment of batch) {
		try {
			const grant = await internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			// Grant vanished (should not happen — FK restrict) or benefit removed:
			// nothing to re-drive against, leave the row for a human to inspect.
			if (!grant) continue;
			const benefit = await internalAdapter.findBenefitById(grant.benefit_id);
			if (!benefit) continue;

			// created_at is unix SECONDS in responses (matches the rest of the API).
			const pendingTooLong = fulfillment.created_at * 1000 < giveUpBeforeMs;
			if (fulfillment.attempts >= MAX_FULFILLMENT_ATTEMPTS || pendingTooLong) {
				// Terminal fail via CAS: only the caller that still sees PENDING wins,
				// so we never clobber a delivery that just succeeded concurrently.
				const terminal =
					await internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
						fulfillment.id,
						[BenefitFulfillmentStatus.PENDING],
						{
							status: BenefitFulfillmentStatus.FAILED,
							last_error: pendingTooLong
								? "delivery never completed (pending too long)"
								: "exceeded max delivery attempts",
						},
					);
				if (terminal) {
					await emitBenefitFulfillmentEvent(context, terminal, "failed");
					failed += 1;
				}
				continue;
			}

			// Idempotent: the plugin dedupes the re-driven job on a stable jobId.
			await reDriveBenefitDelivery(context, grant, benefit);
			redriven += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_fulfillment_sweep",
						fulfillmentId: fulfillment.id,
					},
				},
			);
		}
	}

	// Retry FAILED deliveries under the attempt budget: the recovery path for
	// integrations with no customer reconnect (Slack Connect). Each failed retry
	// bumps attempts, so this converges to a terminal FAILED.
	const failedBatch =
		await internalAdapter.findStaleRetriableFailedBenefitFulfillments(
			staleBefore,
			MAX_FULFILLMENT_ATTEMPTS,
			FULFILLMENT_SWEEP_BATCH_LIMIT,
		);

	let retried = 0;

	for (const fulfillment of failedBatch) {
		try {
			const grant = await internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			if (!grant) continue;
			const benefit = await internalAdapter.findBenefitById(grant.benefit_id);
			if (!benefit) continue;

			// Reset FAILED -> PENDING so a repeat failure increments attempts; the CAS
			// guards against a row that just moved on concurrently.
			const reset =
				await internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
					fulfillment.id,
					[BenefitFulfillmentStatus.FAILED],
					{ status: BenefitFulfillmentStatus.PENDING, last_error: null },
				);
			if (!reset) continue;

			await reDriveBenefitDelivery(context, grant, benefit);
			retried += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_fulfillment_sweep_retry_failed",
						fulfillmentId: fulfillment.id,
					},
				},
			);
		}
	}

	return {
		scanned: batch.length + failedBatch.length,
		redriven,
		failed,
		retried,
	};
};

// Ends a subscription whose scheduled cancel falls due at this period boundary,
// instead of rolling it into a period the customer already cancelled.
const endScheduledCancellation = async (options: {
	context: PaymentContext;
	job: Job<SubscriptionJobData>;
	internalAdapter: InternalAdapter;
	adapter: DBAdapter;
	apiVersion: ApiVersion;
	subscriptionId: string;
	subscription: SubscriptionResponse;
	scope: string;
}) => {
	const { context, job, internalAdapter, subscriptionId, subscription } =
		options;

	const subscriptionCanceled = await atomicStateChange(
		options.adapter,
		internalAdapter,
		{
			// prorate is off, so the answer never carries a credit.
			execute: async () => {
				const canceled = await internalAdapter.cancelSubscription(
					subscriptionId,
					{ cancel_at_period_end: false, prorate: false },
				);
				if (!canceled) return null;
				const { proration_credit: _prorationCredit, ...sub } = canceled;
				return sub;
			},
			event: (sub) =>
				sub
					? {
							type: EventsEnum.SUBSCRIPTION_CANCELED,
							data: { subscription: sub },
							object_type: "subscription",
							object_id: subscriptionId,
							api_version: options.apiVersion,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_CANCELED,
								subscriptionId,
							),
						}
					: null,
		},
	);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: {
			result: canceledSubscription,
			event: subscriptionCanceled.event,
		},
		scope: options.scope,
		runtimeType: "subscription.canceled",
		domain: "subscription",
		action: "canceled",
		objectType: "subscription",
		objectId: subscriptionId,
		before: subscription,
	});

	if (canceledSubscription.status === "CANCELED") {
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId,
		});
	}
};

export const handleSubscriptionRenewal = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "renewal" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;

	if (subscription.status !== "ACTIVE") return;
	// A job queued for a period that has since moved (a resume after period end
	// starts a new one) belongs to no period any more.
	const jobPeriodEnd = Math.floor(Date.parse(data.period_end) / 1000);
	if (subscription.current_period_end !== jobPeriodEnd) return;

	if (subscription.cancel_at_period_end) {
		await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.renewal",
		});
		return;
	}

	// Single transaction: CAS period rollover + renewal invoice. A replayed or
	// concurrent renewal (at-least-once delivery) loses the CAS on
	// current_period_end and skips invoice creation, so re-runs are no-ops.
	let renewedPeriodEnd: number | null = null;

	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		execute: async () => {
			const period = await internalAdapter.advanceSubscriptionPeriod(
				data.subscription_id,
				{
					expectedStatus: SubscriptionStatus.ACTIVE,
					expectedPeriodEnd: jobPeriodEnd,
				},
			);
			if (!period) return null;
			renewedPeriodEnd = period.current_period_end;
			return internalAdapter.createRenewalInvoice(data.subscription_id, {
				start: new Date(subscription.current_period_start * 1000),
				end: new Date(subscription.current_period_end * 1000),
			});
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: inv.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							inv.id,
						),
					}
				: null,
	});

	const invoice = invoiceCreated.result;

	if (invoice) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: invoice, event: invoiceCreated.event },
			scope: "invoice.created.renewal",
			runtimeType: "invoice.created",
			domain: "invoice",
			action: "created",
			objectType: "invoice",
			objectId: invoice.id,
			auditAction: AuditAction.CREATE,
		});

		await enqueueInvoiceFinalize(queues, {
			invoice_id: invoice.id,
		});
	}

	// Schedule the next renewal whenever the period actually advanced — even
	// when the invoice insert deduped against an existing one (crash repair),
	// the subscription must keep its renewal chain alive.
	if (renewedPeriodEnd !== null) {
		await scheduleSubscriptionRenewal(
			queues,
			{
				subscription_id: data.subscription_id,
				period_end: new Date(renewedPeriodEnd * 1000).toISOString(),
			},
			new Date(renewedPeriodEnd * 1000),
		);
	}
};

export const handleSubscriptionTrialEnd = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "trial_end" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	if (subscription.status !== "TRIALING") return;

	if (subscription.cancel_at_period_end) {
		await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.trial_end",
		});
		return;
	}

	// Single transaction: CAS rollover + status TRIALING→ACTIVE + renewal
	// invoice. A replayed/concurrent trial-end job loses the CAS (status or
	// current_period_end no longer match) and returns without side effects.
	let activatedSubscription: Awaited<
		ReturnType<typeof internalAdapter.findSubscriptionById>
	> = null;
	let trialPeriodEnd: number | null = null;

	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		execute: async () => {
			const period = await internalAdapter.advanceSubscriptionPeriod(
				data.subscription_id,
				{
					expectedStatus: SubscriptionStatus.TRIALING,
					newStatus: SubscriptionStatus.ACTIVE,
				},
			);
			if (!period) return null;
			trialPeriodEnd = period.current_period_end;
			activatedSubscription = await internalAdapter.findSubscriptionById(
				data.subscription_id,
			);
			return internalAdapter.createRenewalInvoice(data.subscription_id);
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: inv.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							inv.id,
						),
					}
				: null,
		// Emit the subscription.updated (trial→active) event row in-tx too, so the
		// status flip and both event rows commit atomically with the invoice.
		afterEvent: async ({ result }) => {
			if (!result || !activatedSubscription) return null;
			return internalAdapter.createEvent({
				type: EventsEnum.SUBSCRIPTION_UPDATED,
				data: {
					subscription: activatedSubscription,
					previous_attributes: { status: "TRIALING" },
				},
				object_type: "subscription",
				object_id: data.subscription_id,
				api_version: apiVersion,
				request_id: `job:${job.id}`,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_UPDATED,
					`${data.subscription_id}:trial_end`,
				),
			});
		},
	});

	const invoice = invoiceCreated.result;
	if (!invoice) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: invoice, event: invoiceCreated.event },
		scope: "invoice.created.trial_end",
		runtimeType: "invoice.created",
		domain: "invoice",
		action: "created",
		objectType: "invoice",
		objectId: invoice.id,
		auditAction: AuditAction.CREATE,
	});

	await enqueueInvoiceFinalize(queues, {
		invoice_id: invoice.id,
	});

	if (activatedSubscription) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: {
				result: activatedSubscription,
				event: invoiceCreated.afterEvent ?? null,
			},
			scope: "subscription.updated.trial_end",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});

		// First activation (TRIALING -> ACTIVE): grant subscription-scoped
		// benefits. Idempotent — grants created at subscription creation for a
		// TRIALING sub are already GRANTED and are skipped by the scoped uniques.
		const productIds = [
			...new Set(subscription.items.map((item) => item.price.product_id)),
		];
		if (productIds.length > 0) {
			await grantBenefitsForPurchase(context, {
				customerId: subscription.customer_id,
				productIds,
				subscriptionId: data.subscription_id,
			});
		}
	}

	if (trialPeriodEnd !== null) {
		await scheduleSubscriptionRenewal(
			queues,
			{
				subscription_id: data.subscription_id,
				period_end: new Date(trialPeriodEnd * 1000).toISOString(),
			},
			new Date(trialPeriodEnd * 1000),
		);
	}

	const customer = await requireCustomer(
		internalAdapter,
		subscription.customer_id,
	);

	await enqueueEmail(queues, {
		type: "subscription.trial_ending",
		to: customer.email,
		customer_id: subscription.customer_id,
		data: {
			subscription_id: data.subscription_id,
			invoice_id: invoice.id,
		},
	});
};

export const handleSubscriptionDunning = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	if (subscription.status !== "PAST_DUE") return;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice || invoice.status === "PAID") return;

	if (data.attempt >= data.max_attempts) {
		const subscriptionUpdated = await atomicStateChange(
			adapter,
			internalAdapter,
			{
				execute: () =>
					internalAdapter.updateSubscriptionStatus(
						data.subscription_id,
						{
							status: SubscriptionStatus.UNPAID,
						},
						[SubscriptionStatus.PAST_DUE],
					),
				event: (sub) =>
					sub
						? {
								type: EventsEnum.SUBSCRIPTION_UPDATED,
								data: {
									subscription: sub,
									previous_attributes: { status: "PAST_DUE" },
								},
								object_type: "subscription",
								object_id: data.subscription_id,
								api_version: apiVersion, // Change this
								request_id: `job:${job.id}`,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.SUBSCRIPTION_UPDATED,
									`${data.subscription_id}:unpaid`,
								),
							}
						: null,
			},
		);

		const unpaidSubscription = subscriptionUpdated.result;
		if (!unpaidSubscription) return;

		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: unpaidSubscription, event: subscriptionUpdated.event },
			scope: "subscription.updated.dunning",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});

		// Dunning exhausted -> UNPAID is terminal: revoke subscription benefits.
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
		});
		return;
	}

	await enqueueInvoiceAutoCharge(queues, {
		invoice_id: data.invoice_id,
		payment_intent_id: invoice.payment_intent_id ?? undefined,
	});

	await scheduleNextDunningAttempt(queues, {
		subscription_id: data.subscription_id,
		invoice_id: data.invoice_id,
		attempt: data.attempt + 1,
		max_attempts: data.max_attempts,
	});

	const customer = await requireCustomer(
		internalAdapter,
		subscription.customer_id,
	);

	await enqueueEmail(queues, {
		type: "invoice.payment_failed",
		to: customer.email,
		customer_id: subscription.customer_id,
		data: {
			subscription_id: data.subscription_id,
			invoice_id: data.invoice_id,
			attempt: data.attempt,
			max_attempts: data.max_attempts,
		},
	});
};

export const handleSubscriptionCancel = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "cancel" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	if (subscription.status === "CANCELED") return;

	const requestId = `job:${job.id}`;
	let voidedInvoices: VoidedInvoice[] = [];
	const subscriptionCanceled = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			// prorate is off, so the answer never carries a credit.
			execute: async () => {
				const canceled = await internalAdapter.cancelSubscription(
					data.subscription_id,
					{
						cancel_at_period_end: data.cancel_at_period_end,
						prorate: false,
					},
				);
				if (!canceled) return null;
				const { proration_credit: _prorationCredit, ...sub } = canceled;
				// An incomplete subscription was never paid for, so ending it
				// withdraws the invoice and payment it was waiting on.
				if (subscription.status === SubscriptionStatus.INCOMPLETE) {
					voidedInvoices = await voidSubscriptionInvoicesInTransaction(
						internalAdapter,
						data.subscription_id,
						{
							apiVersion,
							requestId,
							audit: {
								actor_type: AuditActor.SYSTEM,
								...getWorkerAuditMetadata(requestId),
							},
						},
					);
				}
				return sub;
			},
			event: (sub) =>
				sub
					? {
							type: EventsEnum.SUBSCRIPTION_CANCELED,
							data: { subscription: sub },
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_CANCELED,
								data.subscription_id,
							),
						}
					: null,
		},
	);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) {
		const current = await internalAdapter.findSubscriptionById(
			data.subscription_id,
		);
		// Another writer ended it first; there is nothing left to cancel.
		if (!current || current.status === SubscriptionStatus.CANCELED) return;

		// The cancel route answers this status with a 400; a retry would only
		// repeat the refusal.
		const refusal = new ApiError(
			`Subscription '${data.subscription_id}' is '${current.status}' and cannot be canceled ${data.cancel_at_period_end ? "at period end" : "now"}`,
			"INVALID_STATUS_TRANSITION",
			400,
		);
		emitEvent(context, {
			type: "subscription.cancel_failed",
			data: buildEventData({
				domain: "subscription",
				action: "cancel_failed",
				outcome: "failed",
				resource: { id: data.subscription_id },
				details: {
					status: current.status,
					cancelAtPeriodEnd: data.cancel_at_period_end,
					reason: data.reason,
				},
				error: getErrorMeta(refusal),
			}),
		});
		throw new UnrecoverableError(refusal.message);
	}

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: canceledSubscription, event: subscriptionCanceled.event },
		scope: "subscription.canceled",
		runtimeType: "subscription.canceled",
		domain: "subscription",
		action: "canceled",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	for (const voided of voidedInvoices) {
		await runVoidedInvoiceEffects(context, voided);
	}

	// Revoke subscription-scoped benefits only on a terminal cancel (status now
	// CANCELED); cancel_at_period_end keeps the subscription ACTIVE.
	if (canceledSubscription.status === "CANCELED") {
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
		});
	}

	const customer = await requireCustomer(
		internalAdapter,
		subscription.customer_id,
	);

	await enqueueEmail(queues, {
		type: "subscription.canceled",
		to: customer.email,
		customer_id: subscription.customer_id,
		data: {
			subscription_id: data.subscription_id,
			reason: data.reason,
		},
	});
};

export const handleSubscriptionPause = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "pause" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	if (subscription.status !== "ACTIVE") return;

	const subscriptionPaused = await atomicStateChange(adapter, internalAdapter, {
		execute: () => internalAdapter.pauseSubscription(data.subscription_id),
		event: (sub) =>
			sub
				? {
						type: EventsEnum.SUBSCRIPTION_PAUSED,
						data: { subscription: sub },
						object_type: "subscription",
						object_id: data.subscription_id,
						api_version: apiVersion, // change this
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.SUBSCRIPTION_PAUSED,
							data.subscription_id,
						),
					}
				: null,
	});

	const pausedSubscription = subscriptionPaused.result;
	if (!pausedSubscription) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: pausedSubscription, event: subscriptionPaused.event },
		scope: "subscription.paused",
		runtimeType: "subscription.paused",
		domain: "subscription",
		action: "paused",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});
};

/**
 * Queues a resume for each paused subscription whose `resumes_at` has passed,
 * at most `limit` per run. The job id carries the resume date, so a later pause
 * of the same subscription is not deduplicated against this one.
 */
export const enqueueDueSubscriptionResumes = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit: number,
) => {
	const due = await internalAdapter.findPausedSubscriptionsToResume(new Date());
	const batch = due.slice(0, limit);
	for (const subscription of batch) {
		await enqueueSubscriptionResume(
			queues,
			{ subscription_id: subscription.id },
			{ jobId: `sub-resume-${subscription.id}-${subscription.resumes_at}` },
		);
	}
	return { due: due.length, enqueued: batch.length };
};

export const handleSubscriptionResume = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "resume" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	if (subscription.status !== "PAUSED") return;
	// Resume jobs come from the resume sweep; a pause that moved the date later
	// since the job was queued wins.
	if (
		subscription.resumes_at === null ||
		subscription.resumes_at > getCurrentUnixTimestamp()
	) {
		return;
	}

	const subscriptionResumed = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			execute: () =>
				resumeSubscriptionInTransaction(
					internalAdapter,
					data.subscription_id,
					ProrationBehavior.NONE,
					{
						apiVersion,
						requestId: `job:${job.id}`,
						audit: {
							actor_type: AuditActor.SYSTEM,
							...getWorkerAuditMetadata(`job:${job.id}`),
						},
					},
				),
			event: (resumed) =>
				resumed
					? {
							type: EventsEnum.SUBSCRIPTION_RESUMED,
							data: { subscription: resumed.subscription },
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_RESUMED,
								data.subscription_id,
							),
						}
					: null,
		},
	);

	const resumed = subscriptionResumed.result;
	if (!resumed) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: resumed.subscription, event: subscriptionResumed.event },
		scope: "subscription.resumed",
		runtimeType: "subscription.resumed",
		domain: "subscription",
		action: "resumed",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	await startRestartedPeriod(context, queues, resumed);
	if (subscriptionResumed.event) {
		await requeueHeldCollection(
			internalAdapter,
			queues,
			data.subscription_id,
			subscriptionResumed.event.id,
		);
	}
};
