import sendgrid from "@sendgrid/mail";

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

export type SendGridClient = Pick<typeof sendgrid, "send" | "setApiKey">;

// The runtime export is a MailService instance, but its constructor is omitted
// from the package's export-assignment type.
const SendGridMailService = sendgrid.constructor as new () => SendGridClient;

export interface SendGridAdapterOptions extends EmailAdapterOptions {
	apiKey: string;
	/** Pre-built SendGrid client; defaults to the real MailService instance. */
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
				return createEmailAdapterError("sendgrid", error);
			}
		},
	};
};
