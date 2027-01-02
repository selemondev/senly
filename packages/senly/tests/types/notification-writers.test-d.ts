import type {
	EmailData,
	EmailWriter,
	SmsData,
	SmsWriter,
	SenlyOptions,
	WriterName,
} from "@/core/index";
import { createSenly } from "@/core/init";
import { defineSenlyPlugin, retryUsageAlert } from "@/core/plugins";

declare const options: SenlyOptions;
declare function sendAlert(
	customerId: string,
	text: string,
	key: string,
	signal: AbortSignal,
): Promise<"accepted" | "not_sent">;

const channel = defineSenlyPlugin({
	id: "@acme/chat",
	async usageAlert({ customerId, text, idempotencyKey, signal }) {
		const status = await sendAlert(customerId, text, idempotencyKey, signal);
		if (status === "not_sent") throw retryUsageAlert(500);
	},
});
createSenly({ ...options, plugins: [channel] });
// @ts-expect-error Only Senly sends usage alerts through the sms channel.
defineSenlyPlugin({ id: "sms", usageAlert() {} });
// @ts-expect-error Only Senly sends usage alerts through the email channel.
defineSenlyPlugin({ id: "email", usageAlert() {} });

const invoicePaid: EmailWriter<"invoicePaid"> = (
	{ invoice, customer },
	{ defaults },
) => ({
	...defaults,
	subject: `${customer.id} paid ${invoice.number}`,
});
const legacy: EmailWriter<"invoice.paid"> = (data, { defaults }) => ({
	...defaults,
	subject: data.invoice_number,
});
const usage: SmsWriter<"usageAlertThresholdReached"> = ({
	meter,
	usage,
	limit,
}) =>
	limit === null ? null : `${meter.name}: ${usage} of ${limit} units used.`;
const singleThreshold: SmsData<"usageAlertThresholdReached"> = {
	customer: { id: "cus_1" },
	meter: { name: "Requests" },
	limit: 100,
	usage: 80,
	threshold: { type: "PERCENT", value: 80 },
	blocked: false,
};
void singleThreshold;
const sameInput = <Name extends WriterName>(
	data: EmailData<Name>,
): SmsData<Name> => data;
void sameInput;

createSenly({
	...options,
	emailWriters: {
		invoicePaid,
		"invoice.paid": legacy,
		usageAlertThresholdReached({ meter }, { defaults }) {
			return { ...defaults, subject: meter.name };
		},
	},
	smsWriters: {
		usageAlertThresholdReached: usage,
		async subscriptionTrialEnding({ subscription }, { defaults }) {
			return subscription.trialEnd ? defaults.text : null;
		},
		invoicePaid({ invoice }) {
			// @ts-expect-error This event carries a paid amount and no subscription trial date.
			void invoice.trialEnd;
			return invoice.number;
		},
	},
});
// @ts-expect-error A missing return must never send the default SMS.
const missing: SmsWriter<"invoicePaid"> = () => {};
void missing;
