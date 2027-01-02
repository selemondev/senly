import * as z from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import {
	type BetterCallOpenAPISchema,
	openapi,
	type SenlyOpenAPIResponse,
} from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
import {
	cancelPortalSubscription,
	changePortalPlan,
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
	type CustomerPortalPaymentMethodCreateRequest,
	type CustomerPortalSessionCreateRequest,
	type CustomerPortalSessionListRequest,
	type CustomerPortalSessionRevokeAllRequest,
	customerPortalInvoiceListRequestSchema,
	customerPortalInvoicePayResponseSchema,
	customerPortalInvoiceRequestSchema,
	customerPortalPaymentMethodConfirmationResponseSchema,
	customerPortalPaymentMethodCreateRequestSchema,
	customerPortalPaymentMethodRequestSchema,
	customerPortalSessionCreateRequestSchema,
	customerPortalSessionCreateResponseSchema,
	customerPortalSessionListRequestSchema,
	customerPortalSessionRetrieveRequestSchema,
	customerPortalSessionRevokeAllRequestSchema,
	customerPortalSessionRevokeAllResponseSchema,
	customerPortalPlanChangeRequestSchema,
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
	// SAFETY: z.toJSONSchema(schema, { io: "output" }) without $schema conforms to BetterCallOpenAPISchema.
	const openApiSchema = json as BetterCallOpenAPISchema;
	return {
		"application/json": { schema: openApiSchema },
	};
};

const tokenErrors = {
	"401": errorResponseOpenApi(
		401,
		"The portal session expired or was revoked",
		["CUSTOMER_PORTAL_SESSION_EXPIRED"],
	),
	"404": errorResponseOpenApi(404, "No portal session matches this token", [
		"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
	]),
};

const tokenParameter = {
	name: "token",
	in: "path",
	description:
		"The portal session token returned by POST /customer_portal/sessions.",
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as CustomerPortalSessionCreateRequest },
				openapi: openapi({
					summary: "Create a customer portal session",
					tags: [TAG],
					description:
						"Create a billing link for one customer and redirect them to `url`. Only the creation response includes the signed `token` and `url`. The link lasts one hour by default, and `expires_in` accepts 300 to 86,400 seconds.",
					responses: {
						"201": {
							description: "Portal session created",
							headers: { ...commonHeaders },
							content: inline(customerPortalSessionCreateResponseSchema),
						},
						"404": errorResponseOpenApi(404, "Customer not found", [
							"CUSTOMER_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(await createPortalSession(ctx, ctx.body), { status: 201 }),
	);

const sessionNotFound = errorResponseOpenApi(404, "Portal session not found", [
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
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
						"404": errorResponseOpenApi(404, "Customer not found", [
							"CUSTOMER_NOT_FOUND",
						]),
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as CustomerPortalSessionRevokeAllRequest },
				openapi: openapi({
					summary: "Revoke every live portal session of a customer",
					tags: [TAG],
					description:
						"Pass `customer_id` to close all active billing links for that customer. The `revoked` count excludes expired links and links you already revoked. Benefits links stay active.",
					responses: {
						"200": {
							description: "Live portal sessions revoked",
							headers: { ...commonHeaders },
							content: inline(customerPortalSessionRevokeAllResponseSchema),
						},
						"404": errorResponseOpenApi(404, "Customer not found", [
							"CUSTOMER_NOT_FOUND",
						]),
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
						"Pass the session `id` to close a single billing link. Requests with a revoked or expired link return 401 CUSTOMER_PORTAL_SESSION_EXPIRED. Repeating the call returns the original revocation time.",
					responses: {
						"200": {
							description: "Portal session revoked",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalSession"),
						},
						"404": sessionNotFound,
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
						"Retrieve the customer's name, masked phone, default payment method, open invoice count, per-currency amounts due and per-currency credit balances.",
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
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
						"404": errorResponseOpenApi(
							404,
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
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Start checkout for an invoice from the portal",
					tags: [TAG],
					description:
						"Return the pay token and pay URL for one of the session customer's open or uncollectible finalized invoices. Refuses draft, paid, void, zero-due, or other customers' invoices.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Invoice pay token returned",
							headers: { ...commonHeaders },
							content: inline(customerPortalInvoicePayResponseSchema),
						},
						...tokenErrors,
						"404": errorResponseOpenApi(
							404,
							"No portal session matches this token, or the invoice belongs to another customer",
							["CUSTOMER_PORTAL_SESSION_NOT_FOUND", "INVOICE_NOT_FOUND"],
						),
						"409": errorResponseOpenApi(
							409,
							"The invoice is paid, void, a draft, or has nothing due",
							["INVOICE_NOT_PAYABLE"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(await payPortalInvoice(ctx, portal, ctx.params.id), {
				status: 200,
			});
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
	"404": errorResponseOpenApi(
		404,
		"No portal session matches this token, or the subscription belongs to another customer",
		["CUSTOMER_PORTAL_SESSION_NOT_FOUND", "SUBSCRIPTION_NOT_FOUND"],
	),
};

export const changeCustomerPortalPlan = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_portal/:token/subscriptions/:id/change_plan",
		{
			method: "POST",
			operationId: "changeCustomerPortalPlan",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: customerPortalSubscriptionRequestSchema,
			body: customerPortalPlanChangeRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Change subscription plan",
					tags: [TAG],
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Subscription updated or scheduled",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalSubscription"),
						},
						...subscriptionErrors,
						"409": errorResponseOpenApi(409, "Plan change unavailable", [
							"INVALID_STATUS_TRANSITION",
							"SUBSCRIPTION_SCHEDULE_EXISTS",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const portal = await requirePortalSession(ctx, ctx.params.token);
			return ctx.json(
				await changePortalPlan(ctx, portal, ctx.params.id, ctx.body),
			);
		},
	);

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
						"409": errorResponseOpenApi(
							409,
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
						"409": errorResponseOpenApi(
							409,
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
					summary: "List the customer's payment phone numbers",
					tags: [TAG],
					description:
						"List the customer's saved phone numbers in masked form and identify the default.",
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as CustomerPortalPaymentMethodCreateRequest },
				openapi: openapi({
					summary: "Add a payment phone number",
					tags: [TAG],
					description:
						"A saved phone number becomes the default immediately. For a new number, the phone owner must approve a payment. The response includes the amount and currency. After approval, the number becomes the default, subscriptions with automatic charges switch to it, and GET /customer_portal/:token/payment_methods lists it.",
					parameters: [tokenParameter],
					responses: {
						"201": {
							description: "Saved phone number made the default",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalPaymentMethod"),
						},
						"202": {
							description:
								"Payment confirmation pending for the new phone number",
							headers: { ...commonHeaders },
							content: inline(
								customerPortalPaymentMethodConfirmationResponseSchema,
							),
						},
						"400": errorResponseOpenApi(
							400,
							"The phone number is missing or invalid, or the payment method is inactive on this server",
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
					summary: "Choose the default payment phone number",
					tags: [TAG],
					description:
						"Make one of the customer's saved phone numbers the default. Subscriptions charged automatically move to it.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Default payment phone number changed",
							headers: { ...commonHeaders },
							content: ref("CustomerPortalPaymentMethod"),
						},
						...tokenErrors,
						"404": errorResponseOpenApi(
							404,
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
