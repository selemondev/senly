import type { EmailAdapterOptions, SendParams } from "./index.js";
import { EmailDeliveryError, SenlyError } from "./index.js";

export interface NormalizedSendParams extends Omit<
	SendParams,
	"to" | "cc" | "bcc"
> {
	to: string[];
	cc?: string[];
	bcc?: string[];
}

export const validateEmailField: (
	provider: string,
	field: string,
	value: string | undefined,
) => asserts value is string = (provider, field, value) => {
	if (!value?.trim()) {
		throw new SenlyError(`${provider} email adapter requires ${field}`);
	}
};

export const validateEmailAdapterOptions: (
	provider: string,
	options: EmailAdapterOptions,
) => asserts options is EmailAdapterOptions = (provider, options) => {
	validateEmailField(provider, "from", options.from);
	if (options.replyTo !== undefined) {
		validateEmailField(provider, "replyTo", options.replyTo);
	}
	if (options.brand !== undefined) {
		validateEmailField(provider, "brand.name", options.brand.name);
	}
	if (options.brand?.supportEmail !== undefined) {
		validateEmailField(
			provider,
			"brand.supportEmail",
			options.brand.supportEmail,
		);
	}
	if (options.brand?.logoUrl !== undefined) {
		validateEmailField(provider, "brand.logoUrl", options.brand.logoUrl);
		const logoUrl = options.brand.logoUrl.trim();
		if (!URL.canParse(logoUrl) || new URL(logoUrl).protocol !== "https:") {
			throw new SenlyError(
				`${provider} email adapter requires brand.logoUrl to be an absolute https address`,
			);
		}
	}
};

const normalizedRecipients = (value: string | readonly string[]): string[] =>
	(Array.isArray(value) ? value : [value])
		.map((recipient) => recipient.trim())
		.filter(Boolean);

export const normalizeEmailRecipients = (
	provider: string,
	field: string,
	value: string | readonly string[],
): string[] => {
	const recipients = normalizedRecipients(value);
	if (recipients.length === 0) {
		throw new SenlyError(`${provider} email adapter requires ${field}`);
	}
	return recipients;
};

export const normalizeSendParams = (
	provider: string,
	params: Readonly<SendParams>,
): NormalizedSendParams => {
	validateEmailField(provider, "subject", params.subject);
	validateEmailField(provider, "html", params.html);
	validateEmailField(provider, "text", params.text);

	const cc =
		params.cc === undefined ? undefined : normalizedRecipients(params.cc);
	const bcc =
		params.bcc === undefined ? undefined : normalizedRecipients(params.bcc);
	return {
		...params,
		subject: params.subject.trim(),
		to: normalizeEmailRecipients(provider, "to", params.to),
		cc: cc?.length ? cc : undefined,
		bcc: bcc?.length ? bcc : undefined,
		replyTo: params.replyTo?.trim() || undefined,
	};
};

export const serializeEmailRecipients = (
	value?: readonly string[],
): string | undefined => (value?.length ? value.join(", ") : undefined);

export const parseSenderAddress = (
	from: string,
): { name: string; email: string } => {
	const match = /^(.+?)\s*<([^<>]+)>$/.exec(from);
	const name = match?.[1]?.trim();
	const email = match?.[2]?.trim();
	return name && email ? { name, email } : { name: "", email: from.trim() };
};

const isObjectLike = (cause: unknown): cause is object =>
	Object(cause) === cause && !(cause instanceof Function);

const isNumberValue = (value: unknown): value is number =>
	Object.prototype.toString.call(value) === "[object Number]" &&
	!(value instanceof Number);

const isStringValue = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]" &&
	!(value instanceof String);

// STRUCTURAL: inspects an arbitrary own property on a caught third-party email SDK error.
export const readErrorField = (cause: unknown, key: string): unknown =>
	isObjectLike(cause)
		? Object.entries(cause).find(([name]) => name === key)?.[1]
		: undefined;

export const readErrorNumber = (
	cause: unknown,
	key: string,
): number | undefined => {
	const value = readErrorField(cause, key);
	return isNumberValue(value) ? value : undefined;
};

export const readErrorString = (
	cause: unknown,
	key: string,
): string | undefined => {
	const value = readErrorField(cause, key);
	return isStringValue(value) ? value : undefined;
};

export const isTransientHttpStatus = (status: number): boolean =>
	status === 408 || status === 429 || status >= 500;

// STRUCTURAL: classifies an untyped HTTP status value read from a caught third-party email SDK error.
export const isRetryableHttpStatus = (status: unknown): boolean =>
	!isNumberValue(status) || status < 400 || isTransientHttpStatus(status);

const PRECONNECT_ERRORS = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

export const createEmailAdapterError = (
	provider: string,
	cause: unknown,
	retryable = true,
	deliveryUnknown = true,
): never => {
	if (cause instanceof EmailDeliveryError) throw cause;
	if (cause instanceof SenlyError) {
		throw new EmailDeliveryError(cause.message, {
			provider,
			retryable: false,
			cause,
		});
	}
	const message =
		cause instanceof Error ? cause.message : `Unknown ${provider} email error`;
	throw new EmailDeliveryError(message, {
		provider,
		retryable,
		deliveryUnknown:
			retryable &&
			deliveryUnknown &&
			!PRECONNECT_ERRORS.has(readErrorString(cause, "code") ?? ""),
		cause,
	});
};
