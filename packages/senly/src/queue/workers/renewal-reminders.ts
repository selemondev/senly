import { EmailDeliveryError } from "@senly/email";
import { InvoiceStatus, SubscriptionStatus } from "@senly/shared";

import { runWithAdapter, runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { REMINDER_HOOK } from "@/core/invoices/collection-recovery";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { IN_FLIGHT_PAYMENT_INTENT_STATUSES } from "@/core/invoices/void-invoice";
import { unrecoverableError } from "@/core/queue/bullmq";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import {
	dunningPolicyOf,
	invoicePaymentLink,
	resolveInvoiceDunningState,
} from "@/core/subscriptions/dunning";
import {
	dunningReminderAt,
	maxDunningAttempts,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import type {
	InternalAdapter,
	PaymentContext,
	PluginHookDeliveryRecord,
} from "@/core/types/context";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";

type RenewalReminder = Extract<
	EmailJobData,
	{ type: "invoice.payment_retry_upcoming" }
>;

export const RENEWAL_DELIVERY_WINDOW_MS = 24 * 60 * 60_000;

export const reminderOwner = (id: string, attempt: number) =>
	`!senly/reminder/${stripPrefix(id)}/${attempt}`;

export const openRenewal = async (store: InternalAdapter, id: string) => {
	const invoice = await store.findInvoiceById(id);
	if (
		!invoice?.subscription_id ||
		invoice.status !== InvoiceStatus.OPEN ||
		invoice.amount_due <= 0
	)
		return null;
	const subscription = await store.findSubscriptionById(
		invoice.subscription_id,
	);
	if (subscription?.status !== SubscriptionStatus.PAST_DUE) return null;
	const intents = await store.findPaymentIntentsByInvoice(invoice.id);
	return intents.some((intent) =>
		IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(intent.status),
	)
		? null
		: invoice;
};

export const reminderStillDue = async (
	store: InternalAdapter,
	reminder: RenewalReminder,
	current?: {
		remindedAttempt: number | null;
		reserved: boolean;
	},
) => {
	const { invoice_id, attempt, amount_due } = reminder.data;
	if (reminder.delivery_id && !current?.reserved) {
		const work = await store.findPendingHookDelivery(
			REMINDER_HOOK,
			reminderOwner(invoice_id, attempt),
		);
		if (work?.id !== reminder.delivery_id) return false;
		if (
			work.created_at &&
			realClock.now().getTime() -
				(work.handoff_at?.getTime() ??
					Math.max(
						work.created_at.getTime(),
						work.scheduled_for?.getTime() ?? 0,
					)) >=
				RENEWAL_DELIVERY_WINDOW_MS
		)
			throw unrecoverableError(
				"Renewal reminder delivery window expired. Check delivery before resending.",
			);
	}
	if (reminder.delivery_id) {
		const reminded = current
			? current.remindedAttempt
			: (await store.findInvoiceDunningState(stripPrefix(invoice_id)))
					?.dunning_reminded_attempt;
		if (reminded !== attempt) return false;
	}
	const customer = await store.findCustomerById(reminder.customer_id);
	if (customer?.email !== reminder.to) return false;
	const invoice = await openRenewal(store, invoice_id);
	return (
		invoice !== null &&
		invoice.amount_due === amount_due &&
		invoice.customer_id === reminder.customer_id
	);
};

const deliveryDecision = async (
	context: PaymentContext,
	store: InternalAdapter,
	reminder: RenewalReminder,
	invoice: NonNullable<Awaited<ReturnType<typeof openRenewal>>>,
	reserved: boolean,
): Promise<"send" | "skip" | Date> => {
	const { invoice_id, attempt } = reminder.data;
	const id = stripPrefix(invoice_id);
	const state = await resolveInvoiceDunningState(
		store,
		id,
		dunningPolicyOf(context),
	);
	const { config, zone, nextAt, cursor, remindedAttempt } = state;
	if (!config.emails.retryUpcoming || attempt > maxDunningAttempts(config))
		return "skip";
	let due: Date | undefined;
	if (cursor !== undefined && cursor < attempt && !invoice.test_clock_id) {
		if (cursor + 1 !== attempt || !nextAt) return "skip";
		const checkpoint = new Date(nextAt * 1000);
		due =
			dunningReminderAt({
				at: checkpoint,
				startedAt: state.startedAt,
				lastFailureCode: state.lastFailureCode,
				zone,
				config,
				invoiceId: id,
				currency: invoice.currency,
			}) ?? checkpoint;
	}

	if (
		!(await reminderStillDue(store, reminder, {
			reserved,
			remindedAttempt,
		}))
	)
		return "skip";
	if (invoice.test_clock_id) return "send";
	const at = realClock.now();
	if (due && due > at) return due;
	const opening = snapToWindow(at, { zone, invoiceId: id, config });
	return opening > at ? opening : "send";
};

export const dispatchRenewalReminder = async <T>(
	context: PaymentContext,
	store: InternalAdapter,
	reminder: RenewalReminder,
	prepare: () => Promise<() => Promise<T>>,
	defer: (at: Date) => Promise<never>,
	supportsIdempotency = false,
): Promise<T | undefined> => {
	const id = stripPrefix(reminder.data.invoice_id);
	const receipt = reminder.delivery_id;
	const reserve = !!receipt && !supportsIdempotency;
	const locked = <R>(fn: () => Promise<R>) =>
		runWithTransaction(
			context.adapter,
			async () => {
				await store.lockInvoiceWithOwners(id);
				return fn();
			},
			{ requireTransaction: true },
		);
	const invoice = await openRenewal(store, id);
	if (!invoice) {
		if (receipt) await store.completePluginHookDelivery(receipt);
		return;
	}
	if (receipt) {
		const decision = await locked(async () => {
			const due = await deliveryDecision(
				context,
				store,
				reminder,
				invoice,
				false,
			);
			if (due instanceof Date) {
				await store.deferRenewalEmail(receipt, due);
				return due;
			}
			if (due === "skip") return due;
			if (!(await store.reserveRenewalEmail(receipt, supportsIdempotency)))
				throw unrecoverableError(
					"Renewal email handoff could not be confirmed.",
				);
			return "send";
		});
		if (decision instanceof Date) return defer(decision);
		if (decision === "skip") {
			await store.completePluginHookDelivery(receipt);
			return;
		}
	}
	let delivery: Promise<T> | undefined;
	let decision: "send" | "skip" | Date = "send";
	try {
		const send = await prepare();
		decision = await locked(async () => {
			if (delivery) return "send";
			const due = await deliveryDecision(
				context,
				store,
				reminder,
				invoice,
				reserve,
			);
			if (due !== "send") return due;
			await runWithAdapter(context.adapter, () => {
				delivery = send();
				void delivery.catch(() => undefined);
			});
			return "send";
		});
	} catch (error) {
		if (!delivery) {
			if (reserve) await store.releaseRenewalEmail(receipt);
			throw error;
		}
		context.logger.warn(
			"Invoice lock transaction failed after renewal email handoff",
			{
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
			},
		);
	}
	if (decision instanceof Date) {
		if (reserve) await store.releaseRenewalEmail(receipt);
		return defer(decision);
	}
	let result: T | undefined;
	try {
		result = await delivery;
	} catch (error) {
		if (
			reserve &&
			error instanceof EmailDeliveryError &&
			!error.deliveryUnknown
		)
			await store.releaseRenewalEmail(
				receipt,
				error.retryable ? undefined : error.message,
			);
		throw error;
	}
	if (receipt) {
		try {
			await store.completePluginHookDelivery(receipt, reserve);
		} catch (error) {
			if (!reserve) throw error;
			await store.completePluginHookDelivery(receipt, true);
		}
	}
	return result;
};

export const queueRenewalReminder = async (
	context: PaymentContext,
	store: InternalAdapter,
	queues: InternalQueues,
	work: PluginHookDeliveryRecord,
) => {
	const [, , id, step] = work.plugin_id.split("/");
	const attempt = Number(step);
	if (
		!id ||
		!Number.isSafeInteger(attempt) ||
		attempt < 1 ||
		work.plugin_id !== reminderOwner(id, attempt) ||
		work.hook !== REMINDER_HOOK
	)
		throw new Error("Invalid renewal reminder receipt");
	const invoice = await openRenewal(store, id);
	if (!invoice) return store.completePluginHookDelivery(work.id);
	const state = await resolveInvoiceDunningState(
		store,
		id,
		dunningPolicyOf(context),
	);
	const { config, zone } = state;
	const maxAttempts = maxDunningAttempts(config);
	if (
		!config.emails.retryUpcoming ||
		!state.nextAt ||
		attempt > maxAttempts ||
		state.remindedAttempt !== attempt
	)
		return store.completePluginHookDelivery(work.id);
	const customer = await store.findCustomerById(invoice.customer_id);
	if (!customer?.email || !queues.email) return;
	const jobId = `email-retry-upcoming-${id}-${attempt}`;
	const previous = await queues.email.getJob?.(jobId);
	if (previous && (await previous.getState()) === "failed") {
		await previous.retry("failed", {
			resetAttemptsMade: true,
			resetAttemptsStarted: true,
		});
		return;
	}
	const at = now();
	const delay = invoice.test_clock_id
		? 0
		: snapToWindow(at, { zone, invoiceId: id, config }).getTime() -
			at.getTime();
	const link = await invoicePaymentLink(context, invoice.id);
	if (!link) throw new Error("Missing renewal payment link");
	await enqueueEmail(
		queues,
		{
			type: "invoice.payment_retry_upcoming",
			delivery_id: work.id,
			to: customer.email,
			customer_id: invoice.customer_id,
			data: {
				invoice_id: invoice.id,
				invoice_number: finalizedInvoiceNumber(invoice),
				amount_due: invoice.amount_due,
				currency: invoice.currency,
				payment_link: link,
				attempt,
				max_attempts: maxAttempts,
				next_attempt_at: state.nextAt,
				time_zone: zone,
				final_attempt:
					attempt === maxAttempts ||
					(!state.lastFailureCode && attempt + 1 === maxAttempts),
				auto_charge: false,
			},
		},
		{ jobId, delay },
	);
};
