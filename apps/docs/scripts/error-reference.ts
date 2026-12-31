import type { PaymentErrorDefinition } from "../../../packages/errors/src/payment-error-definitions";
import { paymentErrorDefinitionFor } from "../../../packages/errors/src/payment-errors";
import { SERVED_PAYMENT_ERROR_CODES } from "../../../packages/errors/src/served-payment-error-codes";
import { GENERIC_CUSTOMER_REFUND_MESSAGE } from "../../../packages/errors/src/shared";
import {
	ENVELOPE_ERROR_TYPE,
	ERROR_TYPE,
	type ErrorType,
} from "../../../packages/errors/src/types";
import { MPESA_ERROR_SOURCE } from "../../../packages/provider/src/daraja/errors";

/** A file of the error reference, with its path relative to the docs `content` folder. */
export interface ErrorReferenceFile {
	path: string;
	content: string;
}

interface Group {
	heading: string;
	noun: string;
	entries: PaymentErrorDefinition[];
}

const REFERENCE_DIR = "docs/errors";
const REFERENCE_URL = "/docs/errors";

const GROUP_BY_TYPE: Record<ErrorType, { heading: string; noun: string }> = {
	[ERROR_TYPE.PAYMENT]: { heading: "Payment errors", noun: "payment error" },
	[ERROR_TYPE.INVALID_REQUEST]: {
		heading: "Request errors",
		noun: "request error",
	},
	[ERROR_TYPE.AUTHENTICATION]: {
		heading: "Authentication errors",
		noun: "authentication error",
	},
	[ERROR_TYPE.RATE_LIMIT]: {
		heading: "Rate limit errors",
		noun: "rate limit error",
	},
	[ERROR_TYPE.PROVIDER]: { heading: "Provider errors", noun: "provider error" },
	[ERROR_TYPE.API]: { heading: "Server errors", noun: "server error" },
};

const REFUND_GROUP = { heading: "Refund errors", noun: "refund error" };

const GROUP_ORDER = [
	GROUP_BY_TYPE[ERROR_TYPE.PAYMENT],
	REFUND_GROUP,
	GROUP_BY_TYPE[ERROR_TYPE.INVALID_REQUEST],
	GROUP_BY_TYPE[ERROR_TYPE.AUTHENTICATION],
	GROUP_BY_TYPE[ERROR_TYPE.RATE_LIMIT],
	GROUP_BY_TYPE[ERROR_TYPE.PROVIDER],
	GROUP_BY_TYPE[ERROR_TYPE.API],
];

const slug = (code: string) => code.replaceAll("_", "-");

const normalizeErrorText = (value: string): string =>
	value
		.replaceAll(/^M-PESA\b/g, "The payment provider")
		.replaceAll(/\bthe M-PESA\b/gi, "the payment provider")
		.replaceAll(/\bM-PESA's\b/gi, "the payment provider's")
		.replaceAll(/\bM-PESA\b/gi, "the payment provider")
		.replaceAll(
			/\bSafaricom Customer Care on 100 or 200\b/gi,
			"your payment provider",
		)
		.replaceAll(/\bSafaricom\b/gi, "your payment provider")
		.replaceAll(/\bDaraja\b/gi, "provider")
		.replaceAll(/\bPay Bill or Till Number\b/gi, "merchant account")
		.replaceAll(
			/\bDARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET\b/g,
			"the provider API credentials",
		);

const text = (value: string) =>
	normalizeErrorText(value).replaceAll(/[\\`*_{}[\]<>|]/g, "\\$&");

const cleanEntry = (entry: PaymentErrorDefinition): PaymentErrorDefinition => ({
	...entry,
	message: normalizeErrorText(entry.message),
	action: normalizeErrorText(entry.action),
	customerMessage: normalizeErrorText(entry.customerMessage),
	agent: {
		...entry.agent,
		instruction: normalizeErrorText(entry.agent.instruction),
	},
});

const groupOf = (entry: PaymentErrorDefinition) =>
	entry.customerMessage === GENERIC_CUSTOMER_REFUND_MESSAGE
		? REFUND_GROUP
		: GROUP_BY_TYPE[entry.type];

export const mpesaErrorDefinitions = (): PaymentErrorDefinition[] =>
	SERVED_PAYMENT_ERROR_CODES.map((code) =>
		cleanEntry(paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE)),
	);

function groups(entries: PaymentErrorDefinition[]): Group[] {
	return GROUP_ORDER.flatMap((group) => {
		const members = entries.filter((entry) => groupOf(entry) === group);
		return members.length === 0 ? [] : [{ ...group, entries: members }];
	});
}

function frontmatter(title: string, description: string): string {
	return `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\n---`;
}

function table(header: [string, string], rows: [string, string][]): string {
	return [
		`| ${header[0]} | ${header[1]} |`,
		"| --- | --- |",
		...rows.map(([key, value]) => `| ${key} | ${value} |`),
	].join("\n");
}

function exampleEnvelope(entry: PaymentErrorDefinition): string {
	const envelope = {
		error: {
			code: entry.code,
			type: ENVELOPE_ERROR_TYPE[entry.type],
			message: entry.message,
			customer_message: entry.customerMessage,
			action: entry.action,
			url: entry.url,
			agent: entry.agent,
		},
	};
	return ["```json", JSON.stringify(envelope, null, 2), "```"].join("\n");
}

function codePage(
	entry: PaymentErrorDefinition,
	noun: string,
): ErrorReferenceFile {
	const waitRows: [string, string][] =
		entry.agent.wait_seconds === undefined
			? []
			: [["`wait_seconds`", `\`${entry.agent.wait_seconds}\``]];
	const agentRows: [string, string][] = [
		["`retry`", `\`${entry.agent.retry}\``],
		...waitRows,
		["`needs_customer`", `\`${entry.agent.needs_customer}\``],
		["`instruction`", text(entry.agent.instruction)],
	];
	const content = [
		frontmatter(
			entry.code,
			`Status, action, customer message and agent block for the ${entry.code} ${noun}`,
		),
		text(entry.message),
		table(
			["Field", "Value"],
			[
				["`code`", `**\`${entry.code}\`**`],
				["`type`", `**\`${ENVELOPE_ERROR_TYPE[entry.type]}\`**`],
				["HTTP status", `<ApiStatusBadge status="${entry.statusCode}" />`],
				["`url`", `\`${entry.url}\``],
			],
		),
		"## Action",
		text(entry.action),
		"## Customer message",
		`> ${text(entry.customerMessage)}`,
		"## Agent block",
		table(["`agent` field", "Value"], agentRows),
		"## Example response",
		exampleEnvelope(entry),
	].join("\n\n");
	return {
		path: `${REFERENCE_DIR}/${slug(entry.code)}.mdx`,
		content: `${content}\n`,
	};
}

function indexPage(all: Group[]): ErrorReferenceFile {
	const content = [
		frontmatter(
			"Error codes",
			"Payment, refund, request, authentication, rate limit, provider and server error codes",
		),
		"When a payment intent or refund has an error, read the code from `last_error.code`. Snapshot `payment_intent.failed` and `refund.failed` webhooks include the code in `data.error.code`. The `url` field in either error object links to the documentation for that code.",
		"HTTP API errors carry upper-case codes, such as **`CUSTOMER_NOT_FOUND`**. [Logging and errors](/docs/logging-and-errors#error-codes) shows how to look up a code's default message in `SENLY_BASE_ERROR_CODES`.",
		...all.flatMap((group) => [
			`## ${group.heading}`,
			table(
				["Code", "Message"],
				group.entries.map((entry) => [
					`[**\`${entry.code}\`**](${REFERENCE_URL}/${slug(entry.code)})`,
					text(entry.message),
				]),
			),
		]),
	].join("\n\n");
	return { path: `${REFERENCE_DIR}/index.mdx`, content: `${content}\n` };
}

function sidebar(all: Group[]): ErrorReferenceFile {
	const meta = {
		title: "Error codes",
		pages: all.flatMap((group) => [
			`---${group.heading}---`,
			...group.entries.map((entry) => slug(entry.code)),
		]),
	};
	return {
		path: `${REFERENCE_DIR}/meta.json`,
		content: `${JSON.stringify(meta, null, "\t")}\n`,
	};
}

/** Every page of the error reference, built from the `@senly/errors` registry. */
export function buildErrorReference(
	archive?: PaymentErrorDefinition[],
): ErrorReferenceFile[] {
	const all = groups(
		archive ? archive.map(cleanEntry) : mpesaErrorDefinitions(),
	);
	return [
		indexPage(all),
		sidebar(all),
		...all.flatMap((group) =>
			group.entries.map((entry) => codePage(entry, group.noun)),
		),
	];
}
