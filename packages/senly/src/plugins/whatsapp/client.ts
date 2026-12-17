import * as z from "zod";

import type {
	CreateWhatsAppCloudClientConfig,
	WhatsAppCloudClient,
	WhatsAppFetch,
} from "./types";

const DEFAULT_GRAPH_API_BASE = "https://graph.facebook.com";
const META_RETRYABLE_ERROR_CODES = new Set([
	"4",
	"17",
	"80007",
	"130429",
	"131048",
	"131056",
]);

const metaSuccessSchema = z.object({
	messages: z
		.array(
			z.object({
				id: z.string().min(1),
			}),
		)
		.min(1),
});

const metaErrorSchema = z.object({
	error: z
		.object({
			message: z.string().optional(),
			code: z.union([z.number(), z.string()]).optional(),
			error_subcode: z.union([z.number(), z.string()]).optional(),
		})
		.optional(),
});

export class WhatsAppProviderApiError extends Error {
	readonly status: number;
	readonly failureCode: string;
	readonly retryable: boolean;

	constructor(
		message: string,
		input: { status: number; failureCode: string; retryable: boolean },
	) {
		super(message);
		this.name = "WhatsAppProviderApiError";
		this.status = input.status;
		this.failureCode = input.failureCode;
		this.retryable = input.retryable;
	}
}

const defaultFetch: WhatsAppFetch = fetch;

export const createWhatsAppCloudClient = (
	config: CreateWhatsAppCloudClientConfig = {},
): WhatsAppCloudClient => {
	const apiBase = (config.apiBase ?? DEFAULT_GRAPH_API_BASE).replace(
		/\/+$/,
		"",
	);
	const fetchImpl = config.fetchImpl ?? defaultFetch;

	return {
		async sendMessage({ accessToken, phoneNumberId, apiVersion, payload }) {
			const url = `${apiBase}/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;
			let response: Awaited<ReturnType<WhatsAppFetch>>;
			try {
				response = await fetchImpl(url, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${accessToken}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(payload),
				});
			} catch (error) {
				throw new WhatsAppProviderApiError(
					error instanceof Error
						? error.message
						: "Meta WhatsApp Cloud API network error",
					{
						status: 503,
						failureCode: "NETWORK_ERROR",
						retryable: true,
					},
				);
			}

			const parsedJson = await response.json().catch(() => null);

			if (!response.ok) {
				const errParsed = metaErrorSchema.safeParse(parsedJson);
				const metaCode = errParsed.success
					? errParsed.data.error?.code
					: undefined;
				const metaMessage = errParsed.success
					? errParsed.data.error?.message
					: undefined;
				const failureCode =
					metaCode !== undefined ? String(metaCode) : `HTTP_${response.status}`;
				const retryable =
					response.status === 429 ||
					response.status >= 500 ||
					META_RETRYABLE_ERROR_CODES.has(failureCode);
				throw new WhatsAppProviderApiError(
					metaMessage ??
						`Meta WhatsApp Cloud API returned HTTP ${response.status}`,
					{
						status: response.status,
						failureCode,
						retryable,
					},
				);
			}

			const parsed = metaSuccessSchema.safeParse(parsedJson);
			if (!parsed.success) {
				throw new WhatsAppProviderApiError(
					"Meta WhatsApp Cloud API returned an unexpected message response.",
					{
						status: response.status,
						failureCode: "INVALID_RESPONSE",
						retryable: false,
					},
				);
			}

			const first = parsed.data.messages[0];
			if (!first) {
				throw new WhatsAppProviderApiError(
					"Meta WhatsApp Cloud API returned no message ID.",
					{
						status: response.status,
						failureCode: "MISSING_MESSAGE_ID",
						retryable: false,
					},
				);
			}

			return { providerMessageId: first.id };
		},
	};
};
