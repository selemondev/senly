import { Resend } from "resend";
import type {
	CreateEmailOptions,
	CreateEmailRequestOptions,
	CreateEmailResponse,
} from "resend";

import type {
	EmailAdapter,
	EmailAdapterOptions,
	SendResult,
} from "../index.js";
import {
	createEmailAdapterError,
	normalizeSendParams,
	validateEmailAdapterOptions,
	validateEmailField,
} from "../utils.js";

const RETRYABLE_RESEND_ERRORS = new Set([
	"application_error",
	"internal_server_error",
	"rate_limit_exceeded",
]);

const isRetryableResendError = (error: {
	name: string;
	statusCode: number | null;
}): boolean =>
	error.statusCode === 408 ||
	error.statusCode === 429 ||
	(error.statusCode !== null && error.statusCode >= 500) ||
	RETRYABLE_RESEND_ERRORS.has(error.name);

/** Structural Resend client consumed by this adapter; satisfied by the real SDK client. */
export interface ResendClient {
	emails: {
		send(
			payload: CreateEmailOptions,
			options?: CreateEmailRequestOptions,
		): Promise<CreateEmailResponse>;
	};
}

export interface ResendAdapterOptions extends EmailAdapterOptions {
	apiKey: string;
	/** Pre-built Resend client; defaults to the real SDK client. */
	client?: ResendClient;
}

export const resendAdapter = (options: ResendAdapterOptions): EmailAdapter => {
	validateEmailAdapterOptions("Resend", options);
	validateEmailField("Resend", "apiKey", options.apiKey);
	const client = options.client ?? new Resend(options.apiKey);

	return {
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("Resend", message);
				const { data, error } = await client.emails.send({
					from: options.from,
					to: params.to,
					subject: params.subject,
					html: params.html,
					text: params.text,
					replyTo:
						params.replyTo ?? options.replyTo ?? options.brand?.supportEmail,
					cc: params.cc,
					bcc: params.bcc,
				});

				if (error) {
					const providerError = new Error(error.message);
					providerError.name = error.name;
					return createEmailAdapterError(
						"resend",
						providerError,
						isRetryableResendError(error),
					);
				}
				if (!data) {
					return createEmailAdapterError(
						"resend",
						new Error("Resend send returned no data"),
					);
				}

				return {
					id: data.id,
					provider: "resend",
					accepted: params.to,
				};
			} catch (error) {
				return createEmailAdapterError("resend", error);
			}
		},
	};
};
