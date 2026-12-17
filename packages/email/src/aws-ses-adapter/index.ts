import {
	SESv2Client,
	SendEmailCommand,
	type SendEmailCommandInput,
	type SESv2ClientConfig,
} from "@aws-sdk/client-sesv2";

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

const isRetryableSesError = (cause: unknown): boolean =>
	readErrorField(cause, "$retryable") !== undefined ||
	isRetryableHttpStatus(
		readErrorField(readErrorField(cause, "$metadata"), "httpStatusCode"),
	);

export interface AwsSesAdapterOptions extends EmailAdapterOptions {
	region: string;
	credentials?: {
		accessKeyId: string;
		secretAccessKey: string;
		sessionToken?: string;
	};
	configurationSetName?: string;
}

export const awsSesAdapter = (options: AwsSesAdapterOptions): EmailAdapter => {
	validateEmailAdapterOptions("AWS SES", options);
	validateEmailField("AWS SES", "region", options.region);
	if (options.credentials) {
		validateEmailField(
			"AWS SES",
			"credentials.accessKeyId",
			options.credentials.accessKeyId,
		);
		validateEmailField(
			"AWS SES",
			"credentials.secretAccessKey",
			options.credentials.secretAccessKey,
		);
		if (options.credentials.sessionToken !== undefined) {
			validateEmailField(
				"AWS SES",
				"credentials.sessionToken",
				options.credentials.sessionToken,
			);
		}
	}
	const clientConfig: SESv2ClientConfig = { region: options.region };
	if (options.credentials) {
		clientConfig.credentials = options.credentials;
	}
	const client = new SESv2Client(clientConfig);

	return {
		provider: "aws-ses",
		brand: options.brand,
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("AWS SES", message);
				const commandInput: SendEmailCommandInput = {
					FromEmailAddress: options.from,
					Destination: {
						ToAddresses: params.to,
						CcAddresses: params.cc,
						BccAddresses: params.bcc,
					},
					ReplyToAddresses: [
						params.replyTo ??
							options.replyTo ??
							options.brand?.supportEmail ??
							options.from,
					],
					Content: {
						Simple: {
							Subject: { Data: params.subject, Charset: "UTF-8" },
							Body: {
								Html: { Data: params.html, Charset: "UTF-8" },
								Text: { Data: params.text, Charset: "UTF-8" },
							},
						},
					},
				};
				if (options.configurationSetName) {
					commandInput.ConfigurationSetName = options.configurationSetName;
				}
				const response = await client.send(new SendEmailCommand(commandInput));

				return {
					id: response.MessageId,
					provider: "aws-ses",
					accepted: params.to,
				};
			} catch (error) {
				return createEmailAdapterError(
					"aws-ses",
					error,
					isRetryableSesError(error),
					readErrorField(
						readErrorField(error, "$metadata"),
						"httpStatusCode",
					) !== 429,
				);
			}
		},
	};
};
