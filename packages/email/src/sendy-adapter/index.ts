import { createHash, randomUUID } from "node:crypto";

import { EmailDeliveryError, SenlyError } from "../index.js";
import type {
	EmailAdapter,
	EmailAdapterOptions,
	EmailBrand,
	EmailDelivery,
	SendParams,
	SendResult,
} from "../index.js";
import {
	createEmailAdapterError,
	isTransientHttpStatus,
	normalizeSendParams,
	parseSenderAddress,
	readErrorField,
	readErrorString,
	validateEmailAdapterOptions,
	validateEmailField,
} from "../utils.js";
import { parseDelivery, validId, verifyEvent } from "./response.js";

export interface SendyAdapterOptions extends EmailAdapterOptions {
	apiKey: string;
	replyTo?: never;
	brand?: Omit<EmailBrand, "supportEmail"> & { supportEmail?: never };
	webhookSecret?: string | undefined;
	fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

export interface SendyAdapter extends EmailAdapter<
	SendResult & { id: string }
> {
	provider: "sendy";
	supportsIdempotency: true;
	deliveryScope: string;
	getDelivery(id: string): Promise<EmailDelivery>;
}

const endpoint = "https://usesendy.com/api/v1/emails";
const mediaType = "application/vnd.api+json";
const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).length;

const validMailbox = (address: string): boolean =>
	address.length <= 254 &&
	/^[!-~]+$/.test(address) &&
	/^[^@<>,;]+@[^@<>,;]+$/.test(address);

const validateOptions = (options: SendyAdapterOptions) => {
	validateEmailAdapterOptions("Sendy", options);
	validateEmailField("Sendy", "apiKey", options.apiKey);
	if (!/^[!-~]+$/.test(options.apiKey))
		throw new SenlyError("Sendy requires a valid API key");
	if (options.webhookSecret !== undefined)
		validateEmailField("Sendy", "webhookSecret", options.webhookSecret);
	if (
		options.replyTo !== undefined ||
		options.brand?.supportEmail !== undefined
	) {
		throw new SenlyError(
			"Sendy HTTP email does not support replyTo or brand.supportEmail. Use SMTP for a reply-to address.",
		);
	}
	if (options.from.length > 512 || !/^[ -~]+$/.test(options.from))
		throw new SenlyError("Sendy requires an ASCII sender of at most 512 bytes");
	const { name, email } = parseSenderAddress(options.from);
	if (name.length > 128 || !validMailbox(email)) {
		throw new SenlyError(
			"Sendy requires one ASCII sender address with an optional display name",
		);
	}
};

const submission = (from: string, message: Readonly<SendParams>) => {
	const {
		to,
		subject,
		text,
		html,
		idempotencyKey = randomUUID(),
	} = normalizeSendParams("Sendy", message);
	const recipient = to[0];
	if (
		to.length !== 1 ||
		!recipient ||
		!validMailbox(recipient) ||
		message.cc?.length ||
		message.bcc?.length ||
		message.replyTo !== undefined
	) {
		throw new SenlyError(
			"Sendy HTTP email requires one recipient address. Use SMTP for multiple recipients, cc, bcc or replyTo.",
		);
	}
	if (/[\r\n]/.test(message.subject) || byteLength(subject) > 255)
		throw new SenlyError(
			"Sendy requires a single-line subject of at most 255 bytes",
		);
	if (byteLength(text) > 60_000 || byteLength(html) > 60_000)
		throw new SenlyError("Sendy limits text and html to 60,000 bytes each");
	if (
		idempotencyKey.trim() !== idempotencyKey ||
		!/^[ -~]{1,128}$/.test(idempotencyKey)
	)
		throw new SenlyError(
			"Sendy requires an Idempotency-Key of 1 to 128 printable ASCII bytes without surrounding spaces",
		);
	const body = JSON.stringify({
		data: {
			type: "emails",
			attributes: { from, to: recipient, subject, text, html },
		},
	});
	if (byteLength(body) > 256 * 1024)
		throw new SenlyError("Sendy limits an email request to 256 KiB");
	return { body, idempotencyKey, to };
};

const errorMessage = async (response: Response): Promise<string> => {
	switch (response.status) {
		case 400:
			return "Check the message and verify the sender domain.";
		case 401:
			return "Check the API key.";
		case 402:
			return "Add email credits before retrying.";
		case 403:
			return "Check the account and verify the contact address.";
		case 404:
			return "No email job exists for this account and ID.";
		case 409: {
			const errors = readErrorField(
				await response.json().catch(() => null),
				"errors",
			);
			if (
				Array.isArray(errors) &&
				readErrorString(errors[0], "detail")?.startsWith(
					"recipient_delivery_delayed",
				)
			)
				return "Sendy blocked this recipient until an earlier delivery delay clears.";
			return "Sendy cannot reuse this idempotency key. Check the original message before resending.";
		}
		case 413:
			return "The email request exceeds 256 KiB.";
		case 415:
		case 422:
			return "Sendy rejected the email format.";
		case 429:
			return "Sendy rate limited the request.";
		case 503:
			return "The sending account or service is unavailable.";
		default:
			return "Sendy could not complete the request.";
	}
};

export const sendyAdapter = (options: SendyAdapterOptions): SendyAdapter => {
	validateOptions(options);
	const { apiKey, from, webhookSecret, fetchImpl = fetch } = options;
	const headers = { Authorization: "Bearer " + apiKey, Accept: mediaType };
	const request = async (
		id: string | null,
		init: RequestInit,
	): Promise<EmailDelivery> => {
		const sending = id === null;
		try {
			const response = await fetchImpl(
				sending ? endpoint : endpoint + "/" + id,
				{
					...init,
					redirect: "error",
					signal: AbortSignal.timeout(10_000),
				},
			);
			if (!response.ok) {
				const message = await errorMessage(response);
				if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
				throw new EmailDeliveryError(
					"Sendy HTTP " + response.status + ". " + message,
					{
						provider: "sendy",
						retryable: isTransientHttpStatus(response.status),
						deliveryUnknown:
							sending && (response.status >= 500 || response.status === 408),
					},
				);
			}
			const result = parseDelivery(await response.json());
			if (!result || (!sending && result.id !== id)) {
				throw new EmailDeliveryError("Sendy returned an invalid email job", {
					provider: "sendy",
					deliveryUnknown: sending,
				});
			}
			return result;
		} catch (error) {
			if (error instanceof EmailDeliveryError) throw error;
			throw new EmailDeliveryError(
				"Senly could not read a response from Sendy",
				{
					provider: "sendy",
					deliveryUnknown: sending,
				},
			);
		}
	};

	return {
		provider: "sendy",
		supportsIdempotency: true,
		brand: options.brand,
		deliveryScope: createHash("sha256")
			.update(apiKey)
			.update("\0")
			.update(from)
			.digest("hex"),
		async getDelivery(id) {
			if (!validId(id))
				throw new SenlyError("Sendy requires a valid email job ID");
			return request(id, { method: "GET", headers });
		},
		verifyWebhook: webhookSecret
			? (body, headers) => verifyEvent(webhookSecret, body, headers)
			: undefined,
		async send(message) {
			try {
				const { idempotencyKey, body, to } = submission(from, message);
				const job = await request(null, {
					method: "POST",
					headers: {
						...headers,
						"Content-Type": mediaType,
						"Idempotency-Key": idempotencyKey,
					},
					body,
				});
				if (job.status === "failed")
					throw new SenlyError(
						"This Sendy job already failed. Check its status before starting a new send.",
					);
				return { id: job.id, provider: "sendy", accepted: to };
			} catch (error) {
				return createEmailAdapterError("sendy", error);
			}
		},
	};
};
