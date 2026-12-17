import postmark from "postmark";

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
	serializeEmailRecipients,
	validateEmailAdapterOptions,
	validateEmailField,
} from "../utils.js";

const isRetryablePostmarkError = (cause: unknown): boolean =>
	isRetryableHttpStatus(readErrorField(cause, "statusCode"));

export interface PostmarkAdapterOptions extends EmailAdapterOptions {
	serverToken: string;
	messageStream?: string;
}

export const postmarkAdapter = (
	options: PostmarkAdapterOptions,
): EmailAdapter => {
	validateEmailAdapterOptions("Postmark", options);
	validateEmailField("Postmark", "serverToken", options.serverToken);
	const client = new postmark.ServerClient(options.serverToken);

	return {
		provider: "postmark",
		brand: options.brand,
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("Postmark", message);
				const response = await client.sendEmail({
					From: options.from,
					To: params.to.join(", "),
					Subject: params.subject,
					HtmlBody: params.html,
					TextBody: params.text,
					ReplyTo:
						params.replyTo ?? options.replyTo ?? options.brand?.supportEmail,
					Cc: serializeEmailRecipients(params.cc),
					Bcc: serializeEmailRecipients(params.bcc),
					MessageStream: options.messageStream ?? "outbound",
				});

				return {
					id: response.MessageID,
					provider: "postmark",
					accepted: params.to,
				};
			} catch (error) {
				return createEmailAdapterError(
					"postmark",
					error,
					isRetryablePostmarkError(error),
					readErrorField(error, "statusCode") !== 429,
				);
			}
		},
	};
};
