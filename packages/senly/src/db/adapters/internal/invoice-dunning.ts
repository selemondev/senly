import {
	CollectionMethod,
	InvoiceStatus,
	SubscriptionStatus,
} from "@senly/shared";

import { currentClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	buildInvoiceResponsesWithLines,
	buildInvoiceResponseWithLines,
} from "@/core/db/adapters/internal/responses/billing";
import {
	hydrateReporting,
	hydrateReportingMap,
} from "@/core/db/adapters/internal/responses/reporting";
import { addPrefix } from "@/core/db/utils";
import {
	applyDunningOverride,
	dunningReminderAt,
	dunningReminderLeadMs,
	MAX_DUNNING_REMINDER_LEAD_HOURS,
	maxDunningAttempts,
	type ResolvedDunningConfig,
} from "@/core/subscriptions/retry-policy";
import type { InternalAdapter } from "@/core/types/context";
import type { DbInvoice } from "@/core/types/db/schema/db";

type InvoiceDunningMethodKeys =
	| "findInvoicesForRetry"
	| "findInvoicesForDunning"
	| "updateInvoicePaymentAttempt"
	| "recordInvoiceFailureCode"
	| "startInvoiceDunning"
	| "refundInvoiceDunningAttempt"
	| "claimInvoiceDunningReminder"
	| "findInvoiceDunningState"
	| "hasDunningOverrides"
	| "findInvoicesDueForDunningReminder";

export const createInvoiceDunningMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, InvoiceDunningMethodKeys> => {
	const {
		adapter,
		anyDunningOverride,
		findMany,
		findOne,
		subscriptionDunning,
		update,
		withoutPausedSubscriptions,
	} = ctx;
	const runningMode = ctx.options.runningPaymentMode;

	const hydrateInvoice = async (row: DbInvoice) =>
		buildInvoiceResponseWithLines(
			row,
			findMany,
			runningMode,
			await hydrateReporting(adapter, "invoice", row.id),
		);

	const hydrateInvoices = async (rows: readonly DbInvoice[]) =>
		buildInvoiceResponsesWithLines(
			rows,
			findMany,
			runningMode,
			await hydrateReportingMap(
				adapter,
				"invoice",
				rows.map((row) => row.id),
			),
		);

	return {
		findInvoicesForRetry: async (before) => {
			const results = await findMany("invoices", [
				{ field: "next_payment_attempt", value: before, operator: "lte" },
				{ field: "status", value: "OPEN" },
			]);
			return hydrateInvoices(results);
		},

		findInvoicesForDunning: async (before, limit) => {
			const now = currentClock().now();
			const collectable: DbInvoice[] = [];
			for (let offset = 0; collectable.length < limit; offset += limit) {
				const page = await findMany(
					"invoices",
					[
						{ field: "due_date", value: before, operator: "lte" },
						{ field: "status", value: "OPEN" },
						{
							field: "collection_method",
							value: CollectionMethod.SEND_INVOICE,
						},
						{ field: "test_clock_id", value: null },
						{ field: "auto_advance", value: true },
						{ field: "attempt_count", value: 0, connector: "OR" },
						{
							field: "next_payment_attempt",
							value: now,
							operator: "lte",
							connector: "OR",
						},
					],
					{
						limit,
						offset,
						sortBy: { field: "due_date", direction: "asc" },
					},
				);
				for (const invoice of await withoutPausedSubscriptions(page)) {
					if (!collectable.some((kept) => kept.id === invoice.id)) {
						collectable.push(invoice);
					}
				}
				if (page.length < limit) break;
			}
			return hydrateInvoices(collectable.slice(0, limit));
		},

		updateInvoicePaymentAttempt: async (
			invoiceId: string,
			data: {
				attempt_count: number;
				next_payment_attempt?: number | null;
			},
		) => {
			const result = await update(
				"invoices",
				[{ field: "id", value: invoiceId }],
				{
					attempt_count: data.attempt_count,
					next_payment_attempt: data.next_payment_attempt
						? new Date(data.next_payment_attempt * 1000)
						: null,
				},
			);
			if (!result) throw new Error(`Invoice ${invoiceId} not found`);
			return hydrateInvoice(result);
		},

		recordInvoiceFailureCode: async (invoiceId: string, code: string) => {
			await update("invoices", [{ field: "id", value: invoiceId }], {
				last_failure_code: code.slice(0, 100),
			});
		},

		startInvoiceDunning: async (invoiceId: string, startedAt: Date) => {
			await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "dunning_started_at", value: null },
				],
				{ dunning_started_at: startedAt },
			);
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			return result?.dunning_started_at ?? null;
		},

		refundInvoiceDunningAttempt: async (
			invoiceId: string,
			expectedAttemptCount: number,
			nextPaymentAttempt: Date | null,
		) => {
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "attempt_count", value: expectedAttemptCount },
				],
				{
					attempt_count: expectedAttemptCount - 1,
					next_payment_attempt: nextPaymentAttempt,
				},
			);
			if (!result) return null;
			return hydrateInvoice(result);
		},

		claimInvoiceDunningReminder: async (invoiceId: string, attempt: number) => {
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "dunning_reminded_attempt", value: null, connector: "OR" },
					{
						field: "dunning_reminded_attempt",
						value: attempt,
						operator: "ne",
						connector: "OR",
					},
				],
				{ dunning_reminded_attempt: attempt },
			);
			if (!result) return null;
			return hydrateInvoice(result);
		},

		findInvoiceDunningState: async (invoiceId: string) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return null;
			const subscription = invoice.subscription_id
				? await findOne("subscriptions", [
						{ field: "id", value: invoice.subscription_id },
					])
				: null;
			const customer = subscription
				? null
				: await findOne("customers", [
						{ field: "id", value: invoice.customer_id },
					]);
			return {
				dunning_started_at: invoice.dunning_started_at,
				last_failure_code: invoice.last_failure_code,
				attempt_count: invoice.attempt_count,
				next_payment_attempt: invoice.next_payment_attempt,
				dunning_reminded_attempt: invoice.dunning_reminded_attempt,
				billing_time_zone:
					subscription?.billing_time_zone ?? customer?.time_zone ?? null,
				dunning: subscription
					? await subscriptionDunning(subscription.id, subscription.dunning)
					: null,
			};
		},

		hasDunningOverrides: anyDunningOverride,

		findInvoicesDueForDunningReminder: async (
			config: ResolvedDunningConfig,
			limit: number,
		) => {
			const now = currentClock().now();
			const overridden = await anyDunningOverride();
			const before = new Date(
				now.getTime() +
					(overridden
						? MAX_DUNNING_REMINDER_LEAD_HOURS * 60 * 60_000
						: dunningReminderLeadMs(config)),
			);
			const due: {
				subscription_id: string;
				invoice_id: string;
				attempt: number;
				next_payment_attempt: Date;
				remind_at: Date;
			}[] = [];
			for (let offset = 0; due.length < limit; offset += limit) {
				const page = await findMany(
					"invoices",
					[
						{ field: "status", value: InvoiceStatus.OPEN },
						{ field: "due_date", value: null },
						{ field: "test_clock_id", value: null },
						{ field: "subscription_id", value: null, operator: "ne" },
						{ field: "amount_due", value: 0, operator: "gt" },
						...(overridden
							? []
							: [
									{
										field: "attempt_count",
										value: maxDunningAttempts(config),
										operator: "lt" as const,
									},
								]),
						{ field: "next_payment_attempt", value: now, operator: "gt" },
						{ field: "next_payment_attempt", value: before, operator: "lte" },
					],
					{
						limit,
						offset,
						sortBy: { field: "next_payment_attempt", direction: "asc" },
					},
				);
				const subscriptionIds = [
					...new Set(
						page.flatMap((invoice) =>
							invoice.subscription_id ? [invoice.subscription_id] : [],
						),
					),
				];
				const pastDue = new Map(
					subscriptionIds.length
						? (
								await findMany("subscriptions", [
									{ field: "id", value: subscriptionIds, operator: "in" },
									{ field: "status", value: SubscriptionStatus.PAST_DUE },
									{ field: "test_clock_id", value: null },
								])
							).map((subscription) => [subscription.id, subscription] as const)
						: [],
				);
				for (const invoice of page) {
					if (due.length >= limit) break;
					const subscription = invoice.subscription_id
						? pastDue.get(invoice.subscription_id)
						: undefined;
					if (
						!subscription ||
						!invoice.next_payment_attempt ||
						invoice.dunning_reminded_attempt === invoice.attempt_count + 1
					) {
						continue;
					}
					const invoiceConfig = overridden
						? applyDunningOverride(
								config,
								await subscriptionDunning(
									subscription.id,
									subscription.dunning,
								),
							)
						: config;
					const remindAt = dunningReminderAt({
						at: invoice.next_payment_attempt,
						invoiceId: invoice.id,
						currency: invoice.currency,
						zone: subscription.billing_time_zone,
						config: invoiceConfig,
						startedAt: invoice.dunning_started_at,
						lastFailureCode: invoice.last_failure_code,
					});
					if (
						!remindAt ||
						remindAt.getTime() > now.getTime() ||
						invoice.attempt_count >= maxDunningAttempts(invoiceConfig)
					) {
						continue;
					}
					due.push({
						subscription_id: addPrefix("subscriptions", subscription.id),
						invoice_id: addPrefix("invoices", invoice.id),
						attempt: invoice.attempt_count + 1,
						next_payment_attempt: invoice.next_payment_attempt,
						remind_at: remindAt,
					});
				}
				if (page.length < limit) break;
			}
			return due;
		},
	};
};
