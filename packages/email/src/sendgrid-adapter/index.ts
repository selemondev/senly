import sendgrid from "@sendgrid/mail";

import type {
	EmailAdapter,
	EmailAdapterOptions,
	SendResult,
} from "../index.js";
import {
	createEmailAdapterError,
	isRetryableHttpStatus,
	normalizeSendParams,
	readErrorField,
	validateEmailAdapterOptions,
	validateEmailField,
} from "../utils.js";

export type SendGridClient = Pick<typeof sendgrid, "send" | "setApiKey">;

const isRetryableSendGridError = (cause: unknown): boolean =>
	isRetryableHttpStatus(readErrorField(cause, "code"));

// SAFETY: @sendgrid/mail exports a singleton MailService instance whose constructor creates isolated clients.
const SendGridMailService = sendgrid.constructor as new () => SendGridClient;

export interface SendGridAdapterOptions extends EmailAdapterOptions {
	apiKey: string;
	client?: SendGridClient;
}

export const sendgridAdapter = (
	options: SendGridAdapterOptions,
): EmailAdapter => {
	validateEmailAdapterOptions("SendGrid", options);
	validateEmailField("SendGrid", "apiKey", options.apiKey);
	const client = options.client ?? new SendGridMailService();
	client.setApiKey(options.apiKey);

	return {
		provider: "sendgrid",
		brand: options.brand,
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("SendGrid", message);
				const [response] = await client.send({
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
				const header = response.headers["x-message-id"];
				const id = Array.isArray(header) ? header[0] : header;

				return {
					id: id === undefined ? undefined : String(id),
					provider: "sendgrid",
					accepted: params.to,
				};
			} catch (error) {
				return createEmailAdapterError(
					"sendgrid",
					error,
					isRetryableSendGridError(error),
					readErrorField(error, "code") !== 429,
				);
			}
		},
	};
};
