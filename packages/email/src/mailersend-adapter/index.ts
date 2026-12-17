import { EmailParams, MailerSend, Recipient, Sender } from "mailersend";

import type {
	EmailAdapter,
	EmailAdapterOptions,
	SendResult,
} from "../index.js";
import {
	createEmailAdapterError,
	isRetryableHttpStatus,
	normalizeSendParams,
	parseSenderAddress,
	readErrorField,
	readErrorNumber,
	readErrorString,
	validateEmailAdapterOptions,
	validateEmailField,
} from "../utils.js";

export interface MailerSendAdapterOptions extends EmailAdapterOptions {
	apiKey: string;
}

const mailerSendFailure = (cause: unknown): Error => {
	if (cause instanceof Error) return cause;
	const statusCode = readErrorNumber(cause, "statusCode");
	const message = readErrorString(readErrorField(cause, "body"), "message");
	return new Error(
		message
			? message
			: `MailerSend request failed${statusCode !== undefined ? ` with status ${statusCode}` : ""}`,
	);
};

export const mailerSendAdapter = (
	options: MailerSendAdapterOptions,
): EmailAdapter => {
	validateEmailAdapterOptions("MailerSend", options);
	validateEmailField("MailerSend", "apiKey", options.apiKey);
	const client = new MailerSend({ apiKey: options.apiKey });

	return {
		provider: "mailersend",
		brand: options.brand,
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("MailerSend", message);
				const senderAddress = parseSenderAddress(options.from);
				const emailParams = new EmailParams()
					.setFrom(new Sender(senderAddress.email, senderAddress.name))
					.setTo(params.to.map((address) => new Recipient(address)))
					.setSubject(params.subject)
					.setHtml(params.html)
					.setText(params.text);

				const replyTo =
					params.replyTo ?? options.replyTo ?? options.brand?.supportEmail;
				if (replyTo) emailParams.setReplyTo(new Sender(replyTo));
				if (params.cc) {
					emailParams.setCc(params.cc.map((address) => new Recipient(address)));
				}
				if (params.bcc) {
					emailParams.setBcc(
						params.bcc.map((address) => new Recipient(address)),
					);
				}

				const response = await client.email.send(emailParams);
				const id = response?.headers?.["x-message-id"];

				return {
					id: id === undefined ? undefined : String(id),
					provider: "mailersend",
					accepted: params.to,
				};
			} catch (error) {
				return createEmailAdapterError(
					"mailersend",
					mailerSendFailure(error),
					isRetryableHttpStatus(readErrorField(error, "statusCode")),
					readErrorField(error, "statusCode") !== 429,
				);
			}
		},
	};
};
