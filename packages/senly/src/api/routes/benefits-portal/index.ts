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
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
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

type IntegrationProviderInfo = {
	provider: "DISCORD" | "GITHUB_REPOSITORY" | "SLACK_CONNECT";
	connectPath?: string;
};

const INTEGRATION_PROVIDERS = new Map<string, IntegrationProviderInfo>([
	["DISCORD", { provider: "DISCORD", connectPath: "discord" }],
	[
		"GITHUB_REPOSITORY",
		{ provider: "GITHUB_REPOSITORY", connectPath: "github" },
	],
	["SLACK_CONNECT", { provider: "SLACK_CONNECT" }],
]);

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
					responses: {
						"200": {
							description: "Benefit portal summary retrieved",
							headers: { ...commonHeaders },
						},
						"401": errorResponseOpenApi(401, "The benefits link expired", [
							"BENEFIT_PORTAL_SESSION_EXPIRED",
						]),
						"404": errorResponseOpenApi(
							404,
							"The benefits link is invalid or was revoked",
							["BENEFIT_PORTAL_NOT_FOUND"],
						),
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

			const { internalAdapter } = ctx.context;
			const benefitById = new Map(
				(
					await internalAdapter.findBenefitsByIds([
						...new Set(grants.map((grant) => grant.benefit_id)),
					])
				).map((benefit) => [benefit.id, benefit]),
			);
			const integrationOf = (grant: (typeof grants)[number]) => {
				const type = benefitById.get(grant.benefit_id)?.type;
				return type ? INTEGRATION_PROVIDERS.get(type) : undefined;
			};
			const fileBenefitIds = [...benefitById.values()].flatMap((benefit) =>
				benefit.type === BenefitType.FILE_DOWNLOADS ? [benefit.id] : [],
			);
			const keyGrantIds = grants.flatMap((grant) =>
				benefitById.get(grant.benefit_id)?.type === BenefitType.LICENSE_KEYS
					? [grant.id]
					: [],
			);
			const integrationGrants = grants.filter((grant) => integrationOf(grant));
			const [files, keys, fulfillments, linkedProviders] = await Promise.all([
				internalAdapter.findBenefitFilesByBenefits(fileBenefitIds),
				internalAdapter.findLicenseKeysByGrants(keyGrantIds),
				internalAdapter.findBenefitFulfillmentsByGrants(
					integrationGrants.map((grant) => grant.id),
				),
				integrationGrants.some((grant) => integrationOf(grant)?.connectPath)
					? internalAdapter.findBenefitOauthLinkProviders(customerId)
					: [],
			]);
			const filesByBenefit = Map.groupBy(files, (file) => file.benefit_id);
			const keysByGrant = Map.groupBy(keys, (key) => key.benefit_grant_id);
			const fulfillmentOf = new Map(
				fulfillments.map((row) => [
					`${row.benefit_grant_id}:${row.provider}`,
					row,
				]),
			);
			const linked = new Set<string>(linkedProviders);

			const benefits = grants.map((grant) => {
				const benefit = benefitById.get(grant.benefit_id);
				const integration = integrationOf(grant);
				const row = integration
					? fulfillmentOf.get(`${grant.id}:${integration.provider}`)
					: undefined;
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
					files:
						benefit?.type === BenefitType.FILE_DOWNLOADS
							? (filesByBenefit.get(benefit.id) ?? []).map((file) => ({
									id: file.id,
									filename: file.filename,
									size: file.size,
									content_type: file.content_type,
								}))
							: [],
					license_keys:
						benefit?.type === BenefitType.LICENSE_KEYS
							? (keysByGrant.get(grant.id) ?? []).map((key) => ({
									display_key: key.display_key,
									status: key.status,
									expires_at: key.expires_at,
								}))
							: [],
					fulfillment: integration
						? row
							? { provider: row.provider, status: row.status }
							: { provider: integration.provider, status: "PENDING" }
						: null,
					connect: integration?.connectPath
						? {
								provider: integration.provider,
								linked: linked.has(integration.provider),
								connect_url: linked.has(integration.provider)
									? null
									: `${ctx.context.baseURL}/${integration.connectPath}/connect?token=${encodeURIComponent(token)}`,
							}
						: null,
				};
			});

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
						"401": errorResponseOpenApi(401, "The benefits link expired", [
							"BENEFIT_PORTAL_SESSION_EXPIRED",
						]),
						"403": errorResponseOpenApi(
							403,
							"The customer is not entitled to this file",
							["BENEFIT_FILE_FORBIDDEN", "REQUEST_ORIGIN_FORBIDDEN"],
						),
						"404": errorResponseOpenApi(
							404,
							"Benefit file or benefit portal not found",
							["BENEFIT_FILE_NOT_FOUND", "BENEFIT_PORTAL_NOT_FOUND"],
						),
						"501": errorResponseOpenApi(501, "File storage not configured", [
							"STORAGE_NOT_CONFIGURED",
						]),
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
	// SAFETY: z.toJSONSchema(schema, { io: "output" }) without $schema conforms to BetterCallOpenAPISchema.
	const openApiSchema = json as BetterCallOpenAPISchema;
	return { "application/json": { schema: openApiSchema } };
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as BenefitPortalSessionCreateRequest },
				openapi: openapi({
					summary: "Create a benefit portal session",
					tags: ["Benefits"],
					description:
						"A benefits link gives one customer access to their granted benefits. Save the session `id` to revoke the link later. Only the creation response includes the signed `token` and `url`. " +
						"The default lifetime is 30 days. Set `expires_in` to a value from 300 to 31,536,000 seconds to change it.",
					responses: {
						"201": {
							description: "Benefit portal session created",
							headers: { ...commonHeaders },
							content: sessionBody(benefitPortalSessionCreateResponseSchema),
						},
						"404": errorResponseOpenApi(404, "Customer not found", [
							"CUSTOMER_NOT_FOUND",
						]),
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
						"Pass the session `id` from the creation response to close one benefits link. Requests with the revoked link return 404 BENEFIT_PORTAL_NOT_FOUND, while an expired link returns 401 BENEFIT_PORTAL_SESSION_EXPIRED. Repeating the call returns the same session with its original `revoked_at` time.",
					responses: {
						"200": {
							description: "Benefit portal session revoked",
							headers: { ...commonHeaders },
							content: sessionBody(benefitPortalSessionResponseSchema),
						},
						"404": errorResponseOpenApi(
							404,
							"Benefit portal session not found",
							["BENEFIT_PORTAL_SESSION_NOT_FOUND"],
						),
					},
				}),
			},
		},
		async (ctx) => ctx.json(await revokePortalSession(ctx, ctx.params.id)),
	);
