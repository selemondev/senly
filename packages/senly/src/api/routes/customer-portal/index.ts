import * as z from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import {
	type BetterCallOpenAPISchema,
	openapi,
	type SenlyOpenAPIResponse,
} from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import {
	cancelPortalSubscription,
	findPortalInvoiceForDownload,
	listPortalInvoices,
	listPortalPaymentMethods,
	listPortalSubscriptions,
	listPortalUsage,
	payPortalInvoice,
	portalSummary,
	resumePortalSubscription,
	setPortalDefaultPaymentMethod,
} from "@/core/customer-portal/actions";
import { addPortalPaymentMethod } from "@/core/customer-portal/payment-method-confirmation";
import {
	createPortalSession,
	listPortalSessions,
	requirePortalSession,
	retrievePortalSession,
	revokeAllPortalSessions,
	revokePortalSession,
} from "@/core/customer-portal/session";
import {
	type CustomerPortalInvoiceListRequest,
	type CustomerPortalInvoicePayRequest,
	type CustomerPortalPaymentMethodCreateRequest,
	type CustomerPortalSessionCreateRequest,
	type CustomerPortalSessionListRequest,
	type CustomerPortalSessionRevokeAllRequest,
	customerPortalInvoiceListRequestSchema,
	customerPortalInvoicePayRequestSchema,
	customerPortalInvoiceRequestSchema,
	customerPortalPaymentAttemptResponseSchema,
	customerPortalPaymentMethodConfirmationResponseSchema,
	customerPortalPaymentMethodCreateRequestSchema,
	customerPortalPaymentMethodRequestSchema,
	customerPortalPaymentMethodResponseSchema,
	customerPortalSessionCreateRequestSchema,
	customerPortalSessionCreateResponseSchema,
	customerPortalSessionListRequestSchema,
	customerPortalSessionRetrieveRequestSchema,
	customerPortalSessionRevokeAllRequestSchema,
	customerPortalSessionRevokeAllResponseSchema,
	customerPortalSubscriptionRequestSchema,
	customerPortalTokenRequestSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";
import {
	pdfOpenApiResponse,
	pdfResponse,
	renderDocumentFor,
} from "../invoices/documents";
import { paymentPromptLimitResponse } from "../pay/link-payment";

const TAG = "Customer portal";

const ref = (component: string): SenlyOpenAPIResponse["content"] => ({
	"application/json": {
		schema: { $ref: `#/components/schemas/${component}` },
	},
});

const listRef = (component: string): SenlyOpenAPIResponse["content"] => ({
	"application/json": {
		schema: {
			type: "object",
			properties: {
				object: { type: "string", enum: ["list"] },
				data: {
					type: "array",
					items: { $ref: `#/components/schemas/${component}` },
				},
				has_more: { type: "boolean" },
			},
			required: ["object", "data", "has_more"],
		},
	},
});

const inline = (schema: z.ZodType): SenlyOpenAPIResponse["content"] => {
	const { $schema: _dialect, ...json } = z.toJSONSchema(schema, {
		io: "output",
	});
	return {
		"application/json": { schema: json as BetterCallOpenAPISchema },
	};
};

const errorResponse = (
	description: string,
	codes: string[],
	type = "invalid_request_error",
): SenlyOpenAPIResponse => ({
	description,
	headers: { ...commonHeaders },
	content: { "application/json": { schema: errorSchema(type, codes) } },
});

const tokenErrors = {
	"401": errorResponse(
		"The portal session expired or was revoked",
		["CUSTOMER_PORTAL_SESSION_EXPIRED"],
		"authentication_error",
	),
	"403": originForbiddenResponse,
	"404": errorResponse("No portal session matches this token", [
		"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
	]),
	"429": rateLimitResponse,
	"500": internalErrorResponse,
	"503": serviceUnavailableResponse,
};

const tokenParameter = {
	name: "token",
	in: "path",
	required: true,
	description:
		"The portal session token returned by POST /customer_portal/sessions.",
	schema: { type: "string" },
};

export const createCustomerPortalSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/sessions",
		{
			method: "POST",
			operationId: "createCustomerPortalSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: customerPortalSessionCreateRequestSchema,
			metadata: {
				$Infer: { body: {} as CustomerPortalSessionCreateRequest },
				openapi: openapi({
					summary: "Create a customer portal session",
					tags: [TAG],
					description:
						"Create a portal session for one customer. The response carries the signed token and the portal page URL; the token is shown only here. The session expires after expires_in seconds (default 3600, from 300 to 86400).",
					responses: {
						"201": {
							description: "Portal session created",
							headers: { ...commonHeaders },
							content: inline(customerPortalSessionCreateResponseSchema),
						},
						"404": errorResponse("Customer not found", ["CUSTOMER_NOT_FOUND"]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(await createPortalSession(ctx, ctx.body), { status: 201 }),
	);

const sessionNotFound = errorResponse("Portal session not found", [
	"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
]);

export const listCustomerPortalSessions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/sessions",
		{
			method: "GET",
			operationId: "listCustomerPortalSessions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: customerPortalSessionListRequestSchema,
			metadata: {
				$Infer: { query: {} as CustomerPortalSessionListRequest },
				openapi: openapi({
					summary: "List the portal sessions of a customer",
					tags: [TAG],
					description:
						"List the portal sessions of one customer, newest first, without their tokens. Each session shows its expiry and revocation time.",
					responses: {
						"200": {
							description: "Portal sessions listed",
							headers: { ...commonHeaders },
							content: listRef("CustomerPortalSession"),
						},
						"404": errorResponse("Customer not found", ["CUSTOMER_NOT_FOUND"]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => ctx.json(await listPortalSessions(ctx, ctx.query)),
	);

export const revokeAllCustomerPortalSessions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/sessions/revoke_all",
		{
			method: "POST",
			operationId: "revokeAllCustomerPortalSessions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			body: customerPortalSessionRevokeAllRequestSchema,
			metadata: {
				$Infer: { body: {} as CustomerPortalSessionRevokeAllRequest },
				openapi: openapi({
					summary: "Revoke every live portal session of a customer",
					tags: [TAG],
					description:
						"End every portal session of one customer that has not expired or been revoked; each token answers 401 from then on. The response counts the sessions revoked.",
					responses: {
						"200": {
							description: "Live portal sessions revoked",
							headers: { ...commonHeaders },
							content: inline(customerPortalSessionRevokeAllResponseSchema),
						},
						"404": errorResponse("Customer not found", ["CUSTOMER_NOT_FOUND"]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(await revokeAllPortalSessions(ctx, ctx.body.customer_id)),
	);

export const retrieveCustomerPortalSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/sessions/:id",
		{
			method: "GET",
			operationId: "retrieveCustomerPortalSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerPortalSessionRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a customer portal session",
					tags: [TAG],
					description:
						"Retrieve a portal session without its token: its customer, expiry and revocation time.",
					responses: {
						"200": {
							description: "Portal session retrieved",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalSession"),
						},
						"404": sessionNotFound,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => ctx.json(await retrievePortalSession(ctx, ctx.params.id)),
	);

export const revokeCustomerPortalSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/sessions/:id/revoke",
		{
			method: "POST",
			operationId: "revokeCustomerPortalSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: customerPortalSessionRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Revoke a customer portal session",
					tags: [TAG],
					description:
						"End a portal session before it expires; its token answers 401 from then on. Revoking a revoked session returns it unchanged.",
					responses: {
						"200": {
							description: "Portal session revoked",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalSession"),
						},
						"404": sessionNotFound,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => ctx.json(await revokePortalSession(ctx, ctx.params.id)),
	);

export const retrieveCustomerPortal = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token",
		{
			method: "GET",
			operationId: "retrieveCustomerPortal",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerPortalTokenRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Retrieve the customer portal summary",
					tags: [TAG],
					description:
						"Retrieve the customer's name, masked phone, default M-PESA number, open invoice count, amount due and credit balance.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Portal summary retrieved",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalSummary"),
						},
						...tokenErrors,
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(await portalSummary(ctx, portal));
		},
	);

export const listCustomerPortalInvoices = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/invoices",
		{
			method: "GET",
			operationId: "listCustomerPortalInvoices",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerPortalTokenRequestSchema,
			query: customerPortalInvoiceListRequestSchema,
			metadata: {
				public: true,
				$Infer: { query: {} as CustomerPortalInvoiceListRequest },
				openapi: openapi({
					summary: "List the customer's invoices",
					tags: [TAG],
					description:
						"List the customer's finalized invoices, newest first, with the credit balance applied to each. An open or uncollectible invoice with an amount due carries its pay_url.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Invoices listed",
							headers: { ...commonHeaders },
							content: listRef("CustomerPortalInvoice"),
						},
						...tokenErrors,
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(await listPortalInvoices(ctx, portal, ctx.query));
		},
	);

export const retrieveCustomerPortalInvoicePdf = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/invoices/:id/pdf",
		{
			method: "GET",
			operationId: "retrieveCustomerPortalInvoicePdf",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerPortalInvoiceRequestSchema,
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Download an invoice PDF from the portal",
					tags: [TAG],
					description:
						"Returns one of the customer's finalized invoices as an A4 PDF. A draft invoice and another customer's invoice answer 404.",
					parameters: [tokenParameter],
					responses: {
						"200": pdfOpenApiResponse("The invoice as a PDF"),
						...tokenErrors,
						"404": errorResponse(
							"No portal session matches this token, or no finalized invoice of this customer has the ID",
							["CUSTOMER_PORTAL_SESSION_NOT_FOUND", "INVOICE_NOT_FOUND"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			const invoice = await findPortalInvoiceForDownload(
				ctx,
				portal,
				ctx.params.id,
			);
			return pdfResponse(
				await renderDocumentFor(ctx.context, invoice, "invoice"),
				`${invoice.number}.pdf`,
			);
		},
	);

export const payCustomerPortalInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/invoices/:id/pay",
		{
			method: "POST",
			operationId: "payCustomerPortalInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: customerPortalInvoiceRequestSchema,
			body: customerPortalInvoicePayRequestSchema,
			metadata: {
				public: true,
				$Infer: { body: {} as CustomerPortalInvoicePayRequest },
				openapi: openapi({
					summary: "Pay an invoice from the portal",
					tags: [TAG],
					description:
						"Send an M-PESA STK push for the amount due on one of the customer's open or uncollectible invoices. phone_number defaults to the customer's default M-PESA number, then the customer's phone. The invoice shows PAID in GET /customer_portal/:token/invoices once the payment completes.",
					parameters: [tokenParameter],
					responses: {
						"202": {
							description: "STK push sent",
							headers: { ...commonHeaders },
							content: inline(customerPortalPaymentAttemptResponseSchema),
						},
						"400": errorResponse(
							"No usable phone number, the invoice has nothing due, or M-PESA is inactive on this server",
							[
								"PHONE_NUMBER_REQUIRED",
								"INVALID_PHONE_NUMBER",
								"INVOICE_NOT_PAYABLE",
								"PAYMENT_METHOD_INACTIVE",
							],
						),
						...tokenErrors,
						"404": errorResponse(
							"No portal session matches this token, or the invoice belongs to another customer",
							["CUSTOMER_PORTAL_SESSION_NOT_FOUND", "INVOICE_NOT_FOUND"],
						),
						"409": errorResponse(
							"The invoice is paid, void or a draft, or a prompt for it is waiting on another phone",
							[
								"INVOICE_NOT_PAYABLE",
								"PAYMENT_IN_PROGRESS",
								"PAYMENT_INTENT_ALREADY_PROCESSING",
							],
						),
						"410": errorResponse("The invoice left OPEN during the request", [
							"PAYMENT_LINK_UNAVAILABLE",
						]),
						"429": paymentPromptLimitResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(
				await payPortalInvoice(ctx, portal, ctx.params.id, ctx.body),
				{ status: 202 },
			);
		},
	);

export const listCustomerPortalSubscriptions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/subscriptions",
		{
			method: "GET",
			operationId: "listCustomerPortalSubscriptions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerPortalTokenRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "List the customer's subscriptions",
					tags: [TAG],
					description:
						"List the customer's subscriptions, newest first, with each item's product and price.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Subscriptions listed",
							headers: { ...commonHeaders },
							content: listRef("CustomerPortalSubscription"),
						},
						...tokenErrors,
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(await listPortalSubscriptions(ctx, portal));
		},
	);

const subscriptionErrors = {
	...tokenErrors,
	"404": errorResponse(
		"No portal session matches this token, or the subscription belongs to another customer",
		["CUSTOMER_PORTAL_SESSION_NOT_FOUND", "SUBSCRIPTION_NOT_FOUND"],
	),
};

export const cancelCustomerPortalSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/subscriptions/:id/cancel",
		{
			method: "POST",
			operationId: "cancelCustomerPortalSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: customerPortalSubscriptionRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Cancel a subscription at period end",
					tags: [TAG],
					description:
						"Set one of the customer's active or trialing subscriptions to cancel at the end of its current period. A subscription already set to cancel at period end is returned unchanged.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Subscription set to cancel at period end",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalSubscription"),
						},
						...subscriptionErrors,
						"409": errorResponse(
							"The subscription is canceled, not active, or changed during the request",
							[
								"SUBSCRIPTION_ALREADY_CANCELED",
								"SUBSCRIPTION_NOT_ACTIVE",
								"INVALID_STATUS_TRANSITION",
							],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(
				await cancelPortalSubscription(ctx, portal, ctx.params.id),
			);
		},
	);

export const resumeCustomerPortalSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/subscriptions/:id/resume",
		{
			method: "POST",
			operationId: "resumeCustomerPortalSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: customerPortalSubscriptionRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Undo a scheduled cancellation",
					tags: [TAG],
					description:
						"Clear cancel_at_period_end and cancel_at on one of the customer's active or trialing subscriptions; it renews as before.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Subscription renews again",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalSubscription"),
						},
						...subscriptionErrors,
						"409": errorResponse(
							"The subscription is canceled, not active, not set to cancel, or changed during the request",
							[
								"SUBSCRIPTION_ALREADY_CANCELED",
								"SUBSCRIPTION_NOT_ACTIVE",
								"SUBSCRIPTION_NOT_CANCELING",
								"INVALID_STATUS_TRANSITION",
							],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(
				await resumePortalSubscription(ctx, portal, ctx.params.id),
			);
		},
	);

export const listCustomerPortalPaymentMethods = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/payment_methods",
		{
			method: "GET",
			operationId: "listCustomerPortalPaymentMethods",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerPortalTokenRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "List the customer's M-PESA numbers",
					tags: [TAG],
					description:
						"List the customer's saved M-PESA numbers, masked, and mark the default.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Payment methods listed",
							headers: { ...commonHeaders },
							content: listRef("CustomerPortalPaymentMethod"),
						},
						...tokenErrors,
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(await listPortalPaymentMethods(ctx, portal));
		},
	);

export const createCustomerPortalPaymentMethod = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/payment_methods",
		{
			method: "POST",
			operationId: "createCustomerPortalPaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: customerPortalTokenRequestSchema,
			body: customerPortalPaymentMethodCreateRequestSchema,
			metadata: {
				public: true,
				$Infer: { body: {} as CustomerPortalPaymentMethodCreateRequest },
				openapi: openapi({
					summary: "Add an M-PESA number",
					tags: [TAG],
					description:
						"Add an M-PESA number. A number already saved becomes the default again at once. A new number gets a KES 1 STK push that the phone owner approves. Subscriptions charged automatically keep their current number until the approval, then move to the new number, which becomes the default. GET /customer_portal/:token/payment_methods lists the number once approved.",
					parameters: [tokenParameter],
					responses: {
						"201": {
							description: "Saved M-PESA number made the default",
							headers: { ...commonHeaders },
							content: inline(customerPortalPaymentMethodResponseSchema),
						},
						"202": {
							description: "KES 1 STK push sent to the new number",
							headers: { ...commonHeaders },
							content: inline(
								customerPortalPaymentMethodConfirmationResponseSchema,
							),
						},
						"400": errorResponse(
							"The phone number is missing or invalid, or M-PESA is inactive on this server",
							[
								"PHONE_NUMBER_REQUIRED",
								"INVALID_PHONE_NUMBER",
								"PAYMENT_METHOD_INACTIVE",
							],
						),
						...tokenErrors,
						"429": paymentPromptLimitResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			const { status, body } = await addPortalPaymentMethod(
				ctx,
				portal,
				ctx.body,
			);
			return ctx.json(body, { status });
		},
	);

export const setCustomerPortalDefaultPaymentMethod = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/customer_portal/:token/payment_methods/:id/default",
		{
			method: "POST",
			operationId: "setCustomerPortalDefaultPaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: customerPortalPaymentMethodRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Make an M-PESA number the default",
					tags: [TAG],
					description:
						"Make one of the customer's saved M-PESA numbers the default. Subscriptions charged automatically move to it.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Default M-PESA number changed",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalPaymentMethod"),
						},
						...tokenErrors,
						"404": errorResponse(
							"No portal session matches this token, or the payment method belongs to another customer",
							["CUSTOMER_PORTAL_SESSION_NOT_FOUND", "PAYMENT_METHOD_NOT_FOUND"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(
				await setPortalDefaultPaymentMethod(ctx, portal, ctx.params.id),
			);
		},
	);

export const listCustomerPortalUsage = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/usage",
		{
			method: "GET",
			operationId: "listCustomerPortalUsage",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerPortalTokenRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "List usage per meter",
					tags: [TAG],
					description:
						"List measured usage, available credits and billable usage for each meter on the customer's active, trialing and past-due subscriptions, over each subscription's current period.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Usage listed",
							headers: { ...commonHeaders },
							content: listRef("CustomerPortalMeterUsage"),
						},
						...tokenErrors,
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(await listPortalUsage(ctx, portal));
		},
	);
