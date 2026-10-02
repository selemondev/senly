// The portal token is a stateless HMAC of the customer id, so nothing is stored at rest.
// Mounted under `/benefits/portal/:token` because `GET /benefits/:id` would shadow it.

import { ApiError } from "@senly/errors";
import { BenefitType } from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { verifyBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import type { BenefitGrantResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { StorageAdapter } from "@/core/types/storage";

import { createPaymentEndpoint } from "../..";

type PortalRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

// A leaked download link expires in five minutes.
const DOWNLOAD_URL_TTL_SECONDS = 300;

// Plugin-fulfilled benefit types; Slack Connect is email-based, so only the OAuth ones get a connect path.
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

const notFoundTokenResponse = {
	description: "No customer matches this portal token",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: {
				type: "object",
				properties: {
					error: {
						type: "object",
						properties: {
							type: { type: "string", enum: ["invalid_request_error"] },
							code: { type: "string", enum: ["BENEFIT_PORTAL_NOT_FOUND"] },
							message: { type: "string" },
							request_id: { type: "string" },
						},
						required: ["type", "code", "message"],
					},
				},
			},
		},
	},
} as const;

// The token is self-validating, so a null result means invalid or forged.
const requireCustomerIdFromToken = (
	ctx: PortalRouteContext,
	token: string,
): string => {
	const customerId = verifyBenefitPortalToken(token, ctx.context.secret);
	if (!customerId) {
		throw new ApiError(
			"This benefits link is invalid.",
			"BENEFIT_PORTAL_NOT_FOUND",
			404,
		);
	}
	return customerId;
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
						"404": notFoundTokenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const customerId = requireCustomerIdFromToken(ctx, token);

			const customer =
				await ctx.context.internalAdapter.findCustomerById(customerId);
			// A valid token for a deleted customer is a dead link, so the distinction does not leak.
			if (!customer) {
				throw new ApiError(
					"This benefits link is invalid.",
					"BENEFIT_PORTAL_NOT_FOUND",
					404,
				);
			}

			const grants =
				await ctx.context.internalAdapter.findGrantedBenefitGrantsByCustomer(
					customerId,
				);

			const benefits = await Promise.all(
				grants.map(async (grant) => {
					const benefit = await ctx.context.internalAdapter.findBenefitById(
						grant.benefit_id,
					);

					// The versioned BenefitResponse zod enum lists only the original four
					// types; the DB enum carries FILE_DOWNLOADS, so compare as strings.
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
									// Never the raw `key`, only the masked display key.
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
							// Only OAuth providers have a connectPath; Slack Connect never reaches here.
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

// Downloads are addressed by fileId, so the grant is re-checked here.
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
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Download a benefit portal file",
					tags: ["Benefits"],
					description:
						"Issue a short-lived signed download URL for a benefit file, after " +
						"confirming the token-bearer customer is entitled to the file's " +
						"benefit. This is the only place a benefit file becomes downloadable.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
						{
							name: "fileId",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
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
						"403": {
							description: "The customer is not entitled to this file",
							headers: { ...commonHeaders },
						},
						"404": notFoundTokenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token, fileId } = ctx.params;
			const customerId = requireCustomerIdFromToken(ctx, token);
			const storage = requireStorage(ctx);

			const file =
				await ctx.context.internalAdapter.findBenefitFileById(fileId);
			// A missing file is a 404 without revealing whether the id ever existed.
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
			// The file exists, but without a GRANTED grant it is a 403, not a 404.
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
