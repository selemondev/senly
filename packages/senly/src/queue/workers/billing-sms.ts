import { InvoiceStatus, SubscriptionStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { BillingSms } from "@/core/sms/billing";
import {
	dunningPolicyOf,
	resolveInvoiceDunningState,
} from "@/core/subscriptions/dunning";
import { reminderIsCurrent } from "@/core/subscriptions/reminders";
import {
	dunningReminderAt,
	maxDunningAttempts,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";

import { openRenewal } from "./renewal-reminders";

export async function billingSmsDue(
	context: PaymentContext,
	job: BillingSms,
): Promise<boolean | Date> {
	const store = context.internalAdapter;
	const customer = await store.findCustomerById(stripPrefix(job.customer_id));
	if (!customer || customer.phone_number !== job.to) return false;
	const clock = customer.test_clock_id
		? await store.findTestClockById(customer.test_clock_id)
		: null;
	if (customer.test_clock_id && !clock) return false;
	const at = clock?.frozen_time ?? Math.floor(realClock.now().getTime() / 1000);
	if (job.expiresAt !== undefined && at >= job.expiresAt) return false;
	const { type, data } = job;
	switch (type) {
		case "invoice.paid":
		case "benefits.ready":
		case "credit_note.issued":
			return true;
		case "invoice.finalized":
		case "invoice.reminder":
		case "invoice.payment_failed": {
			const invoice = await store.findInvoiceById(data.invoice_id);
			if (
				!invoice ||
				invoice.customer_id !== job.customer_id ||
				invoice.currency !== data.currency ||
				invoice.amount_due !== data.amount_due
			)
				return false;
			if (type === "invoice.finalized" && invoice.amount_due === 0)
				return (
					invoice.status === InvoiceStatus.PAID ||
					invoice.status === InvoiceStatus.OPEN
				);
			if (invoice.status !== InvoiceStatus.OPEN || invoice.amount_due <= 0)
				return false;
			if (type === "invoice.reminder")
				return (
					invoice.auto_advance &&
					invoice.due_date === data.due_date &&
					invoice.amount_paid === data.amount_paid
				);
			if (type === "invoice.payment_failed")
				return (
					invoice.subscription_id === data.subscription_id &&
					at < data.episode_end
				);
			return true;
		}
		case "invoice.payment_retry_upcoming": {
			const invoice = await openRenewal(store, data.invoice_id);
			if (
				!invoice ||
				invoice.customer_id !== job.customer_id ||
				invoice.currency !== data.currency ||
				invoice.amount_due !== data.amount_due
			)
				return false;
			const state = await resolveInvoiceDunningState(
				store,
				invoice.id,
				dunningPolicyOf(context),
			);
			if (data.attempt > maxDunningAttempts(state.config)) return false;
			if (state.remindedAttempt !== data.attempt) {
				if (
					data.auto_charge ||
					state.remindedAttempt !== data.attempt + 1 ||
					!state.nextAt
				)
					return false;
				const nextReminder = dunningReminderAt({
					at: new Date(state.nextAt * 1000),
					startedAt: state.startedAt,
					lastFailureCode: state.lastFailureCode,
					zone: state.zone,
					config: state.config,
					invoiceId: invoice.id,
					currency: invoice.currency,
				});
				if (nextReminder?.getTime() !== data.next_attempt_at * 1000)
					return false;
			}
			if (
				data.auto_charge &&
				(!invoice.auto_advance ||
					data.next_attempt_at <= at ||
					state.nextAt !== data.next_attempt_at)
			)
				return false;
			if (clock) return true;
			const now = realClock.now();
			const next = snapToWindow(now, {
				zone: state.zone,
				invoiceId: stripPrefix(invoice.id),
				config: state.config,
			});
			return next > now ? next : true;
		}
		case "subscription.trial_ending":
		case "subscription.cancel_scheduled":
		case "subscription.canceled":
		case "subscription.unpaid":
		case "invoice.upcoming": {
			const sub = await store.findSubscriptionById(data.subscription_id);
			if (!sub || sub.customer_id !== job.customer_id) return false;
			if (type === "subscription.canceled")
				return sub.status === SubscriptionStatus.CANCELED;
			if (type === "subscription.cancel_scheduled")
				return (
					sub.status !== SubscriptionStatus.CANCELED &&
					sub.cancel_at_period_end &&
					(sub.cancel_at ?? sub.current_period_end) === data.cancel_at &&
					at < data.cancel_at
				);
			if (type === "subscription.unpaid")
				return sub.status === SubscriptionStatus.UNPAID;
			if (type === "subscription.trial_ending")
				return (
					at < data.trial_end && reminderIsCurrent("trial", sub, data.trial_end)
				);
			return (
				at < data.renews_at && reminderIsCurrent("renewal", sub, data.renews_at)
			);
		}
	}
}
