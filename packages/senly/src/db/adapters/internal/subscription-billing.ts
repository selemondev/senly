import {
	InvoiceStatus,
	PaymentIntentStatus,
	SubscriptionStatus,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import type { InvoicePricingLine } from "@/core/db/adapters/internal/adapter-types";
import {
	invoiceLineTaxSubject,
	priceInvoiceLines,
} from "@/core/db/adapters/internal/invoice-pricing";
import { latestAttemptsOf } from "@/core/db/adapters/internal/payment-attempts";
import {
	buildInvoiceResponsesWithLines,
	loadPriceCurrencyOptionsMap,
	paymentIntentResponse,
	subscriptionResponse,
} from "@/core/db/adapters/internal/responses/billing";
import { hydrateReportingMap } from "@/core/db/adapters/internal/responses/reporting";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { RENEWING_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/billing-period";
import {
	applyDunningOverride,
	DEFAULT_DUNNING_CONFIG,
	maxDunningAttempts,
} from "@/core/subscriptions/retry-policy";
import type { InternalAdapter } from "@/core/types/context";
import type {
	DbInvoice,
	DbPrice,
	DbSubscription,
} from "@/core/types/db/schema/db";

type SubscriptionBillingMethodKeys =
	| "createRenewalInvoice"
	| "findThresholdBilledSubscriptionIds"
	| "findDraftThresholdInvoiceIds"
	| "createThresholdInvoice"
	| "createFinalSubscriptionInvoice"
	| "createDeferredUsageInvoice"
	| "findSubscriptionUsageInvoiceDue"
	| "findSubscriptionsDueForUsageInvoice"
	| "findSubscriptionRenewalDueAt"
	| "findSubscriptionsDueForFinalInvoice"
	| "findSubscriptionsDueForRenewal"
	| "estimateSubscriptionRenewalAmount"
	| "findSubscriptionsWithExpiringTrials"
	| "findSubscriptionsDueForDunning"
	| "findPausedSubscriptionsToResume"
	| "findIncompleteSubscriptionsToExpire"
	| "findPendingSubscriptionInvoices"
	| "findHeldSubscriptionCollection"
	| "findSubscriptionDunning"
	| "findPaymentIntentsBySubscription"
	| "sumUsageBySubscriptionItem";

export const createSubscriptionBillingMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, SubscriptionBillingMethodKeys> => {
	const {
		adapter,
		afterSweepCursor,
		anyDunningOverride,
		billedUsageEnd,
		billingThresholds,
		createSubscriptionPeriodInvoice,
		findAll,
		findMany,
		findOne,
		invoiceLineTax,
		licensedLineAmount,
		productTaxRates,
		renewalDueAt,
		resolveInvoiceDiscounts,
		subscriptionDunning,
		subscriptionsBillingUsage,
		subscriptionsDunning,
		sweepPageSize,
		update,
	} = ctx;
	const runningMode = ctx.options.runningPaymentMode;

	return {
		createRenewalInvoice: async (
			subscriptionId: string,
			usagePeriod?: { start: Date; end: Date; creditCutoff?: Date } | null,
		) =>
			(await createSubscriptionPeriodInvoice(subscriptionId, usagePeriod))
				.invoice,

		findThresholdBilledSubscriptionIds: (customerId: string) =>
			billingThresholds.billedSubscriptionIds(customerId),

		findDraftThresholdInvoiceIds: (subscriptionId: string) =>
			billingThresholds.draftThresholdInvoiceIds(subscriptionId),

		createThresholdInvoice: async (subscriptionId: string) =>
			runWithTransaction(
				adapter,
				async () => {
					const [subscription] = await findMany(
						"subscriptions",
						[{ field: "id", value: subscriptionId }],
						{ limit: 1, lock: "update" },
					);
					if (
						!subscription ||
						!RENEWING_SUBSCRIPTION_STATUSES.includes(subscription.status)
					) {
						return null;
					}
					const amountGte =
						await billingThresholds.subscriptionThreshold(subscription);
					if (!amountGte) return null;
					const cutoff = new Date(
						Math.min(
							now().getTime() + 1,
							subscription.current_period_end.getTime(),
						),
					);
					if (cutoff <= subscription.current_period_start) return null;
					return (
						await createSubscriptionPeriodInvoice(
							subscriptionId,
							undefined,
							undefined,
							undefined,
							undefined,
							{ cutoff, amountGte },
						)
					).invoice;
				},
				{ requireTransaction: true },
			),

		createFinalSubscriptionInvoice: async (
			subscriptionId: string,
			writer?: { apiVersion: string; requestId?: string | null },
		) => {
			const claimed = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{ field: "status", value: SubscriptionStatus.CANCELED },
					{ field: "final_invoice_due_at", value: now(), operator: "lte" },
				],
				{ final_invoice_due_at: null },
			);
			if (!claimed?.ended_at) return null;
			return createSubscriptionPeriodInvoice(
				subscriptionId,
				undefined,
				{
					endedAt: claimed.ended_at,
					usageEnd: billedUsageEnd(claimed) ?? claimed.ended_at,
				},
				writer,
			);
		},

		createDeferredUsageInvoice: async (
			subscriptionId: string,
			writer?: { apiVersion: string; requestId?: string | null },
		) => {
			const pending = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (
				!pending?.usage_invoice_due_at ||
				!pending.usage_period_start ||
				!pending.usage_period_end ||
				pending.usage_invoice_due_at > now()
			) {
				return null;
			}
			const claimed = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "usage_invoice_due_at",
						value: pending.usage_invoice_due_at,
					},
				],
				{
					usage_invoice_due_at: null,
					usage_period_start: null,
					usage_period_end: null,
				},
			);
			if (!claimed) return null;
			return (
				await createSubscriptionPeriodInvoice(
					subscriptionId,
					undefined,
					undefined,
					writer,
					{ start: pending.usage_period_start, end: pending.usage_period_end },
				)
			).invoice;
		},

		findSubscriptionUsageInvoiceDue: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			return subscription?.usage_invoice_due_at && subscription.usage_period_end
				? {
						due_at: subscription.usage_invoice_due_at,
						period_end: subscription.usage_period_end,
					}
				: null;
		},

		findSubscriptionsDueForUsageInvoice: async (before, page) =>
			(
				await findMany(
					"subscriptions",
					[
						{ field: "usage_invoice_due_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(page?.after),
					],
					{
						limit: sweepPageSize(page),
						sortBy: { field: "id", direction: "asc" },
					},
				)
			).flatMap((subscription) =>
				subscription.usage_period_end
					? [
							{
								id: addPrefix("subscriptions", subscription.id),
								current_period_end: Math.floor(
									subscription.usage_period_end.getTime() / 1000,
								),
							},
						]
					: [],
			),

		findSubscriptionRenewalDueAt: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) return null;
			if (
				subscription.status === SubscriptionStatus.CANCELED &&
				!subscription.final_invoice_due_at
			) {
				return null;
			}
			return renewalDueAt(
				subscription,
				await subscriptionsBillingUsage([subscription]),
			);
		},

		findSubscriptionsDueForFinalInvoice: async (before, page) =>
			(
				await findMany(
					"subscriptions",
					[
						{ field: "final_invoice_due_at", value: before, operator: "lte" },
						{ field: "status", value: SubscriptionStatus.CANCELED },
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(page?.after),
					],
					{
						limit: sweepPageSize(page),
						sortBy: { field: "id", direction: "asc" },
					},
				)
			).map((subscription) => ({
				id: addPrefix("subscriptions", subscription.id),
				current_period_end: Math.floor(
					subscription.current_period_end.getTime() / 1000,
				),
			})),

		findSubscriptionsDueForRenewal: async (before, page) => {
			const limit = sweepPageSize(page);
			const subscriptions: DbSubscription[] = [];
			let after = page?.after;
			for (;;) {
				const ended = await findMany(
					"subscriptions",
					[
						{ field: "current_period_end", value: before, operator: "lte" },
						{
							field: "status",
							value: RENEWING_SUBSCRIPTION_STATUSES,
							operator: "in",
						},
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(after),
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				const billingUsage = await subscriptionsBillingUsage(ended);
				for (const subscription of ended) {
					if (subscriptions.length === limit) break;
					if (renewalDueAt(subscription, billingUsage) <= before) {
						subscriptions.push(subscription);
					}
				}
				after = ended.at(-1)?.id;
				if (subscriptions.length === limit || ended.length < limit || !after) {
					break;
				}
			}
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

		estimateSubscriptionRenewalAmount: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) {
				throw new Error(`Subscription ${subscriptionId} not found`);
			}
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscription.id },
				{ field: "ended_at", value: null },
			]);
			const priceIds = [...new Set(items.map((item) => item.price_id))];
			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", value: priceIds, operator: "in" },
					])
				: [];
			const priceById = new Map(prices.map((price) => [price.id, price]));
			const taxRates = await productTaxRates(prices);
			const linePrices: (DbPrice | undefined)[] = [];
			const lines: InvoicePricingLine[] = [];
			for (const item of items) {
				const price = priceById.get(item.price_id);
				if (!price || price.type === "METERED") continue;
				linePrices.push(price);
				lines.push({
					amount: (
						await licensedLineAmount(
							price,
							item.quantity,
							subscription.currency,
						)
					).amount,
					taxRate: taxRates.get(price.product_id) ?? 0,
					taxBehavior: price.tax_behavior,
					discountable: true,
					taxSubject: {
						...invoiceLineTaxSubject(price),
						currency: subscription.currency,
					},
				});
			}
			const discount = await resolveInvoiceDiscounts(
				subscription,
				subscription.current_period_end,
				lines,
				linePrices,
			);
			const pricing = priceInvoiceLines(
				discount?.lines ?? lines,
				0,
				invoiceLineTax(subscription.customer_id),
			);
			return Math.max(
				0,
				pricing.total +
					subscription.pending_proration_adjustment +
					subscription.pending_proration_tax,
			);
		},

		findSubscriptionsWithExpiringTrials: async (before, page) => {
			const subscriptions = await findMany(
				"subscriptions",
				[
					{ field: "trial_end", value: before, operator: "lte" },
					{ field: "status", value: "TRIALING" },
					{ field: "test_clock_id", value: null },
					...afterSweepCursor(page?.after),
				],
				{
					limit: sweepPageSize(page),
					sortBy: { field: "id", direction: "asc" },
				},
			);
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

		findSubscriptionsDueForDunning: async (
			limit,
			config = DEFAULT_DUNNING_CONFIG,
		) => {
			if (limit <= 0) return [];
			const candidates = [];
			const upcoming = [];
			const at = now();
			const pageSize = sweepPageSize(undefined);
			const overridden = await anyDunningOverride();
			let after: string | undefined;
			while (candidates.length < limit) {
				const subscriptions = await findMany(
					"subscriptions",
					[
						{ field: "status", value: SubscriptionStatus.PAST_DUE },
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(after),
					],
					{ limit: pageSize, sortBy: { field: "id", direction: "asc" } },
				);
				if (subscriptions.length === 0) break;
				const invoices = await findAll("invoices", [
					{
						field: "subscription_id",
						value: subscriptions.map((row) => row.id),
						operator: "in",
					},
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "due_date", value: null },
					{ field: "amount_due", value: 0, operator: "gt" },
				]);
				const oldest = new Map<string, DbInvoice>();
				for (const invoice of invoices) {
					if (!invoice.subscription_id) continue;
					const previous = oldest.get(invoice.subscription_id);
					if (!previous || invoice.created_at < previous.created_at) {
						oldest.set(invoice.subscription_id, invoice);
					}
				}
				const overrides = overridden
					? await subscriptionsDunning(subscriptions)
					: null;
				for (const subscription of subscriptions) {
					if (candidates.length >= limit) break;
					const invoice = oldest.get(subscription.id);
					if (!invoice) continue;
					const dunning = overrides?.get(subscription.id) ?? null;
					const policy = applyDunningOverride(config, dunning);
					if (
						policy.endAction === "PAST_DUE" &&
						invoice.next_payment_attempt === null &&
						invoice.attempt_count >= maxDunningAttempts(policy)
					)
						continue;
					const candidate = {
						subscription_id: addPrefix("subscriptions", subscription.id),
						invoice_id: addPrefix("invoices", invoice.id),
						attempt_count: invoice.attempt_count,
						next_payment_attempt: invoice.next_payment_attempt,
						dunning,
					};
					if (
						invoice.next_payment_attempt &&
						invoice.next_payment_attempt > at
					) {
						if (upcoming.length < limit) upcoming.push(candidate);
					} else {
						candidates.push(candidate);
					}
				}
				if (subscriptions.length < pageSize) break;
				after = subscriptions.at(-1)?.id;
			}
			return candidates.concat(upcoming.slice(0, limit - candidates.length));
		},

		findPausedSubscriptionsToResume: async (before) => {
			const subscriptions = await findMany("subscriptions", [
				{ field: "resumes_at", value: before, operator: "lte" },
				{ field: "status", value: "PAUSED" },
				{ field: "test_clock_id", value: null },
			]);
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

		findIncompleteSubscriptionsToExpire: async (startedBefore, limit) => {
			const due: string[] = [];
			let lastId: string | undefined;
			while (due.length < limit) {
				const page = await findMany(
					"subscriptions",
					[
						{ field: "status", value: SubscriptionStatus.INCOMPLETE },
						{
							field: "current_period_start",
							value: startedBefore,
							operator: "lte",
						},
						{ field: "test_clock_id", value: null },
						...(lastId
							? [{ field: "id", value: lastId, operator: "gt" as const }]
							: []),
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				lastId = page[page.length - 1]?.id;
				if (!lastId) break;

				const openInvoices = await findAll("invoices", [
					{
						field: "subscription_id",
						value: page.map((subscription) => subscription.id),
						operator: "in",
					},
					{
						field: "status",
						value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
						operator: "in",
					},
				]);
				const paying = openInvoices.length
					? await findAll("payment_intents", [
							{
								field: "invoice_id",
								value: openInvoices.map((invoice) => invoice.id),
								operator: "in",
							},
							{
								field: "status",
								value: [
									PaymentIntentStatus.PROCESSING,
									PaymentIntentStatus.REQUIRES_ACTION,
								],
								operator: "in",
							},
						])
					: [];
				const payingInvoices = new Set(
					paying.map((intent) => intent.invoice_id),
				);
				const waiting = new Set(
					openInvoices
						.filter((invoice) => payingInvoices.has(invoice.id))
						.map((invoice) => invoice.subscription_id),
				);
				for (const subscription of page) {
					if (due.length === limit) break;
					if (waiting.has(subscription.id)) continue;
					due.push(addPrefix("subscriptions", subscription.id));
				}
				if (page.length < limit) break;
			}
			return due;
		},

		findPendingSubscriptionInvoices: async (subscriptionId) => {
			const invoices = await findMany(
				"invoices",
				[
					{ field: "subscription_id", value: subscriptionId },
					{
						field: "status",
						value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
						operator: "in",
					},
				],
				{ sortBy: { field: "created_at", direction: "asc" } },
			);
			return buildInvoiceResponsesWithLines(
				invoices,
				findMany,
				runningMode,
				await hydrateReportingMap(
					adapter,
					"invoice",
					invoices.map((row) => row.id),
				),
			);
		},

		findHeldSubscriptionCollection: async (subscriptionId, before) => {
			const invoices = await findAll("invoices", [
				{ field: "subscription_id", value: subscriptionId },
				{
					field: "status",
					value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
					operator: "in",
				},
			]);
			const dueDrafts = invoices.filter(
				(invoice) =>
					invoice.status === InvoiceStatus.DRAFT &&
					invoice.auto_advance &&
					[invoice.next_payment_attempt, invoice.period_end].some(
						(at) => at !== null && at.getTime() <= before.getTime(),
					),
			);
			const openCharges = invoices.filter(
				(invoice) =>
					invoice.status === InvoiceStatus.OPEN &&
					invoice.due_date === null &&
					invoice.amount_due > 0,
			);
			const reportingMap = await hydrateReportingMap(
				adapter,
				"invoice",
				invoices.map((row) => row.id),
			);
			return {
				due_drafts: await buildInvoiceResponsesWithLines(
					dueDrafts,
					findMany,
					runningMode,
					reportingMap,
				),
				open_charges: await buildInvoiceResponsesWithLines(
					openCharges,
					findMany,
					runningMode,
					reportingMap,
				),
			};
		},

		findSubscriptionDunning: async (subscriptionId: string) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: stripPrefix(subscriptionId) },
			]);
			return subscription
				? subscriptionDunning(subscription.id, subscription.dunning)
				: null;
		},

		findPaymentIntentsBySubscription: async (subscriptionId) => {
			const results = await findMany("payment_intents", [
				{ field: "subscription_id", value: subscriptionId },
			]);
			const [latest, reportingMap] = await Promise.all([
				latestAttemptsOf(findMany, results),
				hydrateReportingMap(
					adapter,
					"payment_intent",
					results.map((row) => row.id),
				),
			]);
			return results.map((row) =>
				paymentIntentResponse(
					row,
					latest.get(addPrefix("payment_intents", row.id)),
					runningMode,
					reportingMap.get(row.id) ?? null,
					ctx.options.paymentErrorRegistry?.(),
				),
			);
		},

		sumUsageBySubscriptionItem: async (
			subscriptionItemId,
			startDate,
			endDate,
		) => {
			const records = await findAll("usage_records", [
				{ field: "subscription_item_id", value: subscriptionItemId },
				{ field: "canceled_at", value: null },
				{ field: "recorded_at", value: startDate, operator: "gte" },
				{ field: "recorded_at", value: endDate, operator: "lte" },
			]);
			return records.reduce((sum: number, r) => sum + r.quantity, 0);
		},
	};
};
