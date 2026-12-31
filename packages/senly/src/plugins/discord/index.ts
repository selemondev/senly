import { ApiError } from "@senly/errors";
import {
	benefitFulfillmentLifecycle,
	transitionBenefitFulfillment,
} from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
} from "@senly/shared";
import * as z from "zod";

import {
	FIRST_FAILURE_FULFILLMENT_STATUSES,
	recordFulfillmentTransition,
} from "@/core/benefits/fulfillment-events";
import {
	clearOAuthNonceCookie,
	startOAuthFlow,
	verifyOAuthState,
} from "@/core/benefits/oauth-state";
import { findBenefitPortalCustomerId } from "@/core/benefits/portal-session";
import {
	ManualRevocationRequired,
	revokeProviderAccess,
} from "@/core/benefits/provider-revocation";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { createSenlyEndpoint } from "@/core/init";
import type { SenlyPluginContext } from "@/core/plugins";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";
import { benefitDeliveryJobId } from "@/core/plugins/job-ids";
import { resolveUsageAlertRecipient } from "@/core/plugins/usage-alert-retry";
import { openSecret, sealSecret } from "@/core/security/secret-box";

import { createDiscordClient, discordSnowflake } from "./client";
import type {
	DiscordJobPayload,
	DiscordPluginOptions,
	DiscordTokenResponse,
} from "./types";

export { createDiscordClient } from "./client";
export { discordErrors } from "./errors";
export type {
	DiscordClient,
	DiscordPluginOptions,
	DiscordTokenResponse,
	DiscordUser,
} from "./types";

const SCOPES = "identify guilds.join";
const PROVIDER = "DISCORD" as const;
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
const DELIVERABLE_FULFILLMENT_STATUSES = benefitFulfillmentLifecycle.sources({
	type: "DELIVER_SUCCEEDED",
});

const REFRESH_SKEW_SECONDS = 60;

const discordBenefitPropertiesSchema = z.object({
	guild_id: z.string().optional(),
	role_id: z.string().optional(),
});

const redirect = (location: string, setCookie: string): Response =>
	new Response(null, {
		status: 302,
		headers: { Location: location, "Set-Cookie": setCookie },
	});

const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=discord`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/discord/oauth/callback`;

export const discord = (options: DiscordPluginOptions) => {
	const client = options.client ?? createDiscordClient();
	const sendDirectMessage = client.sendDirectMessage?.bind(client);

	const enqueuePendingDeliveries = async (
		ctx: SenlyPluginContext,
		customerId: string,
	): Promise<void> => {
		const fulfillments =
			await ctx.internalAdapter.findBenefitFulfillmentsByCustomer(customerId);

		for (const fulfillment of fulfillments) {
			if (fulfillment.provider !== PROVIDER) continue;
			if (fulfillment.status === BenefitFulfillmentStatus.DELIVERED) continue;

			const grant = await ctx.internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			if (grant?.status !== BenefitGrantStatus.GRANTED) continue;

			await ctx.jobs.enqueue(
				"deliver",
				{
					benefitGrantId: grant.id,
					benefitId: grant.benefit_id,
					customerId,
				} satisfies DiscordJobPayload,
				{
					jobId: benefitDeliveryJobId("discord", grant.id),
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
				},
			);
		}
	};

	return defineSenlyPlugin({
		id: "discord",
		version: "1.0.0",

		usageAlert: sendDirectMessage
			? async ({ customerId, text, idempotencyKey, signal }, ctx) => {
					const link = await resolveUsageAlertRecipient(signal, () =>
						ctx.internalAdapter.findBenefitOauthLink(customerId, PROVIDER),
					);
					if (link?.customer_id !== customerId || link.provider !== PROVIDER)
						return;
					if (!discordSnowflake.safeParse(link.external_id).success) return;
					signal.throwIfAborted();
					await sendDirectMessage({
						userId: link.external_id,
						botToken: options.botToken,
						text,
						idempotencyKey,
						signal,
					});
				}
			: undefined,

		endpoints: (ctx) => ({
			/** Portal entry: verifies the portal token and redirects to Discord's consent screen. */
			connect: createSenlyEndpoint(
				"/discord/connect",
				{
					method: "GET",
					metadata: { scope: "http", public: true },
					query: z.object({ token: z.string().min(1) }),
					use: [ctx.rateLimit({ max: 30, window: 60 })],
				},
				async ({ query }) => {
					const secret = ctx.secret ?? "";
					const customerId = await findBenefitPortalCustomerId(
						{ secret, internalAdapter: ctx.internalAdapter },
						query.token,
					);
					if (!customerId) {
						return new Response("Not found", { status: 404 });
					}

					const redirectUri = buildRedirectUri(ctx.baseURL);
					const { state, nonceCookie } = startOAuthFlow(
						{
							portalToken: query.token,
							provider: PROVIDER,
							nowSeconds: Math.floor(realClock.now().getTime() / 1000),
							redirectUri,
						},
						secret,
					);

					const authorizeUrl = new URL(AUTHORIZE_URL);
					authorizeUrl.searchParams.set("client_id", options.clientId);
					authorizeUrl.searchParams.set("response_type", "code");
					authorizeUrl.searchParams.set("scope", SCOPES);
					authorizeUrl.searchParams.set("redirect_uri", redirectUri);
					authorizeUrl.searchParams.set("state", state);

					return redirect(authorizeUrl.toString(), nonceCookie);
				},
			),

			oauthCallback: createSenlyEndpoint(
				"/discord/oauth/callback",
				{
					method: "GET",
					metadata: { scope: "http", public: true },
					query: z.object({
						code: z.string().min(1).optional(),
						state: z.string().min(1),
					}),
					use: [ctx.rateLimit({ max: 30, window: 60 })],
				},
				async ({ query, headers }) => {
					const secret = ctx.secret ?? "";
					const nowSeconds = Math.floor(realClock.now().getTime() / 1000);
					const clearNonce = clearOAuthNonceCookie(
						PROVIDER,
						buildRedirectUri(ctx.baseURL),
					);

					const state = verifyOAuthState(
						query.state,
						secret,
						nowSeconds,
						headers?.get("cookie"),
					);
					if (!state || state.provider !== PROVIDER) {
						return new Response("Invalid OAuth state", { status: 400 });
					}

					const customerId = await findBenefitPortalCustomerId(
						{ secret, internalAdapter: ctx.internalAdapter },
						state.portalToken,
					);
					if (!customerId) {
						return new Response("Invalid portal token", {
							status: 400,
							headers: { "Set-Cookie": clearNonce },
						});
					}

					if (!query.code) {
						return redirect(
							`${new URL(ctx.baseURL).origin}/benefits/${state.portalToken}?error=discord_connect_failed`,
							clearNonce,
						);
					}

					try {
						const tokens = await client.exchangeCode({
							code: query.code,
							redirectUri: buildRedirectUri(ctx.baseURL),
							clientId: options.clientId,
							clientSecret: options.clientSecret,
						});

						const user = await client.getCurrentUser(tokens.access_token);

						const sealedAccess = sealSecret(tokens.access_token, secret);
						const sealedRefresh = tokens.refresh_token
							? sealSecret(tokens.refresh_token, secret)
							: null;

						await runWithTransaction(ctx.adapter, async () => {
							await emitCustomerStateChanged(ctx, customerId);
							await ctx.internalAdapter.upsertBenefitOauthLink({
								customer_id: customerId,
								provider: PROVIDER,
								external_id: user.id,
								external_username: user.username,
								access_token: sealedAccess,
								refresh_token: sealedRefresh,
								scopes: tokens.scope ?? SCOPES,
								expires_at: tokens.expires_in
									? new Date(
											realClock.now().getTime() + tokens.expires_in * 1000,
										)
									: null,
							});
						});

						await enqueuePendingDeliveries(ctx, customerId);

						return redirect(
							buildPortalReturnUrl(ctx.baseURL, state.portalToken),
							clearNonce,
						);
					} catch (error) {
						ctx.logger.error("discord oauth callback failed", {
							error: error instanceof Error ? error.message : String(error),
						});
						return redirect(
							`${new URL(ctx.baseURL).origin}/benefits/${state.portalToken}?error=discord_connect_failed`,
							clearNonce,
						);
					}
				},
			),
		}),

		hooks: {
			onBenefitGranted: async (event, ctx) => {
				if (event.benefitType !== BenefitType.DISCORD) return;

				const existing =
					await ctx.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
						event.benefitGrantId,
						PROVIDER,
					);
				if (!existing) {
					await ctx.internalAdapter.createBenefitFulfillment({
						benefit_grant_id: event.benefitGrantId,
						provider: PROVIDER,
						status: BenefitFulfillmentStatus.PENDING,
					});
				}

				await ctx.jobs.enqueue(
					"deliver",
					{
						benefitGrantId: event.benefitGrantId,
						benefitId: event.benefitId,
						customerId: event.customerId,
					} satisfies DiscordJobPayload,
					{
						jobId: benefitDeliveryJobId("discord", event.benefitGrantId),
						attempts: 5,
						backoff: { type: "exponential", delay: 5_000 },
					},
				);
			},

			onBenefitRevoked: async (event, ctx) => {
				if (event.benefitType !== BenefitType.DISCORD) return;

				await ctx.jobs.enqueue(
					"revoke",
					{
						benefitGrantId: event.benefitGrantId,
						benefitId: event.benefitId,
						customerId: event.customerId,
					} satisfies DiscordJobPayload,
					{
						jobId: `discord-revoke-${event.benefitGrantId}`,
						removeOnComplete: true,
						removeOnFail: true,
					},
				);
			},
		},

		jobs: () => ({
			deliver: defineSenlyJob<DiscordJobPayload>({
				handler: async (payload, jobCtx) => {
					const secret = jobCtx.secret ?? "";
					const benefit = await jobCtx.internalAdapter.findBenefitById(
						payload.benefitId,
					);
					if (!benefit) {
						jobCtx.logger.warn("discord deliver: benefit not found", {
							benefitId: payload.benefitId,
						});
						return;
					}

					const parsedProperties = discordBenefitPropertiesSchema.safeParse(
						benefit.properties,
					);
					const guildId = parsedProperties.success
						? parsedProperties.data.guild_id
						: undefined;
					const roleId = parsedProperties.success
						? parsedProperties.data.role_id
						: undefined;

					const fulfillment =
						await jobCtx.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
							payload.benefitGrantId,
							PROVIDER,
						);
					if (!fulfillment) {
						jobCtx.logger.warn("discord deliver: fulfillment missing", {
							benefitGrantId: payload.benefitGrantId,
						});
						return;
					}
					if (fulfillment.status === BenefitFulfillmentStatus.DELIVERED) return;

					const grant = await jobCtx.internalAdapter.findBenefitGrantById(
						payload.benefitGrantId,
					);
					if (grant?.status !== BenefitGrantStatus.GRANTED) return;

					const link = await jobCtx.internalAdapter.findBenefitOauthLink(
						payload.customerId,
						PROVIDER,
					);
					if (!link) {
						jobCtx.logger.debug(
							"discord deliver: customer not linked, leaving PENDING",
							{
								customerId: payload.customerId,
							},
						);
						return;
					}

					try {
						if (!guildId) {
							throw new ApiError(
								`Discord benefit ${benefit.id} is missing guild_id`,
								"DISCORD_BENEFIT_MISSING_GUILD_ID",
								400,
							);
						}
						if (!link.access_token) {
							throw new ApiError(
								"Discord OAuth link is missing an access token",
								"DISCORD_LINK_MISSING_TOKEN",
								400,
							);
						}

						let accessToken = openSecret(link.access_token, secret);

						const nowSeconds = Math.floor(realClock.now().getTime() / 1000);
						if (
							link.expires_at != null &&
							link.expires_at - REFRESH_SKEW_SECONDS <= nowSeconds
						) {
							const expiredLinkMessage =
								"Discord link expired; the customer must reconnect Discord";
							if (!link.refresh_token) {
								throw new ApiError(
									`${expiredLinkMessage} (no refresh token stored)`,
									"DISCORD_LINK_EXPIRED",
									400,
								);
							}
							let refreshed: DiscordTokenResponse;
							try {
								refreshed = await client.refreshToken({
									refreshToken: openSecret(link.refresh_token, secret),
									clientId: options.clientId,
									clientSecret: options.clientSecret,
								});
							} catch (refreshError) {
								const detail =
									refreshError instanceof Error
										? refreshError.message
										: String(refreshError);
								throw new ApiError(
									`${expiredLinkMessage}: ${detail}`,
									"DISCORD_LINK_EXPIRED",
									400,
								);
							}
							accessToken = refreshed.access_token;
							await jobCtx.internalAdapter.upsertBenefitOauthLink({
								customer_id: payload.customerId,
								provider: PROVIDER,
								external_id: link.external_id,
								external_username: link.external_username,
								access_token: sealSecret(refreshed.access_token, secret),
								refresh_token: refreshed.refresh_token
									? sealSecret(refreshed.refresh_token, secret)
									: link.refresh_token,
								scopes: refreshed.scope ?? link.scopes,
								expires_at: refreshed.expires_in
									? new Date(
											realClock.now().getTime() + refreshed.expires_in * 1000,
										)
									: null,
							});
						}

						await client.addGuildMember({
							guildId,
							userId: link.external_id,
							botToken: options.botToken,
							accessToken,
							roles: roleId ? [roleId] : undefined,
						});

						if (roleId) {
							await client.addGuildMemberRole({
								guildId,
								userId: link.external_id,
								roleId,
								botToken: options.botToken,
							});
						}

						// SAFETY: persisted fulfillment statuses always belong to `BenefitFulfillmentStatus`.
						const currentStatus =
							fulfillment.status as BenefitFulfillmentStatus;
						transitionBenefitFulfillment(currentStatus, {
							type: "DELIVER_SUCCEEDED",
						});
						await recordFulfillmentTransition(jobCtx, {
							customerId: grant.customer_id,
							expectedGrant: {
								id: grant.id,
								status: BenefitGrantStatus.GRANTED,
							},
							fulfillmentId: fulfillment.id,
							from: DELIVERABLE_FULFILLMENT_STATUSES,
							patch: {
								status: BenefitFulfillmentStatus.DELIVERED,
								external_ref: link.external_id,
								metadata: { guild_id: guildId, role_id: roleId ?? null },
							},
							event: { kind: "delivered" },
						});
					} catch (error) {
						const message =
							error instanceof Error ? error.message : String(error);
						try {
							await recordFulfillmentTransition(jobCtx, {
								customerId: grant.customer_id,
								expectedGrant: {
									id: grant.id,
									status: BenefitGrantStatus.GRANTED,
								},
								fulfillmentId: fulfillment.id,
								from: FIRST_FAILURE_FULFILLMENT_STATUSES,
								patch: {
									status: BenefitFulfillmentStatus.FAILED,
									last_error: message,
									attempts: (fulfillment.attempts ?? 0) + 1,
								},
								event: { kind: "failed", extra: { error: { message } } },
							});
						} catch (writeError) {
							jobCtx.logger.error(
								"discord deliver: recording FAILED did not commit",
								{
									error: writeError,
								},
							);
						}
						throw error;
					}
				},
				options: {
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			revoke: defineSenlyJob<DiscordJobPayload>({
				handler: async (payload, jobCtx) =>
					revokeProviderAccess(
						jobCtx,
						payload.benefitGrantId,
						PROVIDER,
						async (receipt) => {
							const target = discordBenefitPropertiesSchema.safeParse(
								receipt.metadata,
							);
							if (
								!target.success ||
								!target.data.guild_id ||
								!target.data.role_id ||
								!receipt.external_ref
							)
								throw new ManualRevocationRequired(
									"No recorded Discord guild, role and member. Check access manually.",
								);
							await client.removeGuildMemberRole({
								guildId: target.data.guild_id,
								roleId: target.data.role_id,
								userId: receipt.external_ref,
								botToken: options.botToken,
							});
							return "removed";
						},
					),
				options: {
					attempts: 5,
					backoff: { type: "exponential", delay: 5000 },
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),
		}),

		init: (ctx) => {
			if (!options.clientId || !options.clientSecret || !options.botToken) {
				throw new Error(
					"discord plugin requires clientId, clientSecret and botToken.",
				);
			}
			if (!ctx.secret) {
				ctx.logger.warn(
					"discord plugin: no instance secret configured; OAuth state signing and token sealing will fail.",
				);
			}
		},
	});
};
