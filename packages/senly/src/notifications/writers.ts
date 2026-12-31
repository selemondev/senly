import { type Currency, type Money, money } from "@senly/shared";

import { PUBLISHED_CURRENCY } from "@/core/schemas";
import type { NotificationJobData } from "@/core/types/queues.interface";

export const billingWriterNames = {
	"invoice.finalized": "invoiceFinalized",
	"invoice.reminder": "invoiceReminder",
	"invoice.paid": "invoicePaid",
	"credit_note.issued": "creditNoteIssued",
	"invoice.payment_failed": "invoicePaymentFailed",
	"invoice.payment_retry_upcoming": "invoicePaymentRetryUpcoming",
	"invoice.upcoming": "invoiceUpcoming",
	"subscription.trial_ending": "subscriptionTrialEnding",
	"subscription.cancel_scheduled": "subscriptionCancelScheduled",
	"subscription.canceled": "subscriptionCanceled",
	"subscription.unpaid": "subscriptionUnpaid",
	"benefits.ready": "benefitsReady",
} as const satisfies Record<
	Exclude<NotificationJobData["type"], "usage_alert.threshold_reached">,
	string
>;

const writerMoney = (
	amount: number,
	currency: Currency = PUBLISHED_CURRENCY,
): Money<Currency> => money(amount, currency);

const invoiceDue = (
	data: Extract<
		NotificationJobData["data"],
		{ invoice_id: string; amount_due: number }
	>,
) => ({
	id: data.invoice_id,
	number: data.invoice_number,
	amountDue: writerMoney(data.amount_due, data.currency),
});

const method = <Name extends string, Fields>(
	name: Name,
	fields: () => Fields,
) => ({ name, fields });

const selectWriter = <Id extends string | null>({
	type,
	data,
}: NotificationJobData<Id>) => {
	switch (type) {
		case "invoice.finalized":
			return method(billingWriterNames[type], () => ({
				invoice: {
					...invoiceDue(data),
					paymentLink: data.payment_link,
					dueDate: data.due_date,
				},
			}));
		case "invoice.reminder":
			return method(billingWriterNames[type], () => ({
				invoice: {
					...invoiceDue(data),
					amountPaid: writerMoney(data.amount_paid, data.currency),
					paymentLink: data.payment_link,
					dueDate: data.due_date,
				},
				stage: data.stage,
			}));
		case "invoice.paid":
			return method(billingWriterNames[type], () => ({
				invoice: {
					id: data.invoice_id,
					number: data.invoice_number,
					amountPaid: writerMoney(data.amount_paid, data.currency),
					receiptLink: data.receipt_link,
					paymentLines: data.payment_lines,
				},
			}));
		case "credit_note.issued":
			return method(billingWriterNames[type], () => ({
				creditNote: {
					id: data.credit_note_id,
					number: data.credit_note_number,
					amount: writerMoney(data.amount, data.currency),
					reason: data.reason,
					pdfLink: data.pdf_link,
				},
				invoice: { number: data.invoice_number },
			}));
		case "invoice.payment_failed":
			return method(billingWriterNames[type], () => ({
				invoice: {
					...invoiceDue(data),
					paymentLink: data.payment_link,
				},
				subscription: { id: data.subscription_id },
				attempt: data.attempt,
				maxAttempts: data.max_attempts,
				errorCode: data.error_code,
				retryClass: data.retry_class,
				nextAttemptAt: data.next_attempt_at,
				episodeEnd: data.episode_end,
				timeZone: data.time_zone,
			}));
		case "invoice.payment_retry_upcoming":
			return method(billingWriterNames[type], () => ({
				invoice: {
					...invoiceDue(data),
					paymentLink: data.payment_link,
				},
				attempt: data.attempt,
				maxAttempts: data.max_attempts,
				nextAttemptAt: data.next_attempt_at,
				timeZone: data.time_zone,
				finalAttempt: data.final_attempt,
				autoCharge: data.auto_charge,
			}));
		case "subscription.unpaid":
			return method(billingWriterNames[type], () => ({
				subscription: { id: data.subscription_id },
				invoice: {
					...invoiceDue(data),
					paymentLink: data.payment_link,
				},
				maxAttempts: data.max_attempts,
			}));
		case "invoice.upcoming":
			return method(billingWriterNames[type], () => ({
				invoice: {
					amountDue: writerMoney(data.amount_due, data.currency),
				},
				subscription: { id: data.subscription_id, renewsAt: data.renews_at },
				timeZone: data.time_zone,
			}));
		case "subscription.trial_ending":
			return method(billingWriterNames[type], () => ({
				subscription: {
					id: data.subscription_id,
					trialEnd: data.trial_end,
					cancelsAtEnd: data.cancels_at_end,
					amountDue:
						data.amount_due === undefined
							? undefined
							: writerMoney(data.amount_due, data.currency),
				},
				timeZone: data.time_zone,
			}));
		case "subscription.cancel_scheduled":
			return method(billingWriterNames[type], () => ({
				subscription: {
					id: data.subscription_id,
					cancelAt: data.cancel_at,
					reason: data.reason,
				},
				timeZone: data.time_zone,
			}));
		case "subscription.canceled":
			return method(billingWriterNames[type], () => ({
				subscription: { id: data.subscription_id, reason: data.reason },
			}));
		case "benefits.ready":
			return method(billingWriterNames[type], () => ({
				portalLink: data.portal_link,
			}));
		case "usage_alert.threshold_reached":
			return method("usageAlertThresholdReached", () => ({
				meter: { name: data.meter_name ?? "Metered usage" },
				usage: data.usage,
				limit: data.limit,
				threshold: data.threshold,
				...(data.multiple_thresholds && { multipleThresholds: true }),
				blocked: data.blocked,
			}));
		default: {
			const unknown: never = type;
			throw new Error(`Unknown notification type: ${unknown}`);
		}
	}
};

type Fields<Id extends string | null = string> = {
	[Method in ReturnType<typeof selectWriter<Id>> as Method["name"]]: ReturnType<
		Method["fields"]
	>;
};

export type WriterName = keyof Fields;

export type WriterData<
	Name extends WriterName,
	Id extends string | null = string,
> = Fields<Id>[Name] & {
	customer: { id: string };
};

export type NotificationWriters<
	Context,
	Output,
	Id extends string | null = string,
> = {
	[Name in WriterName]?: (
		data: WriterData<Name, Id>,
		context: Context,
	) => Output | Promise<Output>;
};

type WriterResult<Output> =
	| { matched: false }
	| { matched: true; value: Output };

export const resolveWriter = async <
	Context,
	Output,
	Id extends string | null = string,
>(
	writers: NotificationWriters<Context, Output, Id> | undefined,
	job: NotificationJobData<Id>,
	context: Context,
): Promise<WriterResult<Output>> => {
	if (!writers) return { matched: false };
	const apply = async <Name extends WriterName>({
		name,
		fields,
	}: {
		name: Name;
		fields: () => Fields<Id>[Name];
	}): Promise<WriterResult<Output>> => {
		const writer = writers[name];
		if (!writer) return { matched: false };
		const data = { ...fields(), customer: { id: job.customer_id } };
		return { matched: true, value: await writer(data, context) };
	};
	return apply(selectWriter<Id>(job));
};
