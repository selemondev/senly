import { ApiError, CodedError } from "@senly/errors";
import { transitionSubscription } from "@senly/machines/subscription/subscription.transition.machine";
import {
	CollectionMethod,
	type Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	ProrationBehavior,
	SeatStatus,
	SubscriptionStatus,
	TrialMissingPaymentMethod,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { currentClock, now, realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import type {
	InvoicePricingLine,
	SubscriptionResponse,
} from "@/core/db/adapters/internal/adapter-types";
import {
	checkedInvoiceTotals,
	invoiceLineTaxSubject,
	priceInvoiceLines,
	prorateRemainingPeriod,
	roundHalfAwayFromZero,
} from "@/core/db/adapters/internal/invoice-pricing";
import {
	loadPriceCurrencyOptionsMap,
	subscriptionResponse,
} from "@/core/db/adapters/internal/responses/billing";
import { withIntentPayerMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	additionalDiscountIdsColumn,
	requestedDiscountIds,
} from "@/core/discounts/stored-stack";
import { phoneNumberOfPayer } from "@/core/payments/payer-identifier";
import { assertCatalogProvider } from "@/core/payments/provider-registry";
import { priceAvailability } from "@/core/prices/availability";
import {
	findPriceAmountsIn,
	type ResolvedPriceAmount,
} from "@/core/prices/currency-options";
import type {
	SubscriptionListResponse,
	SubscriptionUpdateRequest,
} from "@/core/schemas";
import {
	addBillingPeriods,
	firstBillingPeriod,
} from "@/core/subscriptions/billing-period";
import { assertCollectionMethodAvailable } from "@/core/subscriptions/collection-method";
import { SUBSCRIPTION_PAYMENT_SUCCEEDED_SOURCES } from "@/core/subscriptions/lifecycle";
import {
	addZonedDays,
	resolveBillingTimeZone,
} from "@/core/subscriptions/zoned-time";
import type {
	AdapterList,
	InternalAdapter,
	SubscriptionCreateInput,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbPaymentMethod,
	DbPrice,
	DbProduct,
	DbSubscriptionItem,
} from "@/core/types/db/schema/db";
import { productTaxPercent } from "@/core/utils/basis-points";
import { type Metadata } from "@/core/utils/metadata";
import { subscriptionTrialDays } from "@/core/utils/trial";

import { type ListOrder, matchAny } from "./pagination";

type SubscriptionsMethodKeys =
	| "createSubscription"
	| "lockSubscription"
	| "findSubscriptionById"
	| "updateSubscription"
	| "listSubscriptions"
	| "findSubscriptionsByCustomer"
	| "findSubscriptionPeriodsByIds"
	| "findSubscriptionsByPaymentMethod"
	| "updateSubscriptionStatus";

export const createSubscriptionsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, SubscriptionsMethodKeys> => {
	const {
		adapter,
		adjustPendingProration,
		applyItemsProration,
		billingThresholds,
		create,
		createSubscriptionPeriodInvoice,
		cursorPage,
		defaultBillingTimeZone,
		endOrRemoveSubscriptionItem,
		finalizationGraceMs,
		findCurrentPeriodInvoices,
		findMany,
		findOne,
		invoiceLineTax,
		licensedLineAmount,
		lockCustomer,
		lockInvoice,
		lockModifiableSubscription,
		lockSubscription,
		netPaidOnInvoice,
		pricesById,
		prorateSubscriptionItems,
		prorationCreditOnInvoice,
		refuseIncompleteTierSets,
		refuseRepeatedPrices,
		refuseSharedMeterSubscription,
		resolveInvoiceDiscounts,
		roundInvoiceToWholeShilling,
		update,
	} = ctx;
	const runningMode = ctx.options.runningPaymentMode;

	return {
		createSubscription: async (
			subscription: SubscriptionCreateInput,
		): Promise<SubscriptionResponse> => {
			return runWithTransaction(adapter, async () => {
				const now = currentClock().now();

				if (!subscription.items.length) {
					throw new Error("At least one item is required");
				}
				refuseRepeatedPrices(
					subscription.items.map((item) => stripPrefix(item.price_id)),
				);

				const requestedPrices = await pricesById(
					subscription.items.map((item) => item.price_id),
				);
				const amountCurrency =
					subscription.currency ??
					requestedPrices.get(stripPrefix(subscription.items[0]!.price_id))
						?.currency;
				const amounts = amountCurrency
					? await findPriceAmountsIn(
							adapter,
							[...requestedPrices.values()],
							amountCurrency,
						)
					: new Map<string, ResolvedPriceAmount | null>();
				const priceMap = new Map<string, DbPrice>();
				let billingInterval: string | null = null;
				let billingIntervalCount: number | null = null;
				let subscriptionCurrency: Currency | null =
					subscription.currency ?? null;

				for (const item of subscription.items) {
					const price = requestedPrices.get(stripPrefix(item.price_id));

					if (!price) {
						throw new Error(`Price ${item.price_id} not found`);
					}

					const availability = priceAvailability(price);
					if (availability === "archived") {
						throw new Error(`Price ${item.price_id} is archived`);
					}

					if (availability === "inactive") {
						throw new Error(`Price ${item.price_id} is not active`);
					}

					if (!["RECURRING", "METERED"].includes(price.type)) {
						throw new Error(
							`Price ${item.price_id} has no recurring billing cadence. ` +
								`Use checkout sessions with mode 'payment' or payment intents for one-time purchases.`,
						);
					}

					if (!price.billing_interval) {
						throw new Error(
							`Recurring price ${item.price_id} is missing billing_interval`,
						);
					}

					if (billingInterval === null) {
						billingInterval = price.billing_interval;
						billingIntervalCount = price.billing_interval_count ?? 1;
					} else if (
						price.billing_interval !== billingInterval ||
						(price.billing_interval_count ?? 1) !== billingIntervalCount
					) {
						throw new Error(
							`All subscription items must have the same billing interval. ` +
								`Expected ${billingInterval} every ${billingIntervalCount}, ` +
								`but price ${item.price_id} has ${price.billing_interval} every ${price.billing_interval_count ?? 1}`,
						);
					}

					const resolvedCurrency = subscriptionCurrency ?? price.currency;
					subscriptionCurrency = resolvedCurrency;
					const resolved = amounts.get(price.id);
					if (!resolved) {
						throw new ApiError(
							`Price '${item.price_id}' has no amount configured for currency ${resolvedCurrency}`,
							"CURRENCY_MISMATCH",
							400,
							{ currency: resolvedCurrency },
						);
					}

					priceMap.set(item.price_id, price);
				}

				const productIds = [
					...new Set([...priceMap.values()].map((price) => price.product_id)),
				];
				const productMap = new Map<string, DbProduct>(
					(
						await findMany(
							"products",
							[
								{ field: "id", value: productIds, operator: "in" },
								{ field: "deleted", value: false },
							],
							{ limit: productIds.length },
						)
					).map((product) => [product.id, product]),
				);

				assertCollectionMethodAvailable(
					subscription.collection_method,
					subscriptionCurrency!,
				);

				const customer = await findOne("customers", [
					{ field: "id", value: subscription.customer_id },
				]);

				if (!customer) {
					throw new Error(`Customer ${subscription.customer_id} not found`);
				}

				const meterIds = [
					...new Set(
						[...priceMap.values()].flatMap((price) =>
							price.meter_id ? [price.meter_id] : [],
						),
					),
				];
				await refuseIncompleteTierSets([...priceMap.values()]);
				await billingThresholds.refuseUnsupportedBilledPrices(
					subscription.billing_thresholds?.amount_gte ?? null,
					priceMap.values(),
				);
				await refuseSharedMeterSubscription(
					customer.id,
					null,
					meterIds,
					meterIds,
				);

				const effectivePaymentMethodId =
					subscription.payment_method_id ?? customer.payment_method_id ?? null;

				let effectivePaymentMethod: DbPaymentMethod | null = null;
				if (effectivePaymentMethodId) {
					const paymentMethod = await findOne("payment_methods", [
						{ field: "id", value: effectivePaymentMethodId },
						{ field: "deleted", value: false },
					]);

					if (!paymentMethod) {
						throw new Error(
							`Payment method ${effectivePaymentMethodId} not found`,
						);
					}

					if (
						stripPrefix(paymentMethod.customer_id ?? "") !==
						stripPrefix(subscription.customer_id)
					) {
						throw new Error(
							`Payment method ${effectivePaymentMethodId} does not belong to customer ${subscription.customer_id}`,
						);
					}
					effectivePaymentMethod = paymentMethod;
				}

				if (
					subscription.collection_method === "SEND_INVOICE" &&
					!subscription.days_until_due
				) {
					throw new Error(
						"days_until_due is required when collection_method is SEND_INVOICE",
					);
				}

				const trialDays = subscriptionTrialDays(
					subscription.trial_period_days,
					subscription.items.map((item) => priceMap.get(item.price_id)!),
				);

				const zone = resolveBillingTimeZone({
					customerTimeZone: customer.time_zone,
					defaultTimeZone: defaultBillingTimeZone,
				});

				const trialEnd =
					subscription.trial_end !== undefined
						? new Date(subscription.trial_end * 1000)
						: trialDays
							? addZonedDays(now, trialDays, zone)
							: null;
				if (trialEnd && trialEnd.getTime() <= now.getTime()) {
					throw new CodedError(
						`trial_end ${subscription.trial_end} is not in the future`,
						"TRIAL_END_IN_PAST",
					);
				}

				if (
					subscription.collection_method === "CHARGE_AUTOMATICALLY" &&
					!effectivePaymentMethodId &&
					!trialEnd
				) {
					throw new Error(
						"payment_method_id is required when collection_method is CHARGE_AUTOMATICALLY",
					);
				}

				const anchored =
					subscription.billing_cycle_anchor !== undefined ||
					subscription.billing_cycle_anchor_config !== undefined;
				if (
					anchored &&
					trialEnd &&
					subscription.proration_behavior === ProrationBehavior.NONE
				) {
					throw new ApiError(
						"proration_behavior NONE with a trial is not supported: a free first period after a trial is not available, so the period from trial end to the billing cycle anchor is prorated",
						"VALIDATION_ERROR",
						400,
						{ param: "proration_behavior" },
					);
				}
				const first = firstBillingPeriod({
					start: now,
					trialEnd,
					anchor:
						subscription.billing_cycle_anchor !== undefined
							? new Date(subscription.billing_cycle_anchor * 1000)
							: null,
					dayOfMonth:
						subscription.billing_cycle_anchor_config?.day_of_month ?? null,
					interval: billingInterval,
					intervalCount: billingIntervalCount!,
					zone,
				});
				const periodEnd = trialEnd ?? first.periodEnd;
				const freeStub =
					anchored &&
					subscription.proration_behavior === ProrationBehavior.NONE;

				let initialStatus: SubscriptionStatus;
				if (trialEnd) {
					initialStatus = SubscriptionStatus.TRIALING;
				} else if (subscription.collection_method === "SEND_INVOICE") {
					initialStatus = SubscriptionStatus.ACTIVE;
				} else {
					initialStatus = SubscriptionStatus.INCOMPLETE;
				}

				const subscriptionTimestamps = createTimestampPair();
				let trialMissingPaymentMethod =
					TrialMissingPaymentMethod.CREATE_INVOICE;
				if (subscription.trial_settings?.end_behavior.missing_payment_method) {
					// SAFETY: subscription creation schema validates missing_payment_method against TrialMissingPaymentMethod.
					trialMissingPaymentMethod = subscription.trial_settings.end_behavior
						.missing_payment_method as TrialMissingPaymentMethod;
				}
				let sub = await create("subscriptions", {
					customer_id: subscription.customer_id,
					test_clock_id: customer.test_clock_id,
					payment_method_id: effectivePaymentMethodId,
					currency: subscriptionCurrency!,
					discount_id: requestedDiscountIds(subscription)?.[0] ?? null,
					additional_discount_ids: additionalDiscountIdsColumn(
						requestedDiscountIds(subscription)?.slice(1) ?? [],
					),
					status: initialStatus,
					current_period_start: now,
					current_period_end: periodEnd,
					billing_cycle_anchor: first.anchor,
					billing_time_zone: zone,
					trial_start: trialEnd ? now : null,
					trial_end: trialEnd,
					cancel_at_period_end: subscription.cancel_at_period_end ?? false,
					cancel_at: subscription.cancel_at_period_end ? periodEnd : null,
					// SAFETY: subscription creation schema validates collection_method against CollectionMethod.
					collection_method: subscription.collection_method as CollectionMethod,
					days_until_due: subscription.days_until_due ?? null,
					billing_threshold_amount_gte:
						subscription.billing_thresholds?.amount_gte ?? null,
					trial_missing_payment_method: trialMissingPaymentMethod,
					metadata: subscription.metadata ?? {},
					dunning: subscription.dunning ?? null,
					...subscriptionTimestamps,
				});

				const items: DbSubscriptionItem[] = [];
				for (const item of subscription.items) {
					const itemTimestamps = createTimestampPair();
					const created = await create("subscription_items", {
						subscription_id: sub.id,
						price_id: item.price_id,
						meter_id: priceMap.get(item.price_id)?.meter_id ?? null,
						quantity: item.quantity,
						metadata: item.metadata ?? {},
						...itemTimestamps,
					});

					items.push({
						id: created.id,
						subscription_id: created.subscription_id,
						price_id: created.price_id,
						quantity: created.quantity,
						// SAFETY: subscription_items.metadata is validated by metadataSchema before write.
						metadata: created.metadata as Metadata,
						meter_id: created.meter_id,
						created_at: created.created_at,
						updated_at: created.updated_at,
					});
				}

				if (!trialEnd) {
					const pricingLines: InvoicePricingLine[] = [];
					const resolvedLines: { quantity: number; unitAmount: number }[] = [];
					for (const item of subscription.items) {
						const price = priceMap.get(item.price_id)!;
						const licensed =
							price.type === "METERED"
								? { quantity: item.quantity, unitAmount: 0, amount: 0 }
								: await licensedLineAmount(price, item.quantity, sub.currency);
						resolvedLines.push(licensed);
						pricingLines.push({
							amount: freeStub
								? 0
								: prorateRemainingPeriod(
										licensed.amount,
										first.fullPeriodStart,
										first.periodEnd,
										now,
									),
							taxRate: productTaxPercent(productMap.get(price.product_id)),
							taxBehavior: price.tax_behavior,
							discountable: true,
							taxSubject: {
								...invoiceLineTaxSubject(price),
								currency: sub.currency,
							},
						});
					}
					const resolvedDiscount = await resolveInvoiceDiscounts(
						sub,
						now,
						pricingLines,
						subscription.items.map((item) => priceMap.get(item.price_id)),
					);
					const pricing = priceInvoiceLines(
						resolvedDiscount?.lines ?? pricingLines,
						0,
						invoiceLineTax(subscription.customer_id),
					);
					const total = pricing.total;

					const invoiceTimestamps = createTimestampPair();
					const invoice = await create("invoices", {
						customer_id: subscription.customer_id,
						test_clock_id: customer.test_clock_id,
						subscription_id: sub.id,
						currency: sub.currency,
						payment_method_id: effectivePaymentMethodId,
						status: InvoiceStatus.DRAFT,
						...checkedInvoiceTotals({
							subtotal: pricing.subtotal,
							tax: pricing.tax,
							discount: pricing.discount,
							total,
							amount_due: total,
						}),
						amount_paid: 0,
						period_start: now,
						period_end: periodEnd,
						due_date:
							subscription.collection_method === "SEND_INVOICE"
								? new Date(
										now.getTime() +
											(subscription.days_until_due ?? 30) * 24 * 60 * 60 * 1000,
									)
								: null,
						// SAFETY: subscription creation schema validates collection_method against CollectionMethod.
						collection_method:
							subscription.collection_method as CollectionMethod,
						auto_advance: true,
						attempt_count: 0,
						customer_name: `${customer.first_name}${customer.last_name ? ` ${customer.last_name}` : ""}`,
						customer_email: customer.email,
						customer_phone: customer.phone_number,
						metadata: {},
						...invoiceTimestamps,
					});

					for (const [index, item] of subscription.items.entries()) {
						const price = priceMap.get(item.price_id)!;
						const product = productMap.get(price.product_id);

						await create("invoice_line_items", {
							invoice_id: invoice.id,
							currency: invoice.currency,
							subscription_item_id: items.find(
								(i) => i.price_id === stripPrefix(item.price_id),
							)?.id,
							price_id: item.price_id,
							discount_id: resolvedDiscount?.lineDiscountIds[index] ?? null,
							description: product?.name
								? `${product.name} (${billingInterval!.toLowerCase()}ly)`
								: `Subscription item`,
							quantity: resolvedLines[index]!.quantity,
							unit_amount: resolvedLines[index]!.unitAmount,
							amount: pricing.lines[index]!.amount,
							discount_amount: pricing.lines[index]!.discount_amount,
							tax_amount: pricing.lines[index]!.tax_amount,
							period_start: now,
							period_end: periodEnd,
							metadata: {},
						});
					}

					for (const applied of resolvedDiscount?.applied ?? []) {
						if (!applied.firstApplication) continue;
						await create("discount_redemptions", {
							discount_id: applied.discount.id,
							customer_id: subscription.customer_id,
							subscription_id: sub.id,
							invoice_id: invoice.id,
							discount_amount: applied.amount,
							currency: invoice.currency,
						});
					}

					const chargePhone = effectivePaymentMethod
						? phoneNumberOfPayer(effectivePaymentMethod)
						: null;
					const chargeable =
						subscription.collection_method === "CHARGE_AUTOMATICALLY" &&
						total > 0 &&
						chargePhone !== null
							? ((await roundInvoiceToWholeShilling(invoice.id))?.amount_due ??
								total)
							: total;
					if (
						subscription.collection_method === "CHARGE_AUTOMATICALLY" &&
						chargeable > 0
					) {
						if (effectivePaymentMethod && chargePhone !== null) {
							const paymentIntentTimestamps = createTimestampPair();
							assertCatalogProvider(effectivePaymentMethod.payment_provider);
							await create("payment_intents", {
								customer_id: subscription.customer_id,
								test_clock_id: customer.test_clock_id,
								amount: chargeable,
								status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
								subscription_id: sub.id,
								invoice_id: invoice.id,
								currency: invoice.currency,
								description: `Subscription ${sub.id}`,
								metadata: withIntentPayerMetadata(
									{},
									{
										phoneNumber: chargePhone,
										provider: effectivePaymentMethod.payment_provider,
									},
								),
								...paymentIntentTimestamps,
							});
						}
					} else if (sub.status === SubscriptionStatus.INCOMPLETE) {
						sub =
							(await update(
								"subscriptions",
								[
									{ field: "id", value: sub.id },
									{
										field: "status",
										value: SUBSCRIPTION_PAYMENT_SUCCEEDED_SOURCES,
										operator: "in",
									},
								],
								{
									status: transitionSubscription(sub.status, {
										type: "PAYMENT_SUCCEEDED",
									}),
								},
							)) ?? sub;
					}
				}

				const prices = [...priceMap.values()];
				const priceOptions = await loadPriceCurrencyOptionsMap(
					findMany,
					prices.map((p) => p.id),
				);
				return subscriptionResponse(
					sub,
					items,
					prices,
					runningMode,
					priceOptions,
				);
			});
		},

		lockSubscription,

		findSubscriptionById: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) return null;

			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const allPrices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const priceMap = new Map(allPrices.map((p) => [p.id, p]));
			const prices = [...priceMap.values()];
			const priceOptions = await loadPriceCurrencyOptionsMap(
				findMany,
				priceIds,
			);
			return subscriptionResponse(
				subscription,
				items,
				prices,
				runningMode,
				priceOptions,
			);
		},

		updateSubscription: async (
			subscriptionId: string,
			data: SubscriptionUpdateRequest,
		): Promise<SubscriptionResponse> => {
			return runWithTransaction(adapter, async () => {
				await lockModifiableSubscription(subscriptionId);
				const current = await findOne("subscriptions", [
					{ field: "id", value: subscriptionId },
				]);
				if (!current) {
					throw new Error("Subscription not found");
				}
				if (
					data.collection_method === "SEND_INVOICE" &&
					!data.days_until_due &&
					!current.days_until_due
				) {
					throw new Error(
						"days_until_due required when collection_method is SEND_INVOICE",
					);
				}
				const trialEnd =
					data.trial_end === undefined
						? undefined
						: data.trial_end === "now"
							? now()
							: new Date(data.trial_end * 1000);
				if (trialEnd !== undefined) {
					if (current.status !== SubscriptionStatus.TRIALING) {
						throw new CodedError(
							`Subscription ${addPrefix("subscriptions", subscriptionId)} is ${current.status}; trial_end changes only while it is TRIALING`,
							"SUBSCRIPTION_NOT_TRIALING",
						);
					}
					if (
						data.trial_end !== "now" &&
						trialEnd.getTime() <= now().getTime()
					) {
						throw new CodedError(
							`trial_end ${data.trial_end} is not in the future; send "now" to end the trial at once`,
							"TRIAL_END_IN_PAST",
						);
					}
				}

				const existingItems = await findMany(
					"subscription_items",
					[
						{ field: "subscription_id", value: subscriptionId },
						{ field: "ended_at", value: null },
					],
					data.items ? { lock: "update" } : undefined,
				);
				const existingPriceIds = [
					...new Set(existingItems.map((item) => item.price_id)),
				];
				const existingPrices = existingPriceIds.length
					? await findMany("prices", [
							{ field: "id", value: existingPriceIds, operator: "in" },
						])
					: [];
				const existingPriceMap = new Map(
					existingPrices.map((price) => [price.id, price]),
				);

				const effectiveCollectionMethod =
					data.collection_method ?? current.collection_method;
				const effectivePaymentMethodId =
					data.payment_method_id ?? current.payment_method_id;

				if (data.collection_method !== undefined) {
					assertCollectionMethodAvailable(
						effectiveCollectionMethod,
						current.currency,
					);
				}

				if (
					(data.payment_method_id !== undefined ||
						data.collection_method !== undefined ||
						data.items !== undefined) &&
					effectiveCollectionMethod === CollectionMethod.CHARGE_AUTOMATICALLY &&
					!effectivePaymentMethodId &&
					current.status !== SubscriptionStatus.TRIALING
				) {
					throw new Error(
						"payment_method_id is required when collection_method is CHARGE_AUTOMATICALLY",
					);
				}

				let nextItems = existingItems;
				let nextPrices: DbPrice[] = [];
				let intervalChanged = false;
				let billedUsageBefore = false;
				const changedAt = now();

				if (data.items) {
					if (!data.items.length) {
						throw new Error("At least one item is required");
					}
					refuseRepeatedPrices(
						data.items.map((item) => stripPrefix(item.price_id)),
					);

					const currentReferenceItem = existingItems[0];
					const currentReferencePrice = currentReferenceItem
						? (existingPriceMap.get(currentReferenceItem.price_id) ?? null)
						: null;

					let billingInterval: string | null = null;
					let billingIntervalCount: number | null = null;
					const priceMap = new Map<string, DbPrice>();
					const requestedPrices = await pricesById(
						data.items.map((item) => item.price_id),
					);
					const amounts = await findPriceAmountsIn(
						adapter,
						[...requestedPrices.values()],
						current.currency,
					);

					for (const item of data.items) {
						const price = requestedPrices.get(stripPrefix(item.price_id));

						if (!price) {
							throw new Error(`Price ${item.price_id} not found`);
						}

						const availability = priceAvailability(price);
						if (
							availability === "archived" &&
							!existingPriceMap.has(price.id)
						) {
							throw new Error(`Price ${item.price_id} is archived`);
						}

						if (availability === "inactive") {
							throw new Error(`Price ${item.price_id} is not active`);
						}

						if (!["RECURRING", "METERED"].includes(price.type)) {
							throw new Error(
								`Price ${item.price_id} has no recurring billing cadence. Subscriptions require recurring or metered prices.`,
							);
						}

						if (!price.billing_interval) {
							throw new Error(
								`Recurring price ${item.price_id} is missing billing_interval`,
							);
						}

						if (billingInterval === null) {
							billingInterval = price.billing_interval;
							billingIntervalCount = price.billing_interval_count ?? 1;
						} else if (
							price.billing_interval !== billingInterval ||
							(price.billing_interval_count ?? 1) !== billingIntervalCount
						) {
							throw new Error(
								`All subscription items must have the same billing interval. ` +
									`Expected ${billingInterval} every ${billingIntervalCount}, ` +
									`but price ${item.price_id} has ${price.billing_interval} every ${price.billing_interval_count ?? 1}`,
							);
						}

						const resolved = amounts.get(price.id);
						if (!resolved) {
							throw new ApiError(
								`Price '${item.price_id}' has no amount configured for currency ${current.currency}`,
								"CURRENCY_MISMATCH",
								400,
								{ currency: current.currency },
							);
						}

						priceMap.set(item.price_id, price);
					}

					const unmatched = [...existingItems];
					const kept = data.items.map((item) => {
						const priceId = priceMap.get(item.price_id)?.id;
						const index = unmatched.findIndex(
							(existing) => existing.price_id === priceId,
						);
						return index === -1 ? null : unmatched.splice(index, 1)[0]!;
					});

					await refuseIncompleteTierSets(
						data.items.flatMap((item, index) => {
							const price = priceMap.get(item.price_id);
							return !kept[index] && price ? [price] : [];
						}),
					);
					await refuseSharedMeterSubscription(
						current.customer_id,
						current.id,
						[
							...new Set(
								[...priceMap.values()].flatMap((price) =>
									price.meter_id ? [price.meter_id] : [],
								),
							),
						],
						[
							...new Set(
								data.items.flatMap((item, index) => {
									const meterId = priceMap.get(item.price_id)?.meter_id;
									return !kept[index] && meterId ? [meterId] : [];
								}),
							),
						],
					);

					billedUsageBefore = existingItems.some((item) => {
						const price = existingPriceMap.get(item.price_id);
						return (
							price?.type === "METERED" ||
							price?.model === "TIERED" ||
							price?.model === "VOLUME"
						);
					});
					const endedAt = changedAt;
					for (const item of unmatched) {
						await endOrRemoveSubscriptionItem(item, endedAt);
					}

					const keptIds = kept.flatMap((existing) =>
						existing ? [existing.id] : [],
					);
					const assignedSeats = new Map<string, number>();
					const seats = keptIds.length
						? await findMany(
								"subscription_seats",
								[
									{
										field: "subscription_item_id",
										value: keptIds,
										operator: "in",
									},
									{ field: "status", value: SeatStatus.ASSIGNED },
								],
								{ select: ["subscription_item_id"] },
							)
						: [];
					for (const seat of seats) {
						assignedSeats.set(
							seat.subscription_item_id,
							(assignedSeats.get(seat.subscription_item_id) ?? 0) + 1,
						);
					}

					const replacedItems: DbSubscriptionItem[] = [];
					for (const [index, item] of data.items.entries()) {
						const existing = kept[index];
						if (existing) {
							const assigned = assignedSeats.get(existing.id) ?? 0;
							if (assigned > item.quantity) {
								throw new ApiError(
									`Quantity ${item.quantity} is below the ${assigned} seats assigned to this subscription item`,
									"SEAT_QUANTITY_BELOW_ASSIGNED",
									409,
								);
							}
						}
						const saved = existing
							? await update(
									"subscription_items",
									[{ field: "id", value: existing.id }],
									{
										quantity: item.quantity,
										...(item.metadata !== undefined && {
											metadata: item.metadata,
										}),
										updated_at: realClock.now(),
									},
								)
							: await create("subscription_items", {
									subscription_id: subscriptionId,
									price_id: item.price_id,
									meter_id: priceMap.get(item.price_id)?.meter_id ?? null,
									quantity: item.quantity,
									metadata: item.metadata ?? {},
									...createTimestampPair(),
								});
						if (!saved) {
							throw new Error(`Subscription item ${existing?.id} not found`);
						}

						replacedItems.push({
							id: saved.id,
							subscription_id: saved.subscription_id,
							price_id: saved.price_id,
							quantity: saved.quantity,
							// SAFETY: subscription_items.metadata is validated by metadataSchema before write.
							metadata: saved.metadata as Metadata,
							meter_id: saved.meter_id,
							created_at: saved.created_at,
							updated_at: saved.updated_at,
						});
					}

					nextItems = replacedItems;
					nextPrices = [...priceMap.values()];
					intervalChanged =
						currentReferencePrice !== null &&
						(billingInterval !== currentReferencePrice.billing_interval ||
							billingIntervalCount !==
								(currentReferencePrice.billing_interval_count ?? 1));
				}

				const startsNewPeriod =
					intervalChanged &&
					(current.status === SubscriptionStatus.ACTIVE ||
						current.status === SubscriptionStatus.PAST_DUE);
				if (
					intervalChanged &&
					((current.cancel_at && data.cancel_at_period_end !== false) ||
						data.cancel_at_period_end === true)
				) {
					throw new CodedError(
						"The subscription has a scheduled cancellation; remove it with cancel_at_period_end: false before switching the billing interval",
						"SUBSCRIPTION_CANCELLATION_SCHEDULED",
					);
				}
				const newInterval = nextPrices[0];
				if (startsNewPeriod) {
					if (current.current_period_end <= changedAt) {
						throw new ApiError(
							`Subscription ${addPrefix("subscriptions", current.id)} reached the end of its current period and has not renewed yet, so its billing interval cannot change until it renews`,
							"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
							409,
							{ subscription_id: addPrefix("subscriptions", current.id) },
						);
					}
					if (current.usage_invoice_due_at) {
						throw new ApiError(
							`The usage of the period before the last billing interval switch is billed at ${Math.floor(current.usage_invoice_due_at.getTime() / 1000)}; switch the billing interval again after that`,
							"SUBSCRIPTION_USAGE_INVOICE_PENDING",
							409,
						);
					}
					await lockCustomer(current.customer_id);
					const periodInvoices = await findCurrentPeriodInvoices(current);
					const periodInvoiceList = [
						...(periodInvoices.base ? [periodInvoices.base] : []),
						...periodInvoices.prorations,
					];
					if (
						periodInvoices.base?.status !== InvoiceStatus.PAID ||
						periodInvoices.prorations.some(
							(invoice) => invoice.status !== InvoiceStatus.PAID,
						)
					) {
						throw new ApiError(
							"The current period has an invoice that is not paid; collect, void or mark it uncollectible before switching the billing interval",
							"SUBSCRIPTION_PERIOD_NOT_PAID",
							409,
						);
					}
					for (const invoice of [...periodInvoiceList].sort((a, b) =>
						a.id.localeCompare(b.id),
					)) {
						await lockInvoice(invoice.id);
					}
					const intentIds = [
						...new Set(
							periodInvoiceList.flatMap((invoice) =>
								invoice.payment_intent_id ? [invoice.payment_intent_id] : [],
							),
						),
					].sort();
					if (intentIds.length > 0) {
						await findMany(
							"payment_intents",
							[{ field: "id", value: intentIds, operator: "in" }],
							{ lock: "update", sortBy: { field: "id", direction: "asc" } },
						);
					}
					if (
						data.proration_behavior &&
						data.proration_behavior !== ProrationBehavior.NONE
					) {
						const unused = (
							await prorateSubscriptionItems(
								current,
								{ items: existingItems, priceMap: existingPriceMap },
								null,
							)
						).pricing;
						const credit = unused.total < 0 ? -unused.total : 0;
						let paidForPeriod = 0;
						for (const invoice of credit > 0 ? periodInvoiceList : []) {
							paidForPeriod +=
								(await netPaidOnInvoice(invoice)) +
								(await prorationCreditOnInvoice(invoice));
						}
						const credited = Math.min(credit, paidForPeriod);
						if (credited > 0) {
							const creditTax =
								credited === credit
									? -unused.tax
									: roundHalfAwayFromZero((-unused.tax * credited) / credit);
							await adjustPendingProration(
								subscriptionId,
								-(credited - creditTax),
								-creditTax,
							);
						}
					}
				}

				if (data.items !== undefined || data.billing_thresholds !== undefined) {
					await billingThresholds.refuseUnsupportedBilledPrices(
						data.billing_thresholds === undefined
							? current.billing_threshold_amount_gte
							: (data.billing_thresholds?.amount_gte ?? null),
						data.items ? nextPrices : existingPrices,
					);
				}

				const updated = await update(
					"subscriptions",
					[{ field: "id", value: subscriptionId }],
					{
						...(data.payment_method_id !== undefined && {
							payment_method_id: data.payment_method_id,
						}),
						...(requestedDiscountIds(data) !== undefined && {
							discount_id: requestedDiscountIds(data)?.[0] ?? null,
							additional_discount_ids: additionalDiscountIdsColumn(
								requestedDiscountIds(data)?.slice(1) ?? [],
							),
						}),
						...(data.cancel_at_period_end !== undefined && {
							cancel_at_period_end: data.cancel_at_period_end,
						}),
						...(data.cancel_at_period_end === true && {
							canceled_at: now(),
							cancel_at: current.current_period_end,
						}),
						...(data.cancel_at_period_end === false && {
							canceled_at: null,
							cancel_at: null,
						}),
						...(data.collection_method !== undefined && {
							// SAFETY: subscription update schema validates collection_method against CollectionMethod.
							collection_method: data.collection_method as CollectionMethod,
						}),
						...(data.days_until_due !== undefined && {
							days_until_due: data.days_until_due,
						}),
						...(data.billing_thresholds !== undefined && {
							billing_threshold_amount_gte:
								data.billing_thresholds?.amount_gte ?? null,
						}),
						...(data.metadata !== undefined && { metadata: data.metadata }),
						...(data.dunning !== undefined && { dunning: data.dunning }),
						...(trialEnd !== undefined && {
							trial_end: trialEnd,
							current_period_end: trialEnd,
							billing_cycle_anchor: trialEnd,
							trial_reminder_sent_for: null,
							...((data.cancel_at_period_end ??
								current.cancel_at_period_end) && {
								cancel_at: trialEnd,
							}),
						}),
						...(data.trial_settings !== undefined && {
							// SAFETY: subscription update schema validates missing_payment_method against TrialMissingPaymentMethod.
							trial_missing_payment_method: data.trial_settings.end_behavior
								.missing_payment_method as TrialMissingPaymentMethod,
						}),
						...(data.items !== undefined && { updated_at: realClock.now() }),
						...(startsNewPeriod &&
							newInterval && {
								current_period_start: changedAt,
								current_period_end: addBillingPeriods(
									changedAt,
									newInterval.billing_interval,
									newInterval.billing_interval_count ?? 1,
									current.billing_time_zone,
								),
								billing_cycle_anchor: changedAt,
							}),
						...(intervalChanged &&
							!startsNewPeriod && {
								billing_cycle_anchor: current.current_period_end,
							}),
					},
				);

				if (!updated) {
					throw new Error("Subscription not found");
				}

				if (nextPrices.length === 0) {
					const priceIds = nextItems.map((item) => item.price_id);
					nextPrices = priceIds.length
						? await findMany("prices", [
								{ field: "id", operator: "in", value: priceIds },
							])
						: [];
				}

				if (startsNewPeriod) {
					if (billedUsageBefore) {
						await update(
							"subscriptions",
							[{ field: "id", value: subscriptionId }],
							{
								usage_invoice_due_at: new Date(
									changedAt.getTime() + finalizationGraceMs,
								),
								usage_period_start: current.current_period_start,
								usage_period_end: changedAt,
							},
						);
					}
					await createSubscriptionPeriodInvoice(subscriptionId, null);
				}

				if (
					data.items &&
					!intervalChanged &&
					(current.status === SubscriptionStatus.ACTIVE ||
						current.status === SubscriptionStatus.PAST_DUE) &&
					data.proration_behavior &&
					data.proration_behavior !== ProrationBehavior.NONE
				) {
					const pendingProrationAdjustment = await applyItemsProration(
						current,
						{ items: existingItems, priceMap: existingPriceMap },
						{
							items: nextItems,
							priceMap: new Map(nextPrices.map((price) => [price.id, price])),
						},
						{
							prorationBehavior: data.proration_behavior,
							paymentMethodId: effectivePaymentMethodId ?? null,
							collectionMethod: effectiveCollectionMethod,
							daysUntilDue: updated.days_until_due,
						},
						updated,
					);
					if (pendingProrationAdjustment !== null) {
						updated.pending_proration_adjustment = pendingProrationAdjustment;
					}
				}

				const nextPriceOptions = await loadPriceCurrencyOptionsMap(
					findMany,
					nextPrices.map((p) => p.id),
				);
				return subscriptionResponse(
					updated,
					nextItems,
					nextPrices,
					runningMode,
					nextPriceOptions,
				);
			});
		},

		listSubscriptions: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: {
				customer_id?: string;
				status?: string | readonly string[];
			},
			order?: ListOrder,
		): Promise<AdapterList<SubscriptionListResponse>> => {
			const filters: Where[] = [];
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			filters.push(...matchAny("status", where?.status));
			const { rows: data, hasMore } = await cursorPage(
				"subscriptions",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
					order,
				},
			);

			if (data.length === 0) {
				return {
					object: "list",
					data: [],
					has_more: false,
				};
			}

			const subscriptionIds = data.map((s) => s.id);
			const allItems = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(allItems.map((i) => i.price_id))];
			const allPrices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof allItems>();
			for (const item of allItems) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			const priceOptions = await loadPriceCurrencyOptionsMap(
				findMany,
				priceIds,
			);
			const subscriptions = data.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(
					sub,
					subItems,
					allPrices,
					runningMode,
					priceOptions,
				);
			});

			return {
				object: "list",
				data: subscriptions,
				has_more: hasMore,
			};
		},

		findSubscriptionsByCustomer: async (customerId, status) => {
			const filters: Where[] = [{ field: "customer_id", value: customerId }];
			if (status) filters.push({ field: "status", value: status });

			const subscriptions = await findMany("subscriptions", filters);
			if (!subscriptions.length) return [];

			const subscriptionIds = subscriptions.map((s) => s.id);
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof items>();
			for (const item of items) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			const priceOptions = await loadPriceCurrencyOptionsMap(
				findMany,
				priceIds,
			);
			return subscriptions.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(
					sub,
					subItems,
					prices,
					runningMode,
					priceOptions,
				);
			});
		},

		findSubscriptionPeriodsByIds: async (subscriptionIds) => {
			if (subscriptionIds.length === 0) return [];
			const subscriptions = await findMany(
				"subscriptions",
				[{ field: "id", value: subscriptionIds, operator: "in" }],
				{ limit: subscriptionIds.length },
			);
			return subscriptions.map((subscription) => ({
				id: addPrefix("subscriptions", subscription.id),
				// SAFETY: subscriptions.status is constrained to SubscriptionStatus enum values.
				status: subscription.status as SubscriptionStatus,
				current_period_end: Math.floor(
					subscription.current_period_end.getTime() / 1000,
				),
				cancel_at_period_end: subscription.cancel_at_period_end,
			}));
		},

		findSubscriptionsByPaymentMethod: async (paymentMethodId, status) => {
			const filters: Where[] = [
				{ field: "payment_method_id", value: paymentMethodId },
			];
			if (status) filters.push({ field: "status", value: status });

			const subscriptions = await findMany("subscriptions", filters);
			if (!subscriptions.length) return [];

			const subscriptionIds = subscriptions.map((s) => s.id);
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof items>();
			for (const item of items) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			const priceOptions = await loadPriceCurrencyOptionsMap(
				findMany,
				priceIds,
			);
			return subscriptions.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(
					sub,
					subItems,
					prices,
					runningMode,
					priceOptions,
				);
			});
		},

		updateSubscriptionStatus: async (
			subscriptionId: string,
			data: {
				status: SubscriptionStatus;
				current_period_start?: number;
				current_period_end?: number;
				trial_start?: number | null;
				trial_end?: number | null;
				canceled_at?: number | null;
				cancel_at?: number | null;
				ended_at?: number | null;
				paused_at?: number | null;
				resumes_at?: number | null;
			},
			expectedPriorStatuses: SubscriptionStatus[],
		): Promise<SubscriptionResponse | null> => {
			const existing = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);

			if (!existing) {
				throw new Error("Subscription not found");
			}

			const updated = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: expectedPriorStatuses,
						operator: "in" as const,
					},
				],
				{
					status: data.status,
					...(data.current_period_start !== undefined && {
						current_period_start: new Date(data.current_period_start * 1000),
					}),
					...(data.current_period_end !== undefined && {
						current_period_end: new Date(data.current_period_end * 1000),
					}),
					...(data.trial_start !== undefined && {
						trial_start: data.trial_start
							? new Date(data.trial_start * 1000)
							: null,
					}),
					...(data.trial_end !== undefined && {
						trial_end: data.trial_end ? new Date(data.trial_end * 1000) : null,
					}),
					...(data.canceled_at !== undefined && {
						canceled_at: data.canceled_at
							? new Date(data.canceled_at * 1000)
							: null,
					}),
					...(data.cancel_at !== undefined && {
						cancel_at: data.cancel_at ? new Date(data.cancel_at * 1000) : null,
					}),
					...(data.ended_at !== undefined && {
						ended_at: data.ended_at ? new Date(data.ended_at * 1000) : null,
					}),
					...(data.paused_at !== undefined && {
						paused_at: data.paused_at ? new Date(data.paused_at * 1000) : null,
					}),
					...(data.resumes_at !== undefined && {
						resumes_at: data.resumes_at
							? new Date(data.resumes_at * 1000)
							: null,
					}),
				},
			);

			if (!updated) return null;

			const subscriptionItems = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(subscriptionItems.map((i) => i.price_id))];
			const allPrices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const priceMap = new Map(allPrices.map((p) => [p.id, p]));

			const prices = [...priceMap.values()];
			const priceOptions = await loadPriceCurrencyOptionsMap(
				findMany,
				priceIds,
			);

			return subscriptionResponse(
				updated,
				subscriptionItems,
				prices,
				runningMode,
				priceOptions,
			);
		},
	};
};
