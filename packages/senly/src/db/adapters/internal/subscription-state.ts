import { CodedError } from "@senly/errors";
import {
	canTransitionSubscription,
	transitionSubscription,
} from "@senly/machines/subscription/subscription.transition.machine";
import {
	CollectionMethod,
	InvoiceStatus,
	PaymentIntentStatus,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";

import { requireDatabaseTransaction } from "@/core/context";
import { currentClock, now } from "@/core/context/clock";
import {
	type CustomerBalanceEffectsInput,
	lockOpenInvoicesForBalance,
} from "@/core/customer-balance";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	addDaysToDate,
	createTimestampPair,
	periodEndMatches,
} from "@/core/db/adapters/internal/adapter-shared";
import {
	checkedInvoiceTotals,
	roundHalfAwayFromZero,
} from "@/core/db/adapters/internal/invoice-pricing";
import {
	loadPriceCurrencyOptionsMap,
	subscriptionResponse,
} from "@/core/db/adapters/internal/responses/billing";
import { withIntentPayerMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { addPrefix } from "@/core/db/utils";
import { phoneNumberOfPayer } from "@/core/payments/payer-identifier";
import { assertCatalogProvider } from "@/core/payments/provider-registry";
import type {
	SubscriptionCancelRequest,
	SubscriptionPauseRequest,
	SubscriptionProrationCredit,
	SubscriptionProrationRefund,
	SubscriptionResumeRequest,
} from "@/core/schemas";
import {
	addBillingPeriods,
	nextBillingPeriodEnd,
} from "@/core/subscriptions/billing-period";
import { prorationRefundNotAvailable } from "@/core/subscriptions/cancel-refund";
import {
	SCHEDULED_CANCEL_SOURCES,
	SUBSCRIPTION_CANCEL_SOURCES,
	SUBSCRIPTION_PAUSE_SOURCES,
	SUBSCRIPTION_RESUME_SOURCES,
} from "@/core/subscriptions/lifecycle";
import {
	PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
	SUBSCRIPTION_PRORATION_PURPOSE_KEY,
	SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
} from "@/core/subscriptions/proration";
import type { InternalAdapter } from "@/core/types/context";
import type {
	DbSubscription,
	DbSubscriptionInsert,
} from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

type SubscriptionStateMethodKeys =
	| "cancelSubscription"
	| "pauseSubscription"
	| "resumeSubscription"
	| "advanceSubscriptionPeriod";

export const createSubscriptionStateMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, SubscriptionStateMethodKeys> => {
	const {
		adapter,
		adjustPendingProration,
		billedUsageEnd,
		create,
		createProrationLineItems,
		createSubscriptionPeriodInvoice,
		creditDraftInvoice,
		creditPendingInvoice,
		finalizationGraceMs,
		findCurrentPeriodInvoices,
		findAll,
		findOne,
		internalAdapter,
		netPaidOnInvoice,
		prorateSubscriptionItems,
		prorationCreditOnInvoice,
		recordProrationRedemption,
		refundUnusedPeriod,
		roundInvoiceToPaymentStep,
		settleEndingPeriodProrationCredits,
		subscriptionsBillingUsage,
		update,
		updateMany,
	} = ctx;
	const runningMode = ctx.options.runningPaymentMode;

	return {
		cancelSubscription: async (
			subscriptionId: string,
			data?: Omit<SubscriptionCancelRequest, "refund"> & {
				refund?: boolean;
				cancel_at?: number;
				end_at_period_end?: boolean;
				defer_final_invoice?: boolean;
			},
			writer?: { apiVersion: string; requestId?: string | null },
		) => {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) throw new Error(`Subscription ${subscriptionId} not found`);
			const eligibleSources =
				data?.cancel_at_period_end || data?.cancel_at
					? SCHEDULED_CANCEL_SOURCES
					: SUBSCRIPTION_CANCEL_SOURCES;
			if (!eligibleSources.some((status) => status === current.status)) {
				return null;
			}
			if (
				!data?.cancel_at_period_end &&
				!data?.cancel_at &&
				current.status !== SubscriptionStatus.TRIALING &&
				current.status !== SubscriptionStatus.INCOMPLETE
			) {
				await requireDatabaseTransaction(adapter);
			}

			const items = await findAll("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = items.map((i) => i.price_id);
			const prices =
				priceIds.length > 0
					? await findAll("prices", [
							{ field: "id", operator: "in", value: priceIds },
						])
					: [];

			const cancelPricing =
				!data?.cancel_at_period_end &&
				data?.prorate &&
				current.status !== SubscriptionStatus.TRIALING &&
				current.status !== SubscriptionStatus.INCOMPLETE
					? (
							await prorateSubscriptionItems(
								current,
								{
									items,
									priceMap: new Map(prices.map((price) => [price.id, price])),
								},
								null,
							)
						).pricing
					: null;
			const cancelCredit =
				cancelPricing && cancelPricing.total < 0
					? { net: -cancelPricing.subtotal, tax: -cancelPricing.tax }
					: { net: 0, tax: 0 };
			const requestedCredit = cancelCredit.net + cancelCredit.tax;
			const periodInvoices =
				requestedCredit > 0 ? await findCurrentPeriodInvoices(current) : null;
			const periodInvoice = periodInvoices?.base ?? null;
			const creditDraft =
				periodInvoice?.status === InvoiceStatus.DRAFT &&
				periodInvoice.auto_advance
					? periodInvoice
					: null;
			let paidForPeriod = 0;
			if (periodInvoices) {
				if (
					periodInvoices.prorations.some(
						(invoice) => invoice.status !== InvoiceStatus.PAID,
					)
				) {
					throw new CodedError(
						PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
						"PRORATION_CREDIT_NOT_SUPPORTED",
					);
				}
				for (const invoice of [
					...(periodInvoice?.status === InvoiceStatus.PAID
						? [periodInvoice]
						: []),
					...periodInvoices.prorations,
				]) {
					paidForPeriod +=
						(await netPaidOnInvoice(invoice)) +
						(await prorationCreditOnInvoice(invoice));
				}
			}
			if (
				requestedCredit > 0 &&
				!creditDraft &&
				periodInvoice?.status !== InvoiceStatus.PAID
			) {
				throw new CodedError(
					PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
					"PRORATION_CREDIT_NOT_SUPPORTED",
				);
			}
			const positivePendingBeforeCancel = Math.max(
				0,
				current.pending_proration_adjustment + current.pending_proration_tax,
			);
			const netRefundableBeforeCancel = Math.max(
				0,
				Math.min(requestedCredit - positivePendingBeforeCancel, paidForPeriod),
			);
			if (
				data?.refund &&
				(requestedCredit <= 0 ||
					creditDraft !== null ||
					netRefundableBeforeCancel <= 0)
			) {
				throw prorationRefundNotAvailable();
			}

			let result: DbSubscription | null;

			const scheduledCancelStatus = {
				field: "status",
				value: SCHEDULED_CANCEL_SOURCES,
				operator: "in" as const,
			};

			if (data?.cancel_at_period_end) {
				result = await update(
					"subscriptions",
					[{ field: "id", value: subscriptionId }, scheduledCancelStatus],
					{
						canceled_at: now(),
						cancel_at_period_end: true,
						cancel_at: current.current_period_end,
					},
				);
				if (!result) return null;
			} else if (data?.cancel_at) {
				result = await update(
					"subscriptions",
					[{ field: "id", value: subscriptionId }, scheduledCancelStatus],
					{
						canceled_at: now(),
						cancel_at: new Date(data.cancel_at * 1000),
					},
				);
				if (!result) return null;
			} else {
				const canceledAt = now();
				const endsAtPeriodEnd =
					current.current_period_end <= canceledAt &&
					(data?.end_at_period_end === true ||
						(current.status === SubscriptionStatus.ACTIVE &&
							canceledAt.getTime() <
								current.current_period_end.getTime() + finalizationGraceMs));
				const endedAt = endsAtPeriodEnd
					? current.current_period_end
					: canceledAt;
				result = await update(
					"subscriptions",
					[
						{ field: "id", value: subscriptionId },
						{
							field: "status",
							value: SUBSCRIPTION_CANCEL_SOURCES,
							operator: "in",
						},
						...(endsAtPeriodEnd
							? periodEndMatches(current.current_period_end)
							: []),
					],
					{
						canceled_at: data?.end_at_period_end
							? (current.canceled_at ?? endedAt)
							: canceledAt,
						status: SubscriptionStatus.CANCELED,
						ended_at: endedAt,
					},
				);
				if (!result) return null;
				if (
					!creditDraft &&
					result.pending_proration_adjustment + result.pending_proration_tax < 0
				) {
					const credited = await creditPendingInvoice(
						subscriptionId,
						{
							net: -result.pending_proration_adjustment,
							tax: -result.pending_proration_tax,
						},
						{
							description: "Proration credit",
							period_start: current.current_period_start,
							period_end: endedAt,
							metadata: {
								proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
							},
						},
					);
					if (credited) {
						await adjustPendingProration(
							subscriptionId,
							credited.appliedNet,
							credited.appliedTax,
						);
					}
				}
				await updateMany(
					"invoices",
					[
						{ field: "subscription_id", value: subscriptionId },
						{
							field: "status",
							value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
							operator: "in",
						},
						{ field: "auto_advance", value: true },
						...(creditDraft
							? [
									{
										field: "id",
										value: creditDraft.id,
										operator: "ne" as const,
									},
								]
							: []),
					],
					{ auto_advance: false },
				);
			}

			let prorationCredit: SubscriptionProrationCredit | null = null;
			let prorationRefund: SubscriptionProrationRefund | null = null;

			let balanceEffects: CustomerBalanceEffectsInput | null = null;

			if (
				result.ended_at &&
				current.status !== SubscriptionStatus.TRIALING &&
				current.status !== SubscriptionStatus.INCOMPLETE
			) {
				await lockOpenInvoicesForBalance(internalAdapter, adapter, {
					customerId: current.customer_id,
					subscriptionId,
				});
				let creditedOnClosing = 0;
				if (creditDraft) {
					const credited = await creditDraftInvoice(
						creditDraft.id,
						cancelCredit,
						{
							description: "Cancellation proration credit",
							period_start: current.current_period_start,
							period_end: current.current_period_end,
							metadata: { cancel_proration: true },
						},
					);
					if (!credited || credited.applied < requestedCredit) {
						throw new CodedError(
							PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
							"PRORATION_CREDIT_NOT_SUPPORTED",
						);
					}
					prorationCredit = {
						invoice_id: addPrefix("invoices", credited.invoice.id),
						invoice_number: credited.invoice.number,
						amount: credited.applied,
						currency: credited.invoice.currency,
					};
				} else if (requestedCredit > 0) {
					const positivePending = Math.max(
						0,
						result.pending_proration_adjustment + result.pending_proration_tax,
					);
					const owed = Math.min(
						requestedCredit,
						paidForPeriod + positivePending,
					);
					const refundCap = Math.max(
						0,
						Math.min(owed - positivePending, paidForPeriod),
					);
					let refunded = 0;
					if (data?.refund && periodInvoices) {
						await findAll(
							"customer_meter_credit_balances",
							[{ field: "customer_id", value: current.customer_id }],
							{
								lock: "update",
								sortBy: { field: "meter_id", direction: "asc" },
							},
						);
						prorationRefund = await refundUnusedPeriod(
							current,
							[
								...(periodInvoice?.status === InvoiceStatus.PAID
									? [periodInvoice]
									: []),
								...periodInvoices.prorations,
							],
							refundCap,
						);
						refunded = prorationRefund.amount;
					}
					creditedOnClosing = owed - refunded;
					const closingTax =
						creditedOnClosing === requestedCredit
							? cancelCredit.tax
							: roundHalfAwayFromZero(
									(cancelCredit.tax * creditedOnClosing) / requestedCredit,
								);
					if (creditedOnClosing > 0) {
						await adjustPendingProration(
							subscriptionId,
							-(creditedOnClosing - closingTax),
							-closingTax,
						);
					}
				}
				const finalInvoiceDueAt = new Date(
					result.ended_at.getTime() + finalizationGraceMs,
				);
				const deferred =
					data?.defer_final_invoice === true &&
					creditedOnClosing === 0 &&
					finalInvoiceDueAt > now() &&
					(await subscriptionsBillingUsage([current])).has(current.id);
				if (deferred) {
					result =
						(await update(
							"subscriptions",
							[{ field: "id", value: subscriptionId }],
							{ final_invoice_due_at: finalInvoiceDueAt },
						)) ?? result;
				} else {
					const closed = await createSubscriptionPeriodInvoice(
						subscriptionId,
						undefined,
						{
							endedAt: result.ended_at,
							usageEnd: billedUsageEnd(result) ?? result.ended_at,
						},
						writer,
					);
					balanceEffects = closed.balanceEffects;
					const closingInvoice = closed.invoice;
					if (creditedOnClosing > 0 && closingInvoice) {
						prorationCredit = {
							invoice_id: closingInvoice.id,
							invoice_number: closingInvoice.number,
							amount: creditedOnClosing,
							currency: closingInvoice.currency,
						};
					}
					result =
						(await findOne("subscriptions", [
							{ field: "id", value: subscriptionId },
						])) ?? result;
				}
			}

			const priceOptions = await loadPriceCurrencyOptionsMap(
				findAll,
				prices.map((p) => p.id),
			);
			return {
				...subscriptionResponse(
					result,
					items,
					prices,
					runningMode,
					priceOptions,
				),
				proration_credit: prorationCredit,
				proration_refund: prorationRefund,
				balance_effects: balanceEffects,
			};
		},

		pauseSubscription: async (
			subscriptionId: string,
			data?: Pick<SubscriptionPauseRequest, "resumes_at">,
		) => {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) return null;
			const pausedAt = now();
			const awaitingRenewal =
				current.status === SubscriptionStatus.ACTIVE &&
				current.current_period_end <= pausedAt;
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: SUBSCRIPTION_PAUSE_SOURCES,
						operator: "in",
					},
					...periodEndMatches(current.current_period_end),
				],
				{
					status: SubscriptionStatus.PAUSED,
					paused_at: awaitingRenewal ? current.current_period_end : pausedAt,
					resumes_at: data?.resumes_at
						? new Date(data.resumes_at * 1000)
						: undefined,
				},
			);
			if (!result) return null;

			const items = await findAll("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = items.map((i) => i.price_id);
			const prices =
				priceIds.length > 0
					? await findAll("prices", [
							{ field: "id", operator: "in", value: priceIds },
						])
					: [];

			const priceOptions = await loadPriceCurrencyOptionsMap(findAll, priceIds);
			return subscriptionResponse(
				result,
				items,
				prices,
				runningMode,
				priceOptions,
			);
		},

		resumeSubscription: async (
			subscriptionId: string,
			data?: SubscriptionResumeRequest,
		) => {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) throw new Error(`Subscription ${subscriptionId} not found`);

			const items = await findAll("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = items.map((i) => i.price_id);
			const prices =
				priceIds.length > 0
					? await findAll("prices", [
							{ field: "id", operator: "in", value: priceIds },
						])
					: [];
			const priceMap = new Map(prices.map((price) => [price.id, price]));

			const now = currentClock().now();
			const firstPrice = items[0] ? priceMap.get(items[0].price_id) : undefined;
			const restartPeriod =
				current.current_period_end !== null &&
				current.current_period_end.getTime() <= now.getTime() &&
				!current.cancel_at_period_end &&
				firstPrice !== undefined;
			if (restartPeriod) await requireDatabaseTransaction(adapter);

			const resume = {
				type: "RESUME",
				trialRemaining:
					current.trial_end !== null &&
					current.trial_end.getTime() > now.getTime(),
			} as const;
			if (!canTransitionSubscription(current.status, resume)) return null;
			const resumePatch: Partial<DbSubscriptionInsert> = {
				status: transitionSubscription(current.status, resume),
				paused_at: null,
				resumes_at: null,
			};
			if (restartPeriod && firstPrice) {
				resumePatch.current_period_start = now;
				resumePatch.current_period_end = addBillingPeriods(
					now,
					firstPrice.billing_interval,
					firstPrice.billing_interval_count ?? 1,
					current.billing_time_zone,
				);
				resumePatch.billing_cycle_anchor = now;
			}
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: SUBSCRIPTION_RESUME_SOURCES,
						operator: "in",
					},
				],
				resumePatch,
			);
			if (!result) return null;

			if (current.paused_at) {
				const pausedMs = now.getTime() - current.paused_at.getTime();
				const shift = (at: Date | null) =>
					at ? new Date(at.getTime() + pausedMs) : null;
				for (const invoice of await findAll("invoices", [
					{ field: "subscription_id", value: subscriptionId },
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "due_date", value: null, operator: "ne" },
				])) {
					await update(
						"invoices",
						[
							{ field: "id", value: invoice.id },
							{ field: "status", value: InvoiceStatus.OPEN },
						],
						{
							due_date: shift(invoice.due_date),
							next_payment_attempt: shift(invoice.next_payment_attempt),
						},
					);
				}
			}

			if (restartPeriod) {
				await settleEndingPeriodProrationCredits(current);
				const refreshed =
					(await findOne("subscriptions", [
						{ field: "id", value: subscriptionId },
					])) ?? result;
				const periodWasTrial =
					current.trial_end !== null &&
					current.current_period_start !== null &&
					current.trial_end.getTime() > current.current_period_start.getTime();
				const priceOptions = await loadPriceCurrencyOptionsMap(
					findAll,
					prices.map((p) => p.id),
				);
				return {
					subscription: subscriptionResponse(
						refreshed,
						items,
						prices,
						runningMode,
						priceOptions,
					),
					period_restarted: true,
					unbilled_usage_period: periodWasTrial
						? null
						: {
								start: current.current_period_start ?? now,
								end: now,
								creditCutoff: current.current_period_end,
							},
				};
			}

			const periodEndMs = current.current_period_end?.getTime() ?? null;
			const billedInvoices = await findAll("invoices", [
				{ field: "subscription_id", value: subscriptionId },
				{
					field: "status",
					value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN, InvoiceStatus.PAID],
					operator: "in",
				},
			]);
			const periodBilled =
				billedInvoices.some((invoice) => {
					// SAFETY: invoices.metadata is validated by metadataSchema before write.
					const metadata = invoice.metadata as Metadata | null;
					const purpose = metadata?.[SUBSCRIPTION_PRORATION_PURPOSE_KEY];
					if (!purpose) {
						return (
							invoice.period_start?.getTime() ===
							current.current_period_start?.getTime()
						);
					}
					return (
						purpose === SUBSCRIPTION_PRORATION_RESUME_PURPOSE &&
						invoice.period_end?.getTime() === periodEndMs
					);
				}) ||
				(periodEndMs !== null &&
					current.resume_prorated_period_end?.getTime() === periodEndMs);

			if (
				data?.proration_behavior &&
				data.proration_behavior !== ProrationBehavior.NONE &&
				!periodBilled &&
				!(
					current.trial_end !== null &&
					current.trial_end.getTime() > now.getTime()
				)
			) {
				const proration = await prorateSubscriptionItems(current, null, {
					items,
					priceMap,
				});
				const prorationAmount = proration.pricing.total;
				if (
					prorationAmount <= 0 ||
					data.proration_behavior === ProrationBehavior.CREATE_PRORATIONS
				) {
					await recordProrationRedemption(current, proration.redemptions, null);
				}

				if (prorationAmount > 0) {
					if (data.proration_behavior === ProrationBehavior.CREATE_PRORATIONS) {
						result.pending_proration_adjustment = await adjustPendingProration(
							subscriptionId,
							proration.pricing.subtotal,
							proration.pricing.tax,
						);
						await update(
							"subscriptions",
							[{ field: "id", value: subscriptionId }],
							{ resume_prorated_period_end: current.current_period_end },
						);
					} else {
						const customer = await findOne("customers", [
							{ field: "id", value: result.customer_id },
						]);
						if (!customer) {
							throw new Error(`Customer ${result.customer_id} not found`);
						}

						const invoiceTimestamps = createTimestampPair();
						const invoice = await create("invoices", {
							customer_id: result.customer_id,
							test_clock_id: customer.test_clock_id,
							subscription_id: subscriptionId,
							currency: current.currency,
							payment_method_id: result.payment_method_id,
							status: InvoiceStatus.DRAFT,
							...checkedInvoiceTotals({
								subtotal: proration.pricing.subtotal,
								tax: proration.pricing.tax,
								discount: 0,
								total: prorationAmount,
								amount_due: prorationAmount,
							}),
							amount_paid: 0,
							period_start: now,
							period_end: current.current_period_end,
							proration_purpose: SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
							due_date:
								result.collection_method === CollectionMethod.SEND_INVOICE &&
								result.days_until_due
									? addDaysToDate(now, result.days_until_due)
									: null,
							// SAFETY: subscriptions.collection_method is constrained to CollectionMethod enum values.
							collection_method: result.collection_method as CollectionMethod,
							auto_advance: true,
							attempt_count: 0,
							customer_name: `${customer.first_name}${customer.last_name ? ` ${customer.last_name}` : ""}`,
							customer_email: customer.email,
							customer_phone: customer.phone_number,
							description: "Proration adjustment on resume",
							metadata: {
								proration_behavior: data.proration_behavior,
								[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
									SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
							},
							...invoiceTimestamps,
						});

						await createProrationLineItems(invoice, proration, {
							description: "Proration adjustment on resume",
							period_start: now,
							period_end: current.current_period_end,
							metadata: {
								proration_behavior: data.proration_behavior,
								[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
									SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
							},
						});
						await recordProrationRedemption(
							current,
							proration.redemptions,
							invoice.id,
						);

						if (result.days_until_due === null && result.payment_method_id) {
							const paymentMethod = await findOne("payment_methods", [
								{ field: "id", value: result.payment_method_id },
							]);
							const chargePhone = paymentMethod
								? phoneNumberOfPayer(paymentMethod)
								: null;

							if (paymentMethod && chargePhone !== null) {
								const chargeable =
									(await roundInvoiceToPaymentStep(invoice.id))?.amount_due ??
									prorationAmount;
								if (chargeable > 0) {
									const paymentIntentTimestamps = createTimestampPair();
									assertCatalogProvider(
										paymentMethod.payment_provider,
										undefined,
										ctx.options.paymentRegistry?.().catalog,
									);
									const paymentIntent = await create("payment_intents", {
										customer_id: result.customer_id,
										test_clock_id: customer.test_clock_id,
										amount: chargeable,
										status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
										subscription_id: subscriptionId,
										invoice_id: invoice.id,
										currency: invoice.currency,
										description: `Proration adjustment for subscription ${subscriptionId}`,
										metadata: withIntentPayerMetadata(
											{},
											{
												phoneNumber: chargePhone,
												provider: paymentMethod.payment_provider,
											},
										),
										...paymentIntentTimestamps,
									});

									await update(
										"invoices",
										[{ field: "id", value: invoice.id }],
										{
											payment_intent_id: paymentIntent.id,
										},
									);
								}
							}
						}
					}
				}
			}

			const priceOptions = await loadPriceCurrencyOptionsMap(
				findAll,
				prices.map((p) => p.id),
			);
			return {
				subscription: subscriptionResponse(
					result,
					items,
					prices,
					runningMode,
					priceOptions,
				),
				period_restarted: false,
				unbilled_usage_period: null,
			};
		},

		advanceSubscriptionPeriod: async (
			subscriptionId: string,
			options?: {
				expectedStatuses?: SubscriptionStatus[];
				newStatus?: SubscriptionStatus;
				expectedPeriodEnd?: number;
			},
		) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) {
				throw new Error(`Subscription ${subscriptionId} not found`);
			}

			const periodEnd = subscription.current_period_end;
			if (!periodEnd) {
				throw new Error(
					`Subscription ${subscriptionId} has no current_period_end`,
				);
			}
			if (
				options?.expectedPeriodEnd !== undefined &&
				Math.floor(periodEnd.getTime() / 1000) !== options.expectedPeriodEnd
			) {
				return null;
			}

			const items = await findAll("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);
			if (items.length === 0) {
				throw new Error(`Subscription ${subscriptionId} has no items`);
			}

			const price = await findOne("prices", [
				{ field: "id", value: items[0]!.price_id },
			]);
			if (!price) {
				throw new Error(`Price ${items[0]!.price_id} not found`);
			}

			const newStart = new Date(periodEnd);
			const anchor = subscription.billing_cycle_anchor ?? periodEnd;
			const newEnd = nextBillingPeriodEnd(
				anchor,
				periodEnd,
				price.billing_interval,
				price.billing_interval_count ?? 1,
				subscription.billing_time_zone,
			);

			const periodPatch: Partial<DbSubscriptionInsert> = {
				current_period_start: newStart,
				current_period_end: newEnd,
				billing_cycle_anchor: anchor,
			};
			if (options?.newStatus) {
				periodPatch.status = options.newStatus;
			}
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					...periodEndMatches(periodEnd),
					...(options?.expectedStatuses
						? [
								{
									field: "status",
									value: options.expectedStatuses,
									operator: "in" as const,
								},
							]
						: []),
				],
				periodPatch,
			);

			if (!result) return null;
			await settleEndingPeriodProrationCredits(subscription);

			return {
				current_period_start: Math.floor(newStart.getTime() / 1000),
				current_period_end: Math.floor(newEnd.getTime() / 1000),
				ended_period: {
					start: subscription.current_period_start,
					end: periodEnd,
				},
			};
		},
	};
};
