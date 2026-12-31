import { formatMoney } from "@senly/shared";
import * as z from "zod";

import { usageAlertText } from "../notifications/usage-alert";
import {
	resolveWriter,
	type NotificationWriters,
	type WriterName,
	type WriterData,
} from "../notifications/writers";
import type { NotificationJobData } from "../types/queues.interface";

export type SmsType = WriterName;
export type SmsData<Name extends SmsType> = WriterData<Name, string | null>;
export interface SmsWriterContext {
	customerId: string;
	to: string;
	timeZone: string;
	defaults: { text: string };
}
export type SmsWriters<Name extends SmsType = SmsType> = Pick<
	NotificationWriters<SmsWriterContext, string | null, string | null>,
	Name
>;
export type SmsWriter<Name extends SmsType> = NonNullable<SmsWriters[Name]>;
export class SmsWriterOutputError extends Error {}

const date = (seconds: number, timeZone: string) =>
	new Intl.DateTimeFormat("en-KE", { timeZone, dateStyle: "medium" }).format(
		seconds * 1000,
	);

const defaults: Required<
	NotificationWriters<{ timeZone: string }, string, string | null>
> = {
	invoiceFinalized({ invoice }) {
		return `Invoice ${invoice.number} is ready. Amount due: ${formatMoney(invoice.amountDue)}.`;
	},
	invoiceReminder({ invoice, stage }, { timeZone }) {
		const due = stage === "overdue" ? "was due" : "is due";
		return `Invoice ${invoice.number} ${due} on ${date(invoice.dueDate, timeZone)}. Amount due: ${formatMoney(invoice.amountDue)}.`;
	},
	invoicePaid({ invoice }) {
		return `Payment received for invoice ${invoice.number}. Amount paid: ${formatMoney(invoice.amountPaid)}.`;
	},
	creditNoteIssued({ creditNote, invoice }) {
		return `Credit note ${creditNote.number} for ${formatMoney(creditNote.amount)} was issued for invoice ${invoice.number}.`;
	},
	invoicePaymentFailed({ invoice }) {
		return `Payment failed for invoice ${invoice.number}. Amount due: ${formatMoney(invoice.amountDue)}.`;
	},
	invoicePaymentRetryUpcoming({
		invoice,
		nextAttemptAt,
		timeZone,
		autoCharge,
	}) {
		if (!autoCharge)
			return `Invoice ${invoice.number} is unpaid. Amount due: ${formatMoney(invoice.amountDue)}.`;
		return `The next payment attempt for invoice ${invoice.number} is on ${date(nextAttemptAt, timeZone)}.`;
	},
	invoiceUpcoming({ invoice, subscription, timeZone }) {
		return `Your subscription renews on ${date(subscription.renewsAt, timeZone)}. Amount due: ${formatMoney(invoice.amountDue)}.`;
	},
	subscriptionTrialEnding({ subscription, timeZone }) {
		return `Your trial ends on ${date(subscription.trialEnd, timeZone)}.`;
	},
	subscriptionCancelScheduled({ subscription, timeZone }) {
		return `Your subscription ends on ${date(subscription.cancelAt, timeZone)}.`;
	},
	subscriptionCanceled() {
		return "Your subscription has been canceled.";
	},
	subscriptionUnpaid({ invoice }) {
		return `Your subscription has an unpaid invoice ${invoice.number} for ${formatMoney(invoice.amountDue)}.`;
	},
	benefitsReady() {
		return "Your benefits are ready in the customer portal.";
	},
	usageAlertThresholdReached: usageAlertText,
};

const nonBlank = z.string().refine((text) => text.trim().length > 0);
export async function writeSmsContent(
	writers: SmsWriters | undefined,
	job: NotificationJobData,
	timeZone: string,
): Promise<string | null> {
	const fallback = await resolveWriter(defaults, job, { timeZone });
	if (!fallback.matched)
		throw new SmsWriterOutputError("Missing default SMS writer.");
	const result = await resolveWriter(writers, job, {
		customerId: job.customer_id,
		to: job.to,
		timeZone,
		defaults: { text: fallback.value },
	});
	if (!result.matched) return fallback.value;
	if (result.value === null) return null;
	if (!nonBlank.safeParse(result.value).success)
		throw new SmsWriterOutputError(
			`The ${job.type} SMS writer must return nonempty text or null.`,
		);
	return result.value;
}
