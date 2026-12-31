import { ApiError } from "@senly/errors";
import { formatMoney } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import { createSenlyEndpoint } from "@/core/init";
import {
	defineSenlyJob,
	defineSenlyPlugin,
	retryUsageAlert,
	type SenlyPluginContext,
} from "@/core/plugins";
import {
	emitChatCheckoutPrompted,
	createAndPayInvoiceForPhone,
	normalizeChatPhoneNumber,
	payExistingInvoiceForPhone,
} from "@/core/plugins/chat-checkout";
import { resolveUsageAlertRecipient } from "@/core/plugins/usage-alert-retry";
import { unrecoverableError } from "@/core/queue/bullmq";
import {
	type PublishedCurrency as Currency,
	publishedCurrencySchema,
} from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type { PaymentContext } from "@/core/types/context";
import type { Metadata } from "@/core/utils/metadata";
import { metadataSchema } from "@/core/utils/metadata";

import { publishChatEvent, retryChatEvent } from "../chat-events";
import { pluginPaymentContext } from "../link";
import { createWhatsAppCloudClient, WhatsAppProviderApiError } from "./client";
import {
	constantTimeEquals,
	isSignedPayButtonPayload,
	phoneToWaId,
	signPayButtonPayload,
	verifyMetaHubSignature,
	verifyPayButtonPayload,
} from "./crypto";
import { whatsappErrors } from "./errors";
import { whatsappEvents } from "./events";
import { whatsappTables } from "./schema";
import {
	applyDeliveryStatusWebhook,
	autoLinkCustomer,
	createOrGetDelivery,
	deleteLinkByCustomerId,
	findDeliveryById,
	findLinkByCustomerId,
	findLinkByPhone,
	isSessionWindowOpen,
	listDeliveries,
	markDeliveryFailed,
	markDeliverySent,
	recordInboundEventOnce,
	setLinkOptInStatus,
	type StoredWhatsAppDelivery,
	toPublicDelivery,
	touchLinkInbound,
	transitionUsageRetry,
	upsertCustomerLink,
} from "./store";
import {
	loadWhatsAppEnvCredentials,
	resolveWhatsAppOptions,
	WHATSAPP_ERROR_CODES,
	type WhatsAppCatalogResolutionInput,
	type WhatsAppCheckoutItem,
	type WhatsAppClient,
	type WhatsAppCloudClient,
	type WhatsAppCustomerLink,
	type WhatsAppDelivery,
	type WhatsAppDeliveryStatus,
	type WhatsAppInboundKind,
	type WhatsAppPluginOptions,
	type WhatsAppSendPayload,
	type WhatsAppTemplateConfig,
	type WhatsAppWebhookEvents,
} from "./types";

export { createWhatsAppCloudClient, WhatsAppProviderApiError } from "./client";
export {
	computeMetaHubSignature,
	signPayButtonPayload,
	verifyMetaHubSignature,
	verifyPayButtonPayload,
} from "./crypto";
export { whatsappErrors } from "./errors";
export { whatsappEvents } from "./events";
export {
	whatsappCustomerLinksSchema,
	whatsappDeliveriesSchema,
	whatsappInboundEventsSchema,
	whatsappTables,
} from "./schema";
export {
	WHATSAPP_ERROR_CODES,
	type WhatsAppCatalogResolutionInput,
	type WhatsAppCheckoutItem,
	type WhatsAppClient,
	type WhatsAppCloudClient,
	type WhatsAppCustomerLink,
	type WhatsAppDelivery,
	type WhatsAppDeliveryStatus,
	type WhatsAppInboundKind,
	type WhatsAppPluginOptions,
	type WhatsAppSendPayload,
	type WhatsAppTemplateConfig,
	type WhatsAppWebhookEvents,
};

export const WHATSAPP_JOB_SEND_OUTBOUND = "sendOutboundMessage";
export const WHATSAPP_JOB_EXECUTE_SIGNED_PAY = "executeSignedPayAction";
export const WHATSAPP_JOB_PROCESS_CATALOG_ORDER = "processCatalogOrder";

interface SendOutboundJobPayload {
	deliveryId: string;
}

interface ExecuteSignedPayJobPayload {
	invoiceId: string;
	waId: string;
	phoneNumber: string;
	customerId: string;
	providerMessageId: string;
}

interface ProcessCatalogOrderJobPayload {
	waId: string;
	phoneNumber: string;
	customerId: string | null;
	catalogId: string;
	providerMessageId: string;
	items: { priceId: string; quantity: number }[];
}

const checkoutItemSchema = z.object({
	priceId: z.string().trim().min(1),
	quantity: z.number().int().positive().optional(),
});

const currencySchema = z
	.string()
	.trim()
	.transform((val) => val.toUpperCase())
	.pipe(publishedCurrencySchema);

const deliveryStatusSchema = z.enum([
	"queued",
	"sent",
	"delivered",
	"read",
	"failed",
]);

const metaStatusItemSchema = z.object({
	id: z.string().min(1),
	status: z.enum(["sent", "delivered", "read", "failed"]),
	errors: z
		.array(
			z.object({
				code: z.union([z.number(), z.string()]).optional(),
				title: z.string().optional(),
				message: z.string().optional(),
			}),
		)
		.optional(),
});

const metaOrderItemSchema = z.object({
	product_retailer_id: z.string().min(1),
	quantity: z.coerce.number().int().positive(),
});

const metaMessageItemSchema = z.object({
	id: z.string().min(1),
	from: z.string().min(1),
	// A malformed timestamp must not discard other messages in this batch.
	timestamp: z.union([z.string(), z.number()]).catch("").optional(),
	type: z.string().optional(),
	text: z.object({ body: z.string() }).optional(),
	button: z
		.object({
			text: z.string().optional(),
			payload: z.string().optional(),
		})
		.optional(),
	interactive: z
		.object({
			type: z.string().optional(),
			button_reply: z
				.object({
					id: z.string(),
					title: z.string().optional(),
				})
				.optional(),
			list_reply: z
				.object({
					id: z.string(),
					title: z.string().optional(),
				})
				.optional(),
		})
		.optional(),
	order: z
		.object({
			catalog_id: z.string().min(1),
			product_items: z.array(metaOrderItemSchema).min(1),
		})
		.optional(),
});

const metaWebhookPayloadSchema = z.object({
	entry: z
		.array(
			z.object({
				changes: z
					.array(
						z.object({
							value: z
								.object({
									statuses: z.array(metaStatusItemSchema).optional(),
									messages: z.array(metaMessageItemSchema).optional(),
								})
								.optional(),
						}),
					)
					.optional(),
			}),
		)
		.optional(),
});

const formatMinorAmount = (amount: number, currency: string): string =>
	formatMoney({ amount, currency }, "en-KE", { useGrouping: false });

const buildTemplatePayload = (input: {
	toWaId: string;
	template: string;
	language: string;
	bodyParameters?: readonly string[] | undefined;
	buttonPayloads?: readonly string[] | undefined;
}): WhatsAppSendPayload => {
	const components: Record<
		string,
		string | number | boolean | null | Record<string, string>[]
	>[] = [];
	if (input.bodyParameters && input.bodyParameters.length > 0) {
		components.push({
			type: "body",
			parameters: input.bodyParameters.map((text) => ({
				type: "text",
				text,
			})),
		});
	}
	if (input.buttonPayloads && input.buttonPayloads.length > 0) {
		input.buttonPayloads.forEach((payload, index) => {
			components.push({
				type: "button",
				sub_type: "quick_reply",
				index: String(index),
				parameters: [{ type: "payload", payload }],
			});
		});
	}
	const template: NonNullable<WhatsAppSendPayload["template"]> = {
		name: input.template,
		language: { code: input.language },
	};
	if (components.length > 0) {
		template.components = components;
	}
	return {
		messaging_product: "whatsapp",
		recipient_type: "individual",
		to: input.toWaId,
		type: "template",
		template,
	};
};

const requireNormalizedPhone = (raw: string): string => {
	const normalized = normalizeChatPhoneNumber(raw);
	if (!normalized) {
		throw whatsappErrors.invalidPhone();
	}
	return normalized;
};

interface ClassifiedInboundMessage {
	kind: WhatsAppInboundKind;
	text: string | null;
	buttonId: string | null;
}

const classifyInboundKind = (
	msg: z.infer<typeof metaMessageItemSchema>,
): ClassifiedInboundMessage => {
	if (msg.order || msg.type === "order") {
		return { kind: "order", text: null, buttonId: null };
	}
	if (msg.button || msg.type === "button") {
		return {
			kind: "button",
			text: msg.button?.text ?? null,
			buttonId: msg.button?.payload ?? null,
		};
	}
	if (msg.interactive || msg.type === "interactive") {
		const reply = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
		return {
			kind: "interactive",
			text: reply?.title ?? null,
			buttonId: reply?.id ?? null,
		};
	}
	if (msg.text || msg.type === "text") {
		return {
			kind: "text",
			text: msg.text?.body ?? null,
			buttonId: null,
		};
	}
	return { kind: "other", text: null, buttonId: null };
};

const resolveCatalogPriceId = async (
	ctx: SenlyPluginContext,
	resolved: ReturnType<typeof resolveWhatsAppOptions>,
	input: WhatsAppCatalogResolutionInput,
): Promise<string | null> => {
	if (resolved.checkout.resolveCatalogPrice) {
		const fromCallback = await resolved.checkout.resolveCatalogPrice(input);
		if (fromCallback) {
			const price = await ctx.internalAdapter.findPriceById(fromCallback);
			return price?.active ? price.id : null;
		}
	}

	const rows = await ctx.adapter.findMany({
		model: "prices",
		where: [{ field: "active", value: true }],
	});
	const priceRowSchema = z.object({
		id: z.string(),
		metadata: z.record(z.string(), z.unknown()).nullable().optional(),
	});
	for (const row of rows) {
		const parsed = priceRowSchema.safeParse(row);
		if (!parsed.success) continue;
		const retailerId = parsed.data.metadata?.whatsapp_retailer_id;
		if (retailerId === input.retailerId) {
			return parsed.data.id.startsWith("price_")
				? parsed.data.id
				: `price_${parsed.data.id}`;
		}
	}
	return null;
};

export const whatsapp = (options: WhatsAppPluginOptions = {}) => {
	const resolvedOptions = resolveWhatsAppOptions(options);
	const usageTemplate =
		resolvedOptions.notifications.usageAlertThresholdReached;
	const cloudClient: WhatsAppCloudClient =
		options.client ?? createWhatsAppCloudClient();

	let cachedCredentials: ReturnType<typeof loadWhatsAppEnvCredentials> | null =
		null;

	const getCredentials = () => {
		if (!cachedCredentials) {
			cachedCredentials = loadWhatsAppEnvCredentials();
		}
		return cachedCredentials;
	};

	const consentKeyword = (kind: WhatsAppInboundKind, text: string | null) => {
		if (kind !== "text" || !text) return;
		const keyword = text.trim().toUpperCase();
		if (resolvedOptions.optOutKeywords.includes(keyword)) return "opt-out";
		if (resolvedOptions.optInKeywords.includes(keyword)) return "opt-in";
	};

	const enqueueDelivery = async (
		ctx: SenlyPluginContext,
		input: {
			customerId: string | null;
			normalizedPhone: string;
			messageKind: "template" | "text" | "interactive";
			templateName?: string | null | undefined;
			payload: WhatsAppSendPayload;
			idempotencyKey: string;
		},
	): Promise<WhatsAppDelivery> => {
		const { delivery, created } = await createOrGetDelivery(
			ctx.adapter,
			{
				customerId: input.customerId,
				toPhone: input.normalizedPhone,
				messageKind: input.messageKind,
				templateName: input.templateName,
				payload: input.payload,
				idempotencyKey: input.idempotencyKey,
			},
			now(),
		);
		if (created || delivery.status === "queued") {
			await ctx.jobs.enqueue<SendOutboundJobPayload>(
				WHATSAPP_JOB_SEND_OUTBOUND,
				{ deliveryId: delivery.id },
				{
					jobId: `wa-send-${delivery.id}`,
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
				},
			);
		}
		return toPublicDelivery(delivery);
	};

	const failDelivery = async (
		jobCtx: SenlyPluginContext,
		target: WhatsAppDelivery | { pendingUsageKey: string },
		failureCode: string,
		message: string,
	) => {
		const delivery = await markDeliveryFailed(
			jobCtx.adapter,
			target,
			failureCode,
			message,
			now(),
		);
		if (!delivery) return;
		await publishChatEvent(
			jobCtx,
			whatsappEvents.messageFailed.name,
			{
				deliveryId: delivery.id,
				providerMessageId: delivery.providerMessageId,
				toPhone: delivery.toPhone,
				failureCode,
			},
			{
				objectType: "whatsapp_delivery",
				objectId: delivery.id,
				idempotencyKey: `wa:failed:${delivery.id}`,
			},
		);
	};

	const submitDelivery = async (
		ctx: SenlyPluginContext,
		delivery: StoredWhatsAppDelivery,
		signal?: AbortSignal,
	) => {
		const link = await findLinkByPhone(ctx.adapter, delivery.toPhone, now());
		if (
			delivery.customerId &&
			(link?.customerId !== delivery.customerId ||
				link.waId !== delivery.payload.to)
		) {
			return failDelivery(
				ctx,
				delivery,
				"WHATSAPP_LINK_NOT_FOUND",
				"Recipient link changed before delivery",
			);
		}
		if (link && !link.optedIn) {
			return failDelivery(
				ctx,
				delivery,
				"WHATSAPP_CUSTOMER_OPTED_OUT",
				"Recipient opted out before delivery",
			);
		}
		if (delivery.messageKind !== "template" && !link?.sessionWindowOpen) {
			return failDelivery(
				ctx,
				delivery,
				"WHATSAPP_SESSION_WINDOW_CLOSED",
				"Messaging window closed before delivery",
			);
		}
		const creds = getCredentials();
		signal?.throwIfAborted();
		const sent = await cloudClient.sendMessage({
			accessToken: creds.accessToken,
			phoneNumberId: creds.phoneNumberId,
			apiVersion: creds.apiVersion,
			payload: delivery.payload,
			...(signal && { signal }),
		});
		await markDeliverySent(
			ctx.adapter,
			delivery.id,
			sent.providerMessageId,
			now(),
		);
	};

	const resolveHookTarget = async (
		ctx: SenlyPluginContext,
		customer: { id: string; phone_number?: string | null } | null,
	): Promise<WhatsAppCustomerLink | null> => {
		if (!customer) return null;
		const at = now();
		const existing = await findLinkByCustomerId(ctx.adapter, customer.id, at);
		if (existing) {
			return existing.optedIn ? existing : null;
		}
		if (!resolvedOptions.autoLinkByPhone || !customer.phone_number) {
			return null;
		}
		const normalized = normalizeChatPhoneNumber(customer.phone_number);
		if (!normalized) return null;
		const link = await autoLinkCustomer(
			ctx.adapter,
			{ customerId: customer.id, normalizedPhone: normalized },
			at,
		);
		return link?.optedIn ? link : null;
	};

	const runPromptPayment = async (
		paymentCtx: PaymentContext,
		ctx: SenlyPluginContext,
		input: {
			phoneNumber: string;
			items: readonly WhatsAppCheckoutItem[];
			currency?: Currency | undefined;
			metadata?: Metadata | undefined;
			customerId?: string | undefined;
			externalReference?: string | undefined;
			idempotencyKey: string;
		},
	) => {
		if (!resolvedOptions.checkout.enabled) {
			throw whatsappErrors.checkoutDisabled();
		}
		const normalizedPhone = requireNormalizedPhone(input.phoneNumber);
		const existingLink = await findLinkByPhone(
			ctx.adapter,
			normalizedPhone,
			now(),
		);
		const customerId = input.customerId ?? existingLink?.customerId;

		const result = await createAndPayInvoiceForPhone(paymentCtx, ctx, {
			normalizedPhone,
			items: input.items,
			currency: input.currency ?? resolvedOptions.checkout.defaultCurrency,
			metadata: input.metadata,
			customerId,
			externalReference: input.externalReference
				? { reference: input.externalReference, status: "prompted" }
				: undefined,
			idempotencyKey: input.idempotencyKey,
		});

		if (!existingLink) {
			await autoLinkCustomer(
				ctx.adapter,
				{ customerId: result.customerId, normalizedPhone },
				now(),
			);
		}

		await emitChatCheckoutPrompted(
			ctx,
			whatsappEvents.checkoutPrompted.name,
			{
				customerId: result.customerId,
				invoiceId: result.invoiceId,
				paymentIntentId: result.paymentIntentId,
				phoneNumber: normalizedPhone,
			},
			`wa:prompt:${input.idempotencyKey}`,
		);

		return result;
	};

	const runPayInvoice = async (
		paymentCtx: PaymentContext,
		ctx: SenlyPluginContext,
		input: {
			invoiceId: string;
			phoneNumber?: string | undefined;
			expectedCustomerId?: string | undefined;
			idempotencyKey: string;
		},
	) => {
		if (!resolvedOptions.checkout.enabled) {
			throw whatsappErrors.checkoutDisabled();
		}

		const invoice = await ctx.internalAdapter.findInvoiceById(input.invoiceId);
		if (!invoice) {
			throw new ApiError(
				`No invoice found with id: '${input.invoiceId}'`,
				"INVOICE_NOT_FOUND",
				404,
			);
		}

		if (
			input.expectedCustomerId &&
			invoice.customer_id !== input.expectedCustomerId
		) {
			throw whatsappErrors.invoiceOwnershipMismatch();
		}

		let normalizedPhone: string | null = null;
		if (input.phoneNumber) {
			normalizedPhone = requireNormalizedPhone(input.phoneNumber);
			const linkForPhone = await findLinkByPhone(
				ctx.adapter,
				normalizedPhone,
				now(),
			);
			if (linkForPhone && linkForPhone.customerId !== invoice.customer_id) {
				throw whatsappErrors.invoiceOwnershipMismatch();
			}
		} else {
			const link = await findLinkByCustomerId(
				ctx.adapter,
				invoice.customer_id,
				now(),
			);
			if (link) {
				normalizedPhone = link.phoneNumber;
			} else {
				const customer = await ctx.internalAdapter.findCustomerById(
					invoice.customer_id,
				);
				normalizedPhone = customer?.phone_number
					? normalizeChatPhoneNumber(customer.phone_number)
					: null;
			}
		}

		if (!normalizedPhone) {
			throw whatsappErrors.linkNotFound();
		}

		const paid = await payExistingInvoiceForPhone(paymentCtx, ctx, {
			invoiceId: input.invoiceId,
			normalizedPhone,
			expectedCustomerId: invoice.customer_id,
			idempotencyKey: input.idempotencyKey,
		});

		await emitChatCheckoutPrompted(
			ctx,
			whatsappEvents.checkoutPrompted.name,
			{
				customerId: paid.customerId,
				invoiceId: paid.invoiceId,
				paymentIntentId: paid.paymentIntentId,
				phoneNumber: normalizedPhone,
			},
			`wa:payinv:${input.idempotencyKey}`,
		);

		return {
			invoiceId: paid.invoiceId,
			paymentIntentId: paid.paymentIntentId,
		};
	};

	return defineSenlyPlugin({
		id: "whatsapp",
		version: "1.0.0",
		namespace: "whatsapp",
		schema: { tables: whatsappTables },
		events: whatsappEvents,

		init: () => {
			getCredentials();
		},

		usageAlertCancelled: (idempotencyKey, ctx) =>
			failDelivery(
				ctx,
				{ pendingUsageKey: `wa:usage:${idempotencyKey}` },
				"WHATSAPP_USAGE_ALERT_CANCELLED",
				"This usage alert no longer applies.",
			),

		usageAlert: usageTemplate
			? async (
					{ customerId, text, signal, idempotencyKey, finalAttempt },
					ctx,
				) => {
					const pendingUsageKey = `wa:usage:${idempotencyKey}`;
					let link: WhatsAppCustomerLink | null;
					try {
						link = await resolveUsageAlertRecipient(signal, () =>
							findLinkByCustomerId(ctx.adapter, customerId, now()),
						);
					} catch (error) {
						if (finalAttempt)
							await failDelivery(
								ctx,
								{ pendingUsageKey },
								"WHATSAPP_LOOKUP_FAILED",
								"Could not confirm the recipient.",
							);
						throw error;
					}
					if (
						!link ||
						link.customerId !== customerId ||
						normalizeChatPhoneNumber(link.phoneNumber) !== link.waId
					)
						return failDelivery(
							ctx,
							{ pendingUsageKey },
							"WHATSAPP_LINK_NOT_FOUND",
							"Recipient link changed before delivery",
						);
					if (!link.optedIn)
						return failDelivery(
							ctx,
							{ pendingUsageKey },
							"WHATSAPP_CUSTOMER_OPTED_OUT",
							"Recipient opted out before delivery",
						);
					const { delivery, created } = await createOrGetDelivery(
						ctx.adapter,
						{
							customerId,
							toPhone: link.phoneNumber,
							messageKind: "template",
							templateName: usageTemplate.name,
							payload: buildTemplatePayload({
								toWaId: link.waId,
								template: usageTemplate.name,
								language: usageTemplate.language,
								bodyParameters: [text.replace(/\s+/g, " ").trim()],
							}),
							idempotencyKey: pendingUsageKey,
						},
						now(),
					);
					if (
						!created &&
						(delivery.customerId !== customerId ||
							delivery.status !== "queued" ||
							!(await transitionUsageRetry(
								ctx.adapter,
								delivery.id,
								"claim",
								now(),
							)))
					)
						return;
					try {
						await submitDelivery(ctx, delivery, signal);
					} catch (error) {
						if (
							error instanceof WhatsAppProviderApiError &&
							error.rateLimited &&
							error.retryable
						) {
							if (finalAttempt) {
								await failDelivery(
									ctx,
									delivery,
									"WHATSAPP_RATE_LIMITED",
									"WhatsApp rejected the message due to rate limits.",
								);
							} else if (
								!(await transitionUsageRetry(
									ctx.adapter,
									delivery.id,
									"defer",
									now(),
								))
							) {
								return;
							}
							throw retryUsageAlert(error.retryAfterMs);
						}
						await failDelivery(
							ctx,
							delivery,
							"WHATSAPP_SEND_ERROR",
							"WhatsApp delivery could not be confirmed.",
						);
						throw error;
					}
				}
			: undefined,

		hooks: {
			onInvoiceFinalized: async ({ invoiceId, invoice, customer }, ctx) => {
				const template = resolvedOptions.notifications.invoiceFinalized;
				if (!template || invoice.amount_due <= 0) return;
				const link = await resolveHookTarget(ctx, customer);
				if (!link) return;

				const signedPayPayload = signPayButtonPayload(
					invoiceId,
					ctx.secret,
					now(),
				);
				const payload = buildTemplatePayload({
					toWaId: link.waId,
					template: template.name,
					language: template.language,
					bodyParameters: [
						invoice.number ?? invoiceId,
						formatMinorAmount(invoice.amount_due, invoice.currency),
					],
					buttonPayloads: [signedPayPayload],
				});

				await enqueueDelivery(ctx, {
					customerId: link.customerId,
					normalizedPhone: link.phoneNumber,
					messageKind: "template",
					templateName: template.name,
					payload,
					idempotencyKey: `wa:inv_finalized:${invoiceId}`,
				});
			},

			onInvoicePaid: async ({ invoiceId, invoice, customer }, ctx) => {
				const template = resolvedOptions.notifications.invoicePaid;
				if (!template) return;
				const link = await resolveHookTarget(ctx, customer);
				if (!link) return;

				const payload = buildTemplatePayload({
					toWaId: link.waId,
					template: template.name,
					language: template.language,
					bodyParameters: [
						invoice.number ?? invoiceId,
						formatMinorAmount(
							invoice.amount_paid || invoice.total,
							invoice.currency,
						),
					],
				});

				await enqueueDelivery(ctx, {
					customerId: link.customerId,
					normalizedPhone: link.phoneNumber,
					messageKind: "template",
					templateName: template.name,
					payload,
					idempotencyKey: `wa:inv_paid:${invoiceId}`,
				});
			},

			onInvoiceVoided: async ({ invoiceId, invoice, customer }, ctx) => {
				const template = resolvedOptions.notifications.invoiceVoided;
				if (!template) return;
				const link = await resolveHookTarget(ctx, customer);
				if (!link) return;

				const payload = buildTemplatePayload({
					toWaId: link.waId,
					template: template.name,
					language: template.language,
					bodyParameters: [invoice.number ?? invoiceId],
				});

				await enqueueDelivery(ctx, {
					customerId: link.customerId,
					normalizedPhone: link.phoneNumber,
					messageKind: "template",
					templateName: template.name,
					payload,
					idempotencyKey: `wa:inv_voided:${invoiceId}`,
				});
			},

			onRefundSucceeded: async ({ refundId, refund, customer }, ctx) => {
				const template = resolvedOptions.notifications.refundSucceeded;
				if (!template) return;
				const link = await resolveHookTarget(ctx, customer);
				if (!link) return;

				const payload = buildTemplatePayload({
					toWaId: link.waId,
					template: template.name,
					language: template.language,
					bodyParameters: [
						refundId,
						formatMinorAmount(refund.amount, refund.currency),
					],
				});

				await enqueueDelivery(ctx, {
					customerId: link.customerId,
					normalizedPhone: link.phoneNumber,
					messageKind: "template",
					templateName: template.name,
					payload,
					idempotencyKey: `wa:refund:${refundId}`,
				});
			},
		},

		jobs: () => ({
			retryChatEvent,
			[WHATSAPP_JOB_SEND_OUTBOUND]: defineSenlyJob<SendOutboundJobPayload>({
				onFailed: async ({ deliveryId }, error, jobCtx) => {
					const delivery = await findDeliveryById(jobCtx.adapter, deliveryId);
					if (delivery?.status === "queued") {
						await failDelivery(
							jobCtx,
							delivery,
							error instanceof WhatsAppProviderApiError
								? error.failureCode
								: "RETRIES_EXHAUSTED",
							error.message,
						);
					}
				},
				handler: async ({ deliveryId }, jobCtx) => {
					const delivery = await findDeliveryById(jobCtx.adapter, deliveryId);
					if (!delivery || delivery.status !== "queued") return;

					try {
						await submitDelivery(jobCtx, delivery);
					} catch (error) {
						if (error instanceof WhatsAppProviderApiError && !error.retryable) {
							await failDelivery(
								jobCtx,
								delivery,
								error.failureCode,
								error.message,
							);
							throw unrecoverableError(error.message);
						}
						throw error;
					}
				},
			}),

			[WHATSAPP_JOB_EXECUTE_SIGNED_PAY]:
				defineSenlyJob<ExecuteSignedPayJobPayload>({
					handler: async (payload, jobCtx) => {
						await runPayInvoice(pluginPaymentContext(jobCtx), jobCtx, {
							invoiceId: payload.invoiceId,
							phoneNumber: payload.phoneNumber,
							expectedCustomerId: payload.customerId,
							idempotencyKey: `wa:btn:${payload.providerMessageId}`,
						});
					},
				}),

			[WHATSAPP_JOB_PROCESS_CATALOG_ORDER]:
				defineSenlyJob<ProcessCatalogOrderJobPayload>({
					handler: async (payload, jobCtx) => {
						await runPromptPayment(pluginPaymentContext(jobCtx), jobCtx, {
							phoneNumber: payload.phoneNumber,
							items: payload.items,
							customerId: payload.customerId ?? undefined,
							metadata: {
								whatsapp_catalog_id: payload.catalogId,
								whatsapp_message_id: payload.providerMessageId,
							},
							externalReference: payload.providerMessageId,
							idempotencyKey: `wa:order:${payload.providerMessageId}`,
						});
					},
				}),
		}),

		endpoints: (ctx) => {
			const webhookRateLimit = ctx.rateLimit({
				max: 240,
				window: 60,
				key: "plugin:whatsapp:webhook",
			});

			return {
				links: {
					link: createSenlyEndpoint(
						"/whatsapp/links",
						{
							method: "POST",
							body: z.object({
								customerId: z.string().trim().min(1),
								phoneNumber: z.string().trim().min(1),
							}),
						},
						async ({ body }) => {
							const normalizedPhone = requireNormalizedPhone(body.phoneNumber);
							return upsertCustomerLink(
								ctx.adapter,
								{
									customerId: body.customerId,
									normalizedPhone,
								},
								now(),
							);
						},
					),

					retrieve: createSenlyEndpoint(
						"/whatsapp/links/retrieve",
						{
							method: "GET",
							query: z.object({
								customerId: z.string().trim().min(1).optional(),
								phoneNumber: z.string().trim().min(1).optional(),
							}),
						},
						async ({ query }) => {
							const at = now();
							let link: WhatsAppCustomerLink | null = null;
							if (query.customerId) {
								link = await findLinkByCustomerId(
									ctx.adapter,
									query.customerId,
									at,
								);
							} else if (query.phoneNumber) {
								const normalized = requireNormalizedPhone(query.phoneNumber);
								link = await findLinkByPhone(ctx.adapter, normalized, at);
							}
							if (!link) {
								throw whatsappErrors.linkNotFound();
							}
							return link;
						},
					),

					optOut: createSenlyEndpoint(
						"/whatsapp/links/opt-out",
						{
							method: "POST",
							body: z.object({ phoneNumber: z.string().trim().min(1) }),
						},
						async ({ body }) => {
							const normalized = requireNormalizedPhone(body.phoneNumber);
							const updated = await setLinkOptInStatus(
								ctx.adapter,
								normalized,
								false,
								now(),
							);
							await ctx.events.emit(whatsappEvents.customerOptedOut.name, {
								customerId: updated.customerId,
								waId: updated.waId,
								phoneNumber: updated.phoneNumber,
							});
							return updated;
						},
					),

					optIn: createSenlyEndpoint(
						"/whatsapp/links/opt-in",
						{
							method: "POST",
							body: z.object({ phoneNumber: z.string().trim().min(1) }),
						},
						async ({ body }) => {
							const normalized = requireNormalizedPhone(body.phoneNumber);
							return setLinkOptInStatus(ctx.adapter, normalized, true, now());
						},
					),

					unlink: createSenlyEndpoint(
						"/whatsapp/links/unlink",
						{
							method: "POST",
							body: z.object({ customerId: z.string().trim().min(1) }),
						},
						async ({ body }) =>
							deleteLinkByCustomerId(ctx.adapter, body.customerId),
					),
				},

				checkout: {
					promptPayment: createSenlyEndpoint(
						"/whatsapp/checkout/prompt",
						{
							method: "POST",
							body: z.object({
								phoneNumber: z.string().trim().min(1),
								items: z.array(checkoutItemSchema).min(1),
								currency: currencySchema.optional(),
								metadata: metadataSchema.optional(),
								idempotencyKey: z.string().trim().min(1).max(255),
							}),
						},
						async (reqCtx) => {
							return runPromptPayment(reqCtx.context, ctx, reqCtx.body);
						},
					),

					payInvoice: createSenlyEndpoint(
						"/whatsapp/checkout/pay-invoice",
						{
							method: "POST",
							body: z.object({
								invoiceId: z.string().trim().min(1),
								phoneNumber: z.string().trim().min(1).optional(),
								idempotencyKey: z.string().trim().min(1).max(255),
							}),
						},
						async (reqCtx) => {
							return runPayInvoice(reqCtx.context, ctx, reqCtx.body);
						},
					),
				},

				messages: {
					sendTemplate: createSenlyEndpoint(
						"/whatsapp/messages/template",
						{
							method: "POST",
							body: z.object({
								to: z.string().trim().min(1),
								template: z.string().trim().min(1),
								language: z.string().trim().min(1),
								bodyParameters: z.array(z.string()).optional(),
								buttonPayloads: z.array(z.string()).optional(),
								idempotencyKey: z.string().trim().min(1).max(255),
							}),
						},
						async ({ body }) => {
							const normalized = requireNormalizedPhone(body.to);
							const link = await findLinkByPhone(
								ctx.adapter,
								normalized,
								now(),
							);
							if (link && !link.optedIn) {
								throw whatsappErrors.customerOptedOut();
							}
							const payload = buildTemplatePayload({
								toWaId: phoneToWaId(normalized),
								template: body.template,
								language: body.language,
								bodyParameters: body.bodyParameters,
								buttonPayloads: body.buttonPayloads,
							});
							return enqueueDelivery(ctx, {
								customerId: link?.customerId ?? null,
								normalizedPhone: normalized,
								messageKind: "template",
								templateName: body.template,
								payload,
								idempotencyKey: body.idempotencyKey,
							});
						},
					),

					sendText: createSenlyEndpoint(
						"/whatsapp/messages/text",
						{
							method: "POST",
							body: z.object({
								to: z.string().trim().min(1),
								body: z.string().min(1).max(4096),
								idempotencyKey: z.string().trim().min(1).max(255),
							}),
						},
						async ({ body }) => {
							const at = now();
							const normalized = requireNormalizedPhone(body.to);
							const link = await findLinkByPhone(ctx.adapter, normalized, at);
							if (link && !link.optedIn) {
								throw whatsappErrors.customerOptedOut();
							}
							if (!link || !isSessionWindowOpen(link.lastInboundAt, at)) {
								throw whatsappErrors.sessionWindowClosed();
							}
							return enqueueDelivery(ctx, {
								customerId: link.customerId,
								normalizedPhone: normalized,
								messageKind: "text",
								payload: {
									messaging_product: "whatsapp",
									recipient_type: "individual",
									to: phoneToWaId(normalized),
									type: "text",
									text: { body: body.body },
								},
								idempotencyKey: body.idempotencyKey,
							});
						},
					),

					sendButtons: createSenlyEndpoint(
						"/whatsapp/messages/buttons",
						{
							method: "POST",
							body: z.object({
								to: z.string().trim().min(1),
								body: z.string().min(1).max(1024),
								buttons: z
									.array(
										z.object({
											id: z.string().min(1).max(256),
											title: z.string().min(1).max(20),
										}),
									)
									.min(1)
									.max(3),
								idempotencyKey: z.string().trim().min(1).max(255),
							}),
						},
						async ({ body }) => {
							const at = now();
							const normalized = requireNormalizedPhone(body.to);
							const link = await findLinkByPhone(ctx.adapter, normalized, at);
							if (link && !link.optedIn) {
								throw whatsappErrors.customerOptedOut();
							}
							if (!link || !isSessionWindowOpen(link.lastInboundAt, at)) {
								throw whatsappErrors.sessionWindowClosed();
							}
							return enqueueDelivery(ctx, {
								customerId: link.customerId,
								normalizedPhone: normalized,
								messageKind: "interactive",
								payload: {
									messaging_product: "whatsapp",
									recipient_type: "individual",
									to: phoneToWaId(normalized),
									type: "interactive",
									interactive: {
										type: "button",
										body: { text: body.body },
										action: {
											buttons: body.buttons.map((btn) => ({
												type: "reply",
												reply: { id: btn.id, title: btn.title },
											})),
										},
									},
								},
								idempotencyKey: body.idempotencyKey,
							});
						},
					),

					listDeliveries: createSenlyEndpoint(
						"/whatsapp/messages/deliveries",
						{
							method: "GET",
							query: z.object({
								customerId: z.string().trim().min(1).optional(),
								status: deliveryStatusSchema.optional(),
								limit: z.coerce.number().int().min(1).max(100).optional(),
								cursor: z.string().optional(),
							}),
						},
						async ({ query }) => listDeliveries(ctx.adapter, query),
					),
				},

				webhookVerify: createSenlyEndpoint(
					"/whatsapp/webhook",
					{
						method: "GET",
						metadata: { scope: "http", public: true },
						use: [webhookRateLimit],
						query: z.object({
							"hub.mode": z.string().optional(),
							"hub.verify_token": z.string().optional(),
							"hub.challenge": z.string().optional(),
						}),
					},
					async ({ query }) => {
						const creds = getCredentials();
						const mode = query["hub.mode"];
						const token = query["hub.verify_token"];
						const challenge = query["hub.challenge"];
						if (
							mode !== "subscribe" ||
							!token ||
							!challenge ||
							!constantTimeEquals(token, creds.webhookVerifyToken)
						) {
							throw whatsappErrors.webhookUnauthorized();
						}
						return new Response(challenge, {
							status: 200,
							headers: { "content-type": "text/plain" },
						});
					},
				),

				webhookReceive: createSenlyEndpoint(
					"/whatsapp/webhook",
					{
						method: "POST",
						disableBody: true,
						metadata: { scope: "http", public: true },
						use: [webhookRateLimit],
					},
					async (reqCtx) => {
						const creds = getCredentials();
						const request = reqCtx.request;
						if (!request) {
							throw whatsappErrors.webhookUnauthorized();
						}
						const rawBody = await request.text();
						const signature = request.headers.get("x-hub-signature-256");
						if (!verifyMetaHubSignature(rawBody, signature, creds.appSecret)) {
							throw whatsappErrors.webhookUnauthorized();
						}

						let parsedRaw: unknown;
						try {
							parsedRaw = JSON.parse(rawBody);
						} catch {
							return { received: true };
						}

						const parsed = metaWebhookPayloadSchema.safeParse(parsedRaw);
						if (!parsed.success) {
							return { received: true };
						}

						const at = now();
						for (const entry of parsed.data.entry ?? []) {
							for (const change of entry.changes ?? []) {
								const value = change.value;
								if (!value) continue;

								for (const st of value.statuses ?? []) {
									await runWithTransaction(
										ctx.adapter,
										async () => {
											const firstError = st.errors?.[0];
											const applied = await applyDeliveryStatusWebhook(
												ctx.adapter,
												{
													providerMessageId: st.id,
													status: st.status,
													failureCode:
														firstError?.code !== undefined
															? String(firstError.code)
															: null,
													failureMessage:
														firstError?.message ?? firstError?.title ?? null,
												},
												at,
											);
											if (applied?.transitioned && st.status === "failed") {
												await ctx.events.emit(
													whatsappEvents.messageFailed.name,
													{
														deliveryId: applied.delivery.id,
														providerMessageId:
															applied.delivery.providerMessageId,
														toPhone: applied.delivery.toPhone,
														failureCode:
															applied.delivery.failureCode ?? "PROVIDER_FAILED",
													},
													{
														objectType: "whatsapp_delivery",
														objectId: applied.delivery.id,
														idempotencyKey: `wa:wh_failed:${applied.delivery.id}:${st.id}`,
													},
												);
											}
										},
										{ requireTransaction: true },
									);
								}

								for (const msg of value.messages ?? []) {
									await runWithTransaction(
										ctx.adapter,
										async () => {
											const { kind, text, buttonId } = classifyInboundKind(msg);
											const isNew = await recordInboundEventOnce(
												ctx.adapter,
												{
													providerMessageId: msg.id,
													waId: msg.from,
													eventKind: kind,
												},
												at,
											);
											if (!isNew) return;

											const normalizedPhone =
												normalizeChatPhoneNumber(msg.from) ?? msg.from;
											const consent = consentKeyword(kind, text);
											const receive = (waId: string) =>
												touchLinkInbound(
													ctx.adapter,
													waId,
													at,
													msg.timestamp,
													consent,
												);
											let link = await receive(msg.from);
											if (!link) {
												const existingByPhone = await findLinkByPhone(
													ctx.adapter,
													normalizedPhone,
													at,
												);
												if (existingByPhone)
													link = await receive(existingByPhone.waId);
											}

											if (consent === "opt-out") {
												await ctx.events.emit(
													whatsappEvents.customerOptedOut.name,
													{
														customerId: link?.customerId ?? null,
														waId: msg.from,
														phoneNumber: normalizedPhone,
													},
													{
														objectType: "whatsapp_link",
														objectId: link?.id ?? msg.from,
														idempotencyKey: `wa:optout:${msg.id}`,
													},
												);
											}

											if (
												buttonId &&
												isSignedPayButtonPayload(buttonId) &&
												resolvedOptions.checkout.enabled
											) {
												const verified = verifyPayButtonPayload(
													buttonId,
													ctx.secret,
													at,
												);
												if (verified && link) {
													const invoice =
														await ctx.internalAdapter.findInvoiceById(
															verified.invoiceId,
														);
													if (
														invoice &&
														invoice.customer_id === link.customerId
													) {
														await ctx.jobs.enqueue<ExecuteSignedPayJobPayload>(
															WHATSAPP_JOB_EXECUTE_SIGNED_PAY,
															{
																invoiceId: verified.invoiceId,
																waId: msg.from,
																phoneNumber: link.phoneNumber,
																customerId: link.customerId,
																providerMessageId: msg.id,
															},
															{
																jobId: `wa-btn-${msg.id}`,
																attempts: 3,
																backoff: { type: "exponential", delay: 3_000 },
															},
														);
													}
												}
											}

											if (
												kind === "order" &&
												msg.order &&
												resolvedOptions.checkout.enabled &&
												resolvedOptions.checkout.catalogOrders
											) {
												const resolvedItems: {
													priceId: string;
													quantity: number;
												}[] = [];
												const unmappedRetailerIds: string[] = [];

												for (const item of msg.order.product_items) {
													const priceId = await resolveCatalogPriceId(
														ctx,
														resolvedOptions,
														{
															retailerId: item.product_retailer_id,
															catalogId: msg.order.catalog_id,
															waId: msg.from,
															customerId: link?.customerId ?? null,
														},
													);
													if (!priceId) {
														unmappedRetailerIds.push(item.product_retailer_id);
													} else {
														resolvedItems.push({
															priceId,
															quantity: item.quantity,
														});
													}
												}

												if (unmappedRetailerIds.length > 0) {
													await ctx.events.emit(
														whatsappEvents.orderUnmapped.name,
														{
															providerMessageId: msg.id,
															catalogId: msg.order.catalog_id,
															waId: msg.from,
															customerId: link?.customerId ?? null,
															unmappedRetailerIds,
														},
														{
															objectType: "whatsapp_order",
															objectId: msg.id,
															idempotencyKey: `wa:unmapped:${msg.id}`,
														},
													);
												} else if (resolvedItems.length > 0) {
													await ctx.jobs.enqueue<ProcessCatalogOrderJobPayload>(
														WHATSAPP_JOB_PROCESS_CATALOG_ORDER,
														{
															waId: msg.from,
															phoneNumber: normalizedPhone,
															customerId: link?.customerId ?? null,
															catalogId: msg.order.catalog_id,
															providerMessageId: msg.id,
															items: resolvedItems,
														},
														{
															jobId: `wa-order-${msg.id}`,
															attempts: 3,
															backoff: { type: "exponential", delay: 3_000 },
														},
													);
												}
											}

											await ctx.events.emit(
												whatsappEvents.messageReceived.name,
												{
													providerMessageId: msg.id,
													waId: msg.from,
													phoneNumber: normalizedPhone,
													customerId: link?.customerId ?? null,
													kind,
													text,
													buttonId,
												},
												{
													objectType: "whatsapp_message",
													objectId: msg.id,
													idempotencyKey: `wa:in:${msg.id}`,
												},
											);
										},
										{ requireTransaction: true },
									);
								}
							}
						}

						return { received: true };
					},
				),
			};
		},
	});
};
