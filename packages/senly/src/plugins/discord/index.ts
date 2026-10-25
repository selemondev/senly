// Delivery runs in BullMQ jobs, never inside a DB transaction, because the Discord API is flaky.
// `guilds.join` needs the user's token at delivery time, so both OAuth tokens are sealed before any write and never logged.

import { ApiError } from "@senly/errors";
import { transitionBenefitFulfillment } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
} from "@senly/shared";
import * as z from "zod";

import { verifyBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import { recordFulfillmentTransition } from "@/core/benefits/fulfillment-events";
import { signOAuthState, verifyOAuthState } from "@/core/benefits/oauth-state";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { createSenlyEndpoint } from "@/core/init";
import type { SenlyPluginContext } from "@/core/plugins";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";
import { benefitDeliveryJobId } from "@/core/plugins/job-ids";
import { openSecret, sealSecret } from "@/core/security/secret-box";

import { createDiscordClient } from "./client";
import type { DiscordJobPayload, DiscordPluginOptions } from "./types";

export { createDiscordClient } from "./client";
export { discordErrors } from "./errors";
export type {
	DiscordClient,
	DiscordPluginOptions,
	DiscordTokenResponse,
	DiscordUser,
} from "./types";

// Least privilege: `identify` for the target id, `guilds.join` for the only write.
const SCOPES = "identify guilds.join";
const PROVIDER = "DISCORD" as const;
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location } });

// Assumes the portal shares the API's origin; pass it through the factory options if that changes.
const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=discord`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/discord/oauth/callback`;

export const discord = (options: DiscordPluginOptions) => {
	const client = options.client ?? createDiscordClient();

	// Called from the OAuth callback so benefits granted before the customer connected deliver without another grant.
	const enqueuePendingDeliveries = async (
		ctx: SenlyPluginContext,
		customerId: string,
	): Promise<void> => {
		const fulfillments =
			await ctx.internalAdapter.findBenefitFulfillmentsByCustomer(customerId);

		for (const fulfillment of fulfillments) {
			if (fulfillment.provider !== PROVIDER) continue;
			// FAILED is retried here on purpose: the sweep only scans PENDING and the exhausted job is gone.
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

		endpoints: (ctx) => ({
			/** Portal entry: verifies the portal token and redirects to Discord's consent screen; the signed `state` binds the flow to this customer. */
			connect: createSenlyEndpoint(
				"/discord/connect",
				{
					method: "GET",
					metadata: { scope: "http" },
					query: z.object({ token: z.string().min(1) }),
					use: [ctx.rateLimit({ max: 30, window: 60 })],
				},
				async ({ query }) => {
					const secret = ctx.options.secret ?? "";
					const customerId = verifyBenefitPortalToken(query.token, secret);
					if (!customerId) {
						return new Response("Not found", { status: 404 });
					}

					const state = signOAuthState(
						{
							portalToken: query.token,
							provider: PROVIDER,
							nowSeconds: Math.floor(realClock.now().getTime() / 1000),
						},
						secret,
					);

					const authorizeUrl = new URL(AUTHORIZE_URL);
					authorizeUrl.searchParams.set("client_id", options.clientId);
					authorizeUrl.searchParams.set("response_type", "code");
					authorizeUrl.searchParams.set("scope", SCOPES);
					authorizeUrl.searchParams.set(
						"redirect_uri",
						buildRedirectUri(ctx.baseURL),
					);
					authorizeUrl.searchParams.set("state", state);

					return redirect(authorizeUrl.toString());
				},
			),

			oauthCallback: createSenlyEndpoint(
				"/discord/oauth/callback",
				{
					method: "GET",
					metadata: { scope: "http" },
					query: z.object({
						code: z.string().min(1),
						state: z.string().min(1),
					}),
					use: [ctx.rateLimit({ max: 30, window: 60 })],
				},
				async ({ query }) => {
					const secret = ctx.options.secret ?? "";
					const nowSeconds = Math.floor(realClock.now().getTime() / 1000);

					const state = verifyOAuthState(query.state, secret, nowSeconds);
					if (!state || state.provider !== PROVIDER) {
						return new Response("Invalid OAuth state", { status: 400 });
					}

					const customerId = verifyBenefitPortalToken(
						state.portalToken,
						secret,
					);
					if (!customerId) {
						return new Response("Invalid portal token", { status: 400 });
					}

					// The exchange can fail (expired code, Discord 5xx), so bounce back to the portal with an error flag instead of a raw 500.
					try {
						const tokens = await client.exchangeCode({
							code: query.code,
							redirectUri: buildRedirectUri(ctx.baseURL),
							clientId: options.clientId,
							clientSecret: options.clientSecret,
						});

						const user = await client.getCurrentUser(tokens.access_token);

						// Seal both tokens so a dump of `benefit_oauth_links` never yields a usable token.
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
						);
					} catch (error) {
						ctx.logger.error("discord oauth callback failed", {
							error: error instanceof Error ? error.message : String(error),
						});
						return redirect(
							`${new URL(ctx.baseURL).origin}/benefits/${state.portalToken}?error=discord_connect_failed`,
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

				await ctx.jobs.enqueue("revoke", {
					benefitGrantId: event.benefitGrantId,
					benefitId: event.benefitId,
					customerId: event.customerId,
				} satisfies DiscordJobPayload);
			},
		},

		jobs: () => ({
			/** Idempotent: DELIVERED is a no-op, an unlinked customer stays PENDING until the callback re-enqueues, and API errors record FAILED then rethrow for retry. */
			deliver: defineSenlyJob<DiscordJobPayload>({
				handler: async (payload, jobCtx) => {
					const secret = jobCtx.options.secret ?? "";
					const benefit = await jobCtx.internalAdapter.findBenefitById(
						payload.benefitId,
					);
					if (!benefit) {
						jobCtx.logger.warn("discord deliver: benefit not found", {
							benefitId: payload.benefitId,
						});
						return;
					}

					const properties = (benefit.properties ?? {}) as Record<
						string,
						unknown
					>;
					const guildId = properties.guild_id as string | undefined;
					const roleId = properties.role_id as string | undefined;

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
					// Not connected yet: stay PENDING; the callback re-enqueues once the customer links Discord.
					if (!link) {
						jobCtx.logger.debug(
							"discord deliver: customer not linked, leaving PENDING",
							{ customerId: payload.customerId },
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

						const accessToken = openSecret(link.access_token, secret);

						await client.addGuildMember({
							guildId,
							userId: link.external_id,
							botToken: options.botToken,
							accessToken,
							roles: roleId ? [roleId] : undefined,
						});

						// `roles` on member-create applies only on 201, so an existing member (204) gets the role explicitly.
						if (roleId) {
							await client.addGuildMemberRole({
								guildId,
								userId: link.external_id,
								roleId,
								botToken: options.botToken,
							});
						}

						// `status` is a string union matching the enum, and DELIVERED is excluded above.
						transitionBenefitFulfillment(
							fulfillment.status as BenefitFulfillmentStatus,
							{ type: "DELIVER_SUCCEEDED" },
						);
						await recordFulfillmentTransition(jobCtx, {
							customerId: grant.customer_id,
							fulfillmentId: fulfillment.id,
							from: [
								BenefitFulfillmentStatus.PENDING,
								BenefitFulfillmentStatus.FAILED,
							],
							patch: {
								status: BenefitFulfillmentStatus.DELIVERED,
								external_ref: link.external_id,
							},
							event: { kind: "delivered" },
						});
					} catch (error) {
						const message =
							error instanceof Error ? error.message : String(error);
						try {
							await recordFulfillmentTransition(jobCtx, {
								customerId: grant.customer_id,
								fulfillmentId: fulfillment.id,
								from: [BenefitFulfillmentStatus.PENDING],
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
								{ error: writeError },
							);
						}
						// Rethrow so BullMQ retries with backoff.
						throw error;
					}
				},
				options: {
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
					// Drop terminal jobs: callback and sweep re-enqueue the same jobId, which a retained run would swallow; the CAS prevents double delivery.
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/** Removes only the role, since the customer may be in the guild for other reasons; logs errors so an unreachable Discord can't wedge the queue. */
			revoke: defineSenlyJob<DiscordJobPayload>({
				handler: async (payload, jobCtx) => {
					const link = await jobCtx.internalAdapter.findBenefitOauthLink(
						payload.customerId,
						PROVIDER,
					);
					if (!link) return;

					const benefit = await jobCtx.internalAdapter.findBenefitById(
						payload.benefitId,
					);
					if (!benefit) return;

					const properties = (benefit.properties ?? {}) as Record<
						string,
						unknown
					>;
					const guildId = properties.guild_id as string | undefined;
					const roleId = properties.role_id as string | undefined;
					if (!guildId || !roleId) return;

					try {
						await client.removeGuildMemberRole({
							guildId,
							userId: link.external_id,
							roleId,
							botToken: options.botToken,
						});
					} catch (error) {
						const message =
							error instanceof Error ? error.message : String(error);
						jobCtx.logger.warn("discord revoke: role removal failed", {
							benefitGrantId: payload.benefitGrantId,
							error: message,
						});
					}
				},
				options: { attempts: 3 },
			}),
		}),

		init: (ctx) => {
			if (!options.clientId || !options.clientSecret || !options.botToken) {
				throw new Error(
					"discord plugin requires clientId, clientSecret and botToken.",
				);
			}
			if (!ctx.options.secret) {
				ctx.logger.warn(
					"discord plugin: no instance secret configured; OAuth state signing and token sealing will fail.",
				);
			}
		},
	});
};
