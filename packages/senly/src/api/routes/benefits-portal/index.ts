import { ApiError } from "@senly/errors";
import { BenefitType } from "@senly/shared";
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
	createPortalSession,
	requireBenefitPortalSession,
	revokePortalSession,
} from "@/core/benefits/portal-session";
import type {
	BenefitGrantResponse,
	BenefitPortalSessionCreateRequest,
} from "@/core/schemas";
import {
	benefitPortalFileRequestSchema,
	benefitPortalSessionCreateRequestSchema,
	benefitPortalSessionCreateResponseSchema,
	benefitPortalSessionResponseSchema,
	benefitPortalSessionRevokeRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { StorageAdapter } from "@/core/types/storage";

import { createPaymentEndpoint } from "../..";

type PortalRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const DOWNLOAD_URL_TTL_SECONDS = 300;

const INTEGRATION_PROVIDERS: Record<
	string,
	{
		provider: "DISCORD" | "GITHUB_REPOSITORY" | "SLACK_CONNECT";
		connectPath?: string;
	}
> = {
	DISCORD: { provider: "DISCORD", connectPath: "discord" },
	GITHUB_REPOSITORY: { provider: "GITHUB_REPOSITORY", connectPath: "github" },
	SLACK_CONNECT: { provider: "SLACK_CONNECT" },
};

const requireStorage = (ctx: PortalRouteContext): StorageAdapter => {
	const storage = ctx.context.storage;
	if (!storage) {
		throw new ApiError(
			"File downloads are not available: storage is not configured.",
			"STORAGE_NOT_CONFIGURED",
			501,
		);
	}
	return storage;
};

export const retrieveBenefitPortal = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/portal/:token",
		{
			method: "GET",
			operationId: "retrieveBenefitPortal",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve a benefit portal",
					tags: ["Benefits"],
					description:
						"Retrieve the token-bearer customer's benefit entitlements for the " +
						"hosted `/benefits/:token` portal. Lists every GRANTED benefit with " +
						"its files (FILE_DOWNLOADS) and masked license keys (LICENSE_KEYS). " +
						"Raw license keys and storage keys are never included.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": {
							description: "Benefit portal summary retrieved",
							headers: { ...commonHeaders },
						},
						"401": {
							description: "The benefits link expired or was revoked",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("authentication_error", [
										"BENEFIT_PORTAL_SESSION_EXPIRED",
									]),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Benefit portal not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_PORTAL_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const { customer } = await requireBenefitPortalSession(
				ctx.context,
				token,
			);
			const customerId = customer.id;

			const grants =
				await ctx.context.internalAdapter.findGrantedBenefitGrantsByCustomer(
					customerId,
				);

			const benefits = await Promise.all(
				grants.map(async (grant) => {
					const benefit = await ctx.context.internalAdapter.findBenefitById(
						grant.benefit_id,
					);

					const benefitType = benefit?.type as string | undefined;
					const files =
						benefitType === BenefitType.FILE_DOWNLOADS
							? (
									await ctx.context.internalAdapter.findBenefitFilesByBenefit(
										grant.benefit_id,
									)
								).map((file) => ({
									id: file.id,
									filename: file.filename,
									size: file.size,
									content_type: file.content_type,
								}))
							: [];

					const license_keys =
						benefitType === BenefitType.LICENSE_KEYS
							? (
									await ctx.context.internalAdapter.findLicenseKeysByGrant(
										grant.id,
									)
								).map((key) => ({
									display_key: key.display_key,
									status: key.status,
									expires_at: key.expires_at,
								}))
							: [];

					const integration = benefitType
						? INTEGRATION_PROVIDERS[benefitType]
						: undefined;
					let fulfillment: { provider: string; status: string } | null = null;
					let connect: {
						provider: string;
						linked: boolean;
						connect_url: string | null;
					} | null = null;
					if (integration) {
						const row =
							await ctx.context.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
								grant.id,
								integration.provider,
							);
						fulfillment = row
							? { provider: row.provider, status: row.status }
							: { provider: integration.provider, status: "PENDING" };

						if (integration.connectPath) {
							const oauthProvider = integration.provider as
								| "DISCORD"
								| "GITHUB_REPOSITORY";
							const link =
								await ctx.context.internalAdapter.findBenefitOauthLink(
									customerId,
									oauthProvider,
								);
							const linked = Boolean(link);
							connect = {
								provider: integration.provider,
								linked,
								connect_url: linked
									? null
									: `${ctx.context.baseURL}/${integration.connectPath}/connect?token=${encodeURIComponent(token)}`,
							};
						}
					}

					return {
						benefit_grant_id: grant.id,
						benefit: benefit
							? {
									id: benefit.id,
									type: benefit.type,
									name: benefit.name,
									description: benefit.description,
								}
							: null,
						status: grant.status,
						granted_at: grant.granted_at,
						files,
						license_keys,
						fulfillment,
						connect,
					};
				}),
			);

			return ctx.json(
				{
					object: "benefit_portal" as const,
					customer: { id: customer.id, email: customer.email ?? undefined },
					benefits,
				},
				{ status: 200 },
			);
		},
	);

const customerIsEntitledToBenefit = (
	grants: BenefitGrantResponse[],
	benefitId: string,
): boolean => grants.some((grant) => grant.benefit_id === benefitId);

export const retrieveBenefitPortalFileDownload = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/portal/:token/files/:fileId",
		{
			method: "GET",
			operationId: "retrieveBenefitPortalFileDownload",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: benefitPortalFileRequestSchema,
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Download a benefit portal file",
					tags: ["Benefits"],
					description:
						"Issue a short-lived signed download URL for a benefit file, after " +
						"confirming the token-bearer customer is entitled to the file's " +
						"benefit. This is the only place a benefit file becomes downloadable.",
					responses: {
						"200": {
							description: "Signed download URL issued",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: { url: { type: "string" } },
										required: ["url"],
									},
								},
							},
						},
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"401": {
							description: "The benefits link expired or was revoked",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("authentication_error", [
										"BENEFIT_PORTAL_SESSION_EXPIRED",
									]),
								},
							},
						},
						"403": {
							description: "The customer is not entitled to this file",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_FILE_FORBIDDEN",
										"REQUEST_ORIGIN_FORBIDDEN",
									]),
								},
							},
						},
						"404": {
							description: "Benefit file or benefit portal not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_FILE_NOT_FOUND",
										"BENEFIT_PORTAL_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"501": {
							description: "File storage not configured",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("api_error", ["STORAGE_NOT_CONFIGURED"]),
								},
							},
						},
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token, fileId } = ctx.params;
			const {
				customer: { id: customerId },
			} = await requireBenefitPortalSession(ctx.context, token);
			const storage = requireStorage(ctx);

			const file =
				await ctx.context.internalAdapter.findBenefitFileById(fileId);
			if (!file) {
				throw new ApiError(
					"This file is not available.",
					"BENEFIT_FILE_NOT_FOUND",
					404,
				);
			}

			const grants =
				await ctx.context.internalAdapter.findGrantedBenefitGrantsByCustomer(
					customerId,
				);
			if (!customerIsEntitledToBenefit(grants, file.benefit_id)) {
				throw new ApiError(
					"You are not entitled to this file.",
					"BENEFIT_FILE_FORBIDDEN",
					403,
				);
			}

			const url = await storage.getSignedUrl(file.storage_key, {
				expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
				downloadFilename: file.filename,
			});

			return ctx.json({ url }, { status: 200 });
		},
	);

const sessionBody = (schema: z.ZodType): SenlyOpenAPIResponse["content"] => {
	const { $schema: _dialect, ...json } = z.toJSONSchema(schema, {
		io: "output",
	});
	return { "application/json": { schema: json as BetterCallOpenAPISchema } };
};

export const createBenefitPortalSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/portal/sessions",
		{
			method: "POST",
			operationId: "createBenefitPortalSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: benefitPortalSessionCreateRequestSchema,
			metadata: {
				$Infer: { body: {} as BenefitPortalSessionCreateRequest },
				openapi: openapi({
					summary: "Create a benefit portal session",
					tags: ["Benefits"],
					description:
						"Create a benefit portal link for one customer. The response carries the signed token and the portal page URL; the token is shown only here. " +
						"The session expires after expires_in seconds (default 2592000, from 300 to 31536000) and POST /benefits/portal/sessions/:id/revoke ends it earlier.",
					responses: {
						"201": {
							description: "Benefit portal session created",
							headers: { ...commonHeaders },
							content: sessionBody(benefitPortalSessionCreateResponseSchema),
						},
						"404": {
							description: "Customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(await createPortalSession(ctx, ctx.body), {
				status: 201,
			}),
	);

export const revokeBenefitPortalSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/portal/sessions/:id/revoke",
		{
			method: "POST",
			operationId: "revokeBenefitPortalSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: benefitPortalSessionRevokeRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Revoke a benefit portal session",
					tags: ["Benefits"],
					description:
						"End a benefit portal session before it expires; its link answers 401 from then on. The session id is the first part of the link's token. Revoking a revoked session returns it unchanged.",
					responses: {
						"200": {
							description: "Benefit portal session revoked",
							headers: { ...commonHeaders },
							content: sessionBody(benefitPortalSessionResponseSchema),
						},
						"404": {
							description: "Benefit portal session not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_PORTAL_SESSION_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => ctx.json(await revokePortalSession(ctx, ctx.params.id)),
	);
