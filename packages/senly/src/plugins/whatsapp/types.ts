import { SenlyError } from "@senly/errors";
import { getEnvVar } from "@senly/std-env";

import {
	type PublishedCurrency as Currency,
	PUBLISHED_CURRENCY,
	publishedCurrencySchema,
} from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type { JsonValue, Metadata } from "@/core/utils/metadata";

export const WHATSAPP_DEFAULT_API_VERSION = "v21.0";
export const WHATSAPP_SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const WHATSAPP_DEFAULT_OPT_OUT_KEYWORDS = [
	"STOP",
	"UNSUBSCRIBE",
	"CANCEL",
] as const;
export const WHATSAPP_DEFAULT_OPT_IN_KEYWORDS = ["START", "SUBSCRIBE"] as const;

export const WHATSAPP_ERROR_CODES = [
	"WHATSAPP_WEBHOOK_UNAUTHORIZED",
	"WHATSAPP_LINK_NOT_FOUND",
	"WHATSAPP_INVALID_PHONE",
	"WHATSAPP_CUSTOMER_OPTED_OUT",
	"WHATSAPP_SESSION_WINDOW_CLOSED",
	"WHATSAPP_CHECKOUT_DISABLED",
	"WHATSAPP_INVOICE_OWNERSHIP_MISMATCH",
	"WHATSAPP_INVALID_BUTTON_SIGNATURE",
	"WHATSAPP_CATALOG_SKU_UNMAPPED",
	"WHATSAPP_PROVIDER_ERROR",
] as const;

export type WhatsAppErrorCode = (typeof WHATSAPP_ERROR_CODES)[number];

export type WhatsAppMessageKind = "template" | "text" | "interactive";
export type WhatsAppDeliveryStatus =
	| "queued"
	| "sent"
	| "delivered"
	| "read"
	| "failed";
export type WhatsAppInboundKind =
	| "text"
	| "interactive"
	| "button"
	| "order"
	| "other";

export interface WhatsAppTemplateConfig {
	name: string;
	language: string;
}

export interface WhatsAppCatalogResolutionInput {
	retailerId: string;
	catalogId: string;
	waId: string;
	customerId: string | null;
}

export type WhatsAppFetch = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

export interface CreateWhatsAppCloudClientConfig {
	apiBase?: string | undefined;
	fetchImpl?: WhatsAppFetch | undefined;
}

export interface WhatsAppSendPayload {
	messaging_product: "whatsapp";
	recipient_type: "individual";
	to: string;
	type: "template" | "text" | "interactive";
	template?: {
		name: string;
		language: { code: string };
		components?: Record<string, JsonValue>[];
	};
	text?: {
		body: string;
		preview_url?: boolean;
	};
	interactive?: {
		type: "button";
		body: { text: string };
		action: {
			buttons: {
				type: "reply";
				reply: { id: string; title: string };
			}[];
		};
	};
}

export interface WhatsAppSendResult {
	providerMessageId: string;
}

export interface WhatsAppCloudClient {
	sendMessage(input: {
		accessToken: string;
		phoneNumberId: string;
		apiVersion: string;
		payload: WhatsAppSendPayload;
		signal?: AbortSignal | undefined;
	}): Promise<WhatsAppSendResult>;
}

export interface WhatsAppPluginOptions {
	autoLinkByPhone?: boolean | undefined;
	optOutKeywords?: readonly string[] | undefined;
	optInKeywords?: readonly string[] | undefined;
	checkout?:
		| {
				enabled?: boolean | undefined;
				defaultCurrency?: Currency | undefined;
				catalogOrders?: boolean | undefined;
				resolveCatalogPrice?:
					| ((
							input: WhatsAppCatalogResolutionInput,
					  ) => Promise<string | null> | string | null)
					| undefined;
		  }
		| undefined;
	notifications?:
		| {
				invoiceFinalized?: WhatsAppTemplateConfig | undefined;
				invoicePaid?: WhatsAppTemplateConfig | undefined;
				invoiceVoided?: WhatsAppTemplateConfig | undefined;
				refundSucceeded?: WhatsAppTemplateConfig | undefined;
				usageAlertThresholdReached?: WhatsAppTemplateConfig | undefined;
		  }
		| undefined;
	client?: WhatsAppCloudClient | undefined;
}

export interface ResolvedWhatsAppOptions {
	autoLinkByPhone: boolean;
	optOutKeywords: readonly string[];
	optInKeywords: readonly string[];
	checkout: {
		enabled: boolean;
		defaultCurrency: Currency;
		catalogOrders: boolean;
		resolveCatalogPrice?:
			| ((
					input: WhatsAppCatalogResolutionInput,
			  ) => Promise<string | null> | string | null)
			| undefined;
	};
	notifications: {
		invoiceFinalized?: WhatsAppTemplateConfig | undefined;
		invoicePaid?: WhatsAppTemplateConfig | undefined;
		invoiceVoided?: WhatsAppTemplateConfig | undefined;
		refundSucceeded?: WhatsAppTemplateConfig | undefined;
		usageAlertThresholdReached?: WhatsAppTemplateConfig | undefined;
	};
}

export interface WhatsAppEnvCredentials {
	accessToken: string;
	phoneNumberId: string;
	appSecret: string;
	webhookVerifyToken: string;
	apiVersion: string;
}

export interface WhatsAppCheckoutItem {
	priceId: string;
	quantity?: number | undefined;
}

export interface WhatsAppCustomerLink {
	id: string;
	customerId: string;
	waId: string;
	phoneNumber: string;
	optedIn: boolean;
	lastInboundAt: string | null;
	sessionWindowOpen: boolean;
	createdAt: string;
}

export interface WhatsAppDelivery {
	id: string;
	customerId: string | null;
	toPhone: string;
	messageKind: WhatsAppMessageKind;
	templateName: string | null;
	providerMessageId: string | null;
	status: WhatsAppDeliveryStatus;
	failureCode: string | null;
	createdAt: string;
}

export interface WhatsAppClient {
	links: {
		link(input: {
			customerId: string;
			phoneNumber: string;
		}): Promise<WhatsAppCustomerLink>;
		retrieve(input: {
			customerId?: string | undefined;
			phoneNumber?: string | undefined;
		}): Promise<WhatsAppCustomerLink>;
		optOut(input: { phoneNumber: string }): Promise<WhatsAppCustomerLink>;
		optIn(input: { phoneNumber: string }): Promise<WhatsAppCustomerLink>;
		unlink(input: { customerId: string }): Promise<{ unlinked: boolean }>;
	};
	checkout: {
		promptPayment(input: {
			phoneNumber: string;
			items: readonly WhatsAppCheckoutItem[];
			currency?: Currency | undefined;
			metadata?: Metadata | undefined;
			idempotencyKey: string;
		}): Promise<{
			customerId: string;
			invoiceId: string;
			paymentIntentId: string | null;
		}>;
		payInvoice(input: {
			invoiceId: string;
			phoneNumber?: string | undefined;
			idempotencyKey: string;
		}): Promise<{
			invoiceId: string;
			paymentIntentId: string | null;
		}>;
	};
	messages: {
		sendTemplate(input: {
			to: string;
			template: string;
			language: string;
			bodyParameters?: readonly string[] | undefined;
			buttonPayloads?: readonly string[] | undefined;
			idempotencyKey: string;
		}): Promise<WhatsAppDelivery>;
		sendText(input: {
			to: string;
			body: string;
			idempotencyKey: string;
		}): Promise<WhatsAppDelivery>;
		sendButtons(input: {
			to: string;
			body: string;
			buttons: readonly { id: string; title: string }[];
			idempotencyKey: string;
		}): Promise<WhatsAppDelivery>;
		listDeliveries(input?: {
			customerId?: string | undefined;
			status?: WhatsAppDeliveryStatus | undefined;
			limit?: number | undefined;
			cursor?: string | undefined;
		}): Promise<{ data: WhatsAppDelivery[]; nextCursor: string | null }>;
	};
}

export type WhatsAppWebhookEvents = {
	"whatsapp.message.received": {
		providerMessageId: string;
		waId: string;
		phoneNumber: string;
		customerId: string | null;
		kind: WhatsAppInboundKind;
		text: string | null;
		buttonId: string | null;
	};
	"whatsapp.message.failed": {
		deliveryId: string;
		providerMessageId: string | null;
		toPhone: string;
		failureCode: string;
	};
	"whatsapp.checkout.prompted": {
		customerId: string;
		invoiceId: string;
		paymentIntentId: string | null;
		phoneNumber: string;
	};
	"whatsapp.order.unmapped": {
		providerMessageId: string;
		catalogId: string;
		waId: string;
		customerId: string | null;
		unmappedRetailerIds: string[];
	};
	"whatsapp.customer.opted_out": {
		customerId: string | null;
		waId: string;
		phoneNumber: string;
	};
};

const normalizeKeywordList = (
	keywords: readonly string[] | undefined,
	fallback: readonly string[],
): readonly string[] => {
	const source = keywords ?? fallback;
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of source) {
		const normalized = item.trim().toUpperCase();
		if (normalized.length > 0 && !seen.has(normalized)) {
			seen.add(normalized);
			out.push(normalized);
		}
	}
	return out;
};

const validateTemplateConfig = (
	label: string,
	config: WhatsAppTemplateConfig | undefined,
): WhatsAppTemplateConfig | undefined => {
	if (!config) return undefined;
	const name = config.name.trim();
	const language = config.language.trim();
	if (!name || !language) {
		throw new SenlyError(
			`whatsapp() notifications.${label} requires non-empty name and language.`,
		);
	}
	return { name, language };
};

export const resolveWhatsAppOptions = (
	options: WhatsAppPluginOptions = {},
): ResolvedWhatsAppOptions => {
	const defaultCurrency =
		options.checkout?.defaultCurrency ?? PUBLISHED_CURRENCY;
	if (!publishedCurrencySchema.safeParse(defaultCurrency).success) {
		throw new SenlyError(
			`whatsapp() checkout.defaultCurrency '${String(defaultCurrency)}' is not a valid currency.`,
		);
	}

	return {
		autoLinkByPhone: options.autoLinkByPhone ?? true,
		optOutKeywords: normalizeKeywordList(
			options.optOutKeywords,
			WHATSAPP_DEFAULT_OPT_OUT_KEYWORDS,
		),
		optInKeywords: normalizeKeywordList(
			options.optInKeywords,
			WHATSAPP_DEFAULT_OPT_IN_KEYWORDS,
		),
		checkout: {
			enabled: options.checkout?.enabled ?? true,
			defaultCurrency,
			catalogOrders: options.checkout?.catalogOrders ?? true,
			resolveCatalogPrice: options.checkout?.resolveCatalogPrice,
		},
		notifications: {
			invoiceFinalized: validateTemplateConfig(
				"invoiceFinalized",
				options.notifications?.invoiceFinalized,
			),
			invoicePaid: validateTemplateConfig(
				"invoicePaid",
				options.notifications?.invoicePaid,
			),
			invoiceVoided: validateTemplateConfig(
				"invoiceVoided",
				options.notifications?.invoiceVoided,
			),
			refundSucceeded: validateTemplateConfig(
				"refundSucceeded",
				options.notifications?.refundSucceeded,
			),
			usageAlertThresholdReached: validateTemplateConfig(
				"usageAlertThresholdReached",
				options.notifications?.usageAlertThresholdReached,
			),
		},
	};
};

export const loadWhatsAppEnvCredentials = (): WhatsAppEnvCredentials => {
	const accessToken = getEnvVar("WHATSAPP_ACCESS_TOKEN")?.trim() ?? "";
	const phoneNumberId = getEnvVar("WHATSAPP_PHONE_NUMBER_ID")?.trim() ?? "";
	const appSecret = getEnvVar("WHATSAPP_APP_SECRET")?.trim() ?? "";
	const webhookVerifyToken =
		getEnvVar("WHATSAPP_WEBHOOK_VERIFY_TOKEN")?.trim() ?? "";
	const apiVersion =
		getEnvVar("WHATSAPP_API_VERSION")?.trim() || WHATSAPP_DEFAULT_API_VERSION;

	const missing: string[] = [];
	if (!accessToken) missing.push("WHATSAPP_ACCESS_TOKEN");
	if (!phoneNumberId) missing.push("WHATSAPP_PHONE_NUMBER_ID");
	if (!appSecret) missing.push("WHATSAPP_APP_SECRET");
	if (!webhookVerifyToken) missing.push("WHATSAPP_WEBHOOK_VERIFY_TOKEN");

	if (missing.length > 0) {
		throw new SenlyError(
			`whatsapp() plugin is missing required environment variable(s): ${missing.join(", ")}.`,
		);
	}

	return {
		accessToken,
		phoneNumberId,
		appSecret,
		webhookVerifyToken,
		apiVersion,
	};
};
