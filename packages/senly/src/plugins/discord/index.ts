/**
 * Discord benefit plugin.
 *
 * Delivers a Discord guild membership (plus optional role) when a `DISCORD`
 * benefit is granted. The Discord API is flaky, so the side-effect runs in its
 * own BullMQ jobs — never inside a DB transaction — where it can be retried
 * without touching billing correctness.
 *
 * Identity goes through the shared OAuth primitives: the customer opens
 * `/discord/connect?token=<portal token>`, approves on Discord with an
 * HMAC-signed `state`, and the callback seals both tokens (AES-256-GCM) before
 * storing the `benefit_oauth_link`. `guilds.join` runs with the *user's* token,
 * so we must be able to read it back at delivery time — sealed, never plaintext.
 *
 * SECURITY (owner directive): tokens are sealed before any write; only
 * `identify guilds.join` is requested; no token or bot secret is ever logged.
 */

import { ApiError } from "@senly/errors";
import { transitionBenefitFulfillment } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import { BenefitFulfillmentStatus, BenefitType } from "@senly/shared";
import * as z from "zod";

import { verifyBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import { emitBenefitFulfillmentEvent } from "@/core/benefits/fulfillment-events";
import { signOAuthState, verifyOAuthState } from "@/core/benefits/oauth-state";
import { createSenlyEndpoint } from "@/core/init";
import type { SenlyPluginContext } from "@/core/plugins";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";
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

// Least privilege: `identify` gives us the Discord id/username to target;
// `guilds.join` is the only write we need. Nothing broader.
const SCOPES = "identify guilds.join";
const PROVIDER = "DISCORD" as const;
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location } });

// Assumes the portal shares the API's origin (API at `https://host/api/billing`,
// portal at `https://host/benefits/:token`). If the portal ever moves to its own
// origin, thread it through the factory options.
const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=discord`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/discord/oauth/callback`;

export const discord = (options: DiscordPluginOptions) => {
	const client = options.client ?? createDiscordClient();

	// Runs from the OAuth callback as soon as the customer's identity lands, so
	// benefits granted BEFORE they connected (parked at PENDING with no link)
	// get delivered without waiting for another grant event.
	const enqueuePendingDeliveries = async (
		ctx: SenlyPluginContext,
		customerId: string,
	): Promise<void> => {
		const fulfillments =
			await ctx.internalAdapter.findBenefitFulfillmentsByCustomer(customerId);

		for (const fulfillment of fulfillments) {
			if (fulfillment.provider !== PROVIDER) continue;
			// FAILED is included on purpose: this IS the retry path. A hard-failed
			// delivery would otherwise have no recovery route (the sweep only scans
			// PENDING, and the exhausted BullMQ job is removed).
			if (fulfillment.status === BenefitFulfillmentStatus.DELIVERED) continue;

			const grant = await ctx.internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			if (!grant) continue;

			await ctx.jobs.enqueue(
				"deliver",
				{
					benefitGrantId: grant.id,
					benefitId: grant.benefit_id,
					customerId,
				} satisfies DiscordJobPayload,
				{
					jobId: `discord-deliver:${grant.id}`,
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
			/**
			 * Portal entry: verify the portal token, then send the browser to
			 * Discord's consent screen. The signed `state` binds the flow to this
			 * customer.
			 */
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
							nowSeconds: Math.floor(Date.now() / 1000),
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

			/**
			 * OAuth landing: verify the state, exchange the code, seal the tokens,
			 * store the link, re-drive pending deliveries, then send the browser
			 * back to the portal.
			 */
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
					const nowSeconds = Math.floor(Date.now() / 1000);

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

					// The token exchange hits Discord and can fail (bad/expired code,
					// Discord 5xx). Don't give the customer a raw 500 mid-connect —
					// bounce back to the portal with an error flag so it can retry.
					try {
						const tokens = await client.exchangeCode({
							code: query.code,
							redirectUri: buildRedirectUri(ctx.baseURL),
							clientId: options.clientId,
							clientSecret: options.clientSecret,
						});

						const user = await client.getCurrentUser(tokens.access_token);

						// Seal BOTH tokens before they touch the DB: a dump of
						// `benefit_oauth_links` must never yield a usable token.
						const sealedAccess = sealSecret(tokens.access_token, secret);
						const sealedRefresh = tokens.refresh_token
							? sealSecret(tokens.refresh_token, secret)
							: null;

						await ctx.internalAdapter.upsertBenefitOauthLink({
							customer_id: customerId,
							provider: PROVIDER,
							external_id: user.id,
							external_username: user.username,
							access_token: sealedAccess,
							refresh_token: sealedRefresh,
							scopes: tokens.scope ?? SCOPES,
							expires_at: tokens.expires_in
								? new Date(Date.now() + tokens.expires_in * 1000)
								: null,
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
						jobId: `discord-deliver:${event.benefitGrantId}`,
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
			/**
			 * Deliver the membership. Idempotent + retry-safe: DELIVERED is a no-op,
			 * a missing OAuth link stays PENDING (the callback re-enqueues on
			 * connect), and any API failure records FAILED then rethrows so BullMQ
			 * retries with backoff.
			 */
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

					const link = await jobCtx.internalAdapter.findBenefitOauthLink(
						payload.customerId,
						PROVIDER,
					);
					// Not connected yet: stay PENDING. The callback re-enqueues as
					// soon as the customer links Discord.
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

						// `roles` on the member-create call only applies on 201. For an
						// already-present member (204) the role must be set explicitly.
						if (roleId) {
							await client.addGuildMemberRole({
								guildId,
								userId: link.external_id,
								roleId,
								botToken: options.botToken,
							});
						}

						// Guard the transition before the CAS. `status` is a string
						// union; the values match the enum and DELIVERED is excluded
						// above.
						transitionBenefitFulfillment(
							fulfillment.status as BenefitFulfillmentStatus,
							{ type: "DELIVER_SUCCEEDED" },
						);
						const delivered =
							await jobCtx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
								fulfillment.id,
								[
									BenefitFulfillmentStatus.PENDING,
									BenefitFulfillmentStatus.FAILED,
								],
								{
									status: BenefitFulfillmentStatus.DELIVERED,
									external_ref: link.external_id,
								},
							);
						// Emit only when THIS run won the CAS; a lost race must not
						// re-emit.
						if (delivered) {
							await emitBenefitFulfillmentEvent(jobCtx, delivered, "delivered");
						}
					} catch (error) {
						const message =
							error instanceof Error ? error.message : String(error);
						const failed =
							await jobCtx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
								fulfillment.id,
								[BenefitFulfillmentStatus.PENDING],
								{
									status: BenefitFulfillmentStatus.FAILED,
									last_error: message,
									attempts: (fulfillment.attempts ?? 0) + 1,
								},
							);
						// Emit only on a winning CAS, best-effort: the emit must never
						// mask the real delivery error we rethrow below.
						if (failed) {
							try {
								await emitBenefitFulfillmentEvent(jobCtx, failed, "failed", {
									error: { message },
								});
							} catch {
								// swallow: the original error still propagates.
							}
						}
						// Rethrow so BullMQ retries with backoff.
						throw error;
					}
				},
				options: {
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
					// Drop terminal jobs. The callback and the sweep BOTH re-enqueue
					// `deliver` with the same stable jobId, and BullMQ dedupes a
					// re-add against any retained job of that id — a completed
					// pre-connect run would otherwise swallow every later re-drive.
					// Double-delivery is prevented by the fulfillment-status CAS, so
					// dropping is safe.
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/**
			 * Revoke: remove only the role, not the guild membership — the customer
			 * may be in the guild for other reasons. Errors are logged, not thrown:
			 * an unreachable Discord must not wedge the queue.
			 */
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
