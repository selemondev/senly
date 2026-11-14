import type { ClientOptions } from "inboundemail";
import { Inbound } from "inboundemail";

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

export interface InboundAdapterOptions extends EmailAdapterOptions {
	apiKey: string;
	clientOptions?: Omit<ClientOptions, "apiKey">;
}

export const inboundAdapter = (
	options: InboundAdapterOptions,
): EmailAdapter => {
	validateEmailAdapterOptions("Inbound", options);
	validateEmailField("Inbound", "apiKey", options.apiKey);
	const client = new Inbound({
		...options.clientOptions,
		apiKey: options.apiKey,
	});

	return {
		provider: "inbound",
		brand: options.brand,
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("Inbound", message);
				const data = await client.emails.send({
					from: options.from,
					to: params.to,
					subject: params.subject,
					html: params.html,
					text: params.text,
					reply_to:
						params.replyTo ?? options.replyTo ?? options.brand?.supportEmail,
					cc: params.cc,
					bcc: params.bcc,
				});

				if (!data) {
					return createEmailAdapterError(
						"inbound",
						new Error("Inbound send returned no data"),
						false,
					);
				}

				return {
					id: data.id,
					provider: "inbound",
					accepted: params.to,
				};
			} catch (error) {
				return createEmailAdapterError(
					"inbound",
					error,
					isRetryableHttpStatus(readErrorField(error, "status")),
				);
			}
		},
	};
};
