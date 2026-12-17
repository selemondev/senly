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
	isTransientHttpStatus,
	normalizeSendParams,
	validateEmailAdapterOptions,
	validateEmailField,
} from "../utils.js";

const RETRYABLE_RESEND_ERRORS = new Set([
	"application_error",
	"concurrent_idempotent_requests",
	"internal_server_error",
	"rate_limit_exceeded",
]);

const isRetryableResendError = (error: {
	name: string;
	statusCode: number | null;
}): boolean =>
	(error.statusCode !== null && isTransientHttpStatus(error.statusCode)) ||
	RETRYABLE_RESEND_ERRORS.has(error.name);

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
	client?: ResendClient;
}

export const resendAdapter = (options: ResendAdapterOptions): EmailAdapter => {
	validateEmailAdapterOptions("Resend", options);
	validateEmailField("Resend", "apiKey", options.apiKey);
	const client = options.client ?? new Resend(options.apiKey);

	return {
		provider: "resend",
		supportsIdempotency: true,
		brand: options.brand,
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("Resend", message);
				const { data, error } = await client.emails.send(
					{
						from: options.from,
						to: params.to,
						subject: params.subject,
						html: params.html,
						text: params.text,
						replyTo:
							params.replyTo ?? options.replyTo ?? options.brand?.supportEmail,
						cc: params.cc,
						bcc: params.bcc,
					},
					params.idempotencyKey
						? { idempotencyKey: params.idempotencyKey }
						: undefined,
				);

				if (error) {
					const providerError = new Error(error.message);
					providerError.name = error.name;
					return createEmailAdapterError(
						"resend",
						providerError,
						isRetryableResendError(error),
						error.statusCode !== 429,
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
