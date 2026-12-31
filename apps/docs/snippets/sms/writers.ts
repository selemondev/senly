import type { SmsWriters } from "@senlys/core";

export const smsWriters = {
	invoicePaid(_data, { defaults }) {
		return defaults.text;
	},
	invoicePaymentFailed({ invoice }) {
		return `Acme couldn't collect payment for invoice ${invoice.number}. Check your payment method.`;
	},
	subscriptionTrialEnding(_data, { defaults }) {
		return defaults.text;
	},
} satisfies SmsWriters;
