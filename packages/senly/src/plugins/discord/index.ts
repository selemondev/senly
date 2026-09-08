/**
 * Discord benefit plugin.
 *
 * Opt-in integration that delivers a Discord guild membership (and optional
 * role) when a `DISCORD` benefit is granted. It reacts to the core
 * `onBenefitGranted`/`onBenefitRevoked` lifecycle hooks and performs the actual
 * side-effect in its own BullMQ jobs — never inside a DB transaction — so a
 * flaky Discord API can be retried without touching billing correctness.
 *
 * Identity is threaded through the shared OAuth broker primitives: the customer
 * opens `/discord/connect?token=<portal token>`, is bounced through Discord's
 * OAuth screen carrying an HMAC-signed `state`, and the callback seals their
 * `access_token`/`refresh_token` (AES-256-GCM via secret-box) before persisting
 * the `benefit_oauth_link`. `guilds.join` needs the *user's* token, so Senly
 * must be able to read it back at delivery time — hence sealed, never plaintext.
 *
 * SECURITY (owner directive): OAuth tokens are sealed via secret-box before any
 * write; the least-privilege scopes `identify guilds.join` are requested; no
 * token or bot secret is ever logged.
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

// Least-privilege: `identify` reads the customer's Discord id/username so we can
// address the guild-member call; `guilds.join` is the ONLY write scope needed to
// add them to the guild. No `email`, no `guilds` read, nothing broader.
const SCOPES = "identify guilds.join";
const PROVIDER = "DISCORD" as const;
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location } });

// The web portal is assumed to share the API's origin (e.g. API at
// `https://host/api/billing`, portal page at `https://host/benefits/:token`).
// Documented assumption — see the plugin README/handoff. If the portal is ever
// hosted on a separate origin, thread that origin through the factory options.
const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=discord`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/discord/oauth/callback`;

export const discord = (options: DiscordPluginOptions) => {
	const client = options.client ?? createDiscordClient();

	// Re-enqueue delivery for every PENDING Discord fulfillment a customer owns.
	// Called from the OAuth callback the moment their identity lands, so a benefit
	// granted BEFORE they connected (which parked its fulfillment at PENDING with
	// no link) gets delivered without waiting for another grant event.
	const enqueuePendingDeliveries = async (
		ctx: SenlyPluginContext,
		customerId: string,
	): Promise<void> => {
		const fulfillments =
			await ctx.internalAdapter.findBenefitFulfillmentsByCustomer(customerId);

		for (const fulfillment of fulfillments) {
			if (fulfillment.provider !== PROVIDER) continue;
			// Re-drive anything not already delivered. FAILED is included on purpose:
			// this runs when the customer (re)connects, which is exactly the "Retry"
			// path — a hard-failed delivery would otherwise have NO recovery route
			// (the sweep scans PENDING only, and the exhausted BullMQ job is removed).
			// The delivery CAS + machine allow FAILED -> DELIVERED for this.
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
			 * http — entry point for "Connect Discord" on the customer portal.
			 * `GET /discord/connect?token=<portal token>`. Verifies the portal token,
			 * then 302-redirects the browser to Discord's OAuth consent screen with an
			 * HMAC-signed `state` binding this flow to the customer.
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
			 * http — Discord's OAuth redirect target.
			 * `GET /discord/oauth/callback?code=…&state=…`. Verifies the signed state,
			 * exchanges the code, seals the tokens, upserts the `benefit_oauth_link`,
			 * then re-enqueues delivery for the customer's pending Discord benefits and
			 * bounces the browser back to the portal.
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

					// The token exchange + user lookup hit Discord and can fail (bad or
					// expired code, Discord 5xx). Don't surface a raw 500 to the customer
					// mid-connect — log it and bounce them back to the portal with an
					// error flag so the page can offer a retry.
					try {
						const tokens = await client.exchangeCode({
							code: query.code,
							redirectUri: buildRedirectUri(ctx.baseURL),
							clientId: options.clientId,
							clientSecret: options.clientSecret,
						});

						const user = await client.getCurrentUser(tokens.access_token);

						// SECURE BY DEFAULT: seal BOTH tokens before they touch the DB. A
						// dump of `benefit_oauth_links` never yields a usable Discord token.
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
			 * Deliver the Discord membership. Idempotent + retry-safe: a DELIVERED
			 * fulfillment is a no-op; a missing OAuth link parks the fulfillment at
			 * PENDING (the OAuth callback re-enqueues once the customer connects); any
			 * API failure records FAILED and RETHROWS so BullMQ retries with backoff.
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
					// Not connected yet: leave PENDING. The OAuth callback re-enqueues
					// delivery the moment the customer links their Discord identity.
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

						// Adding the member with `roles` only assigns them on CREATE (201).
						// For an already-present member (204) the role must be set
						// explicitly; the call is idempotent (204 whether or not they had it).
						if (roleId) {
							await client.addGuildMemberRole({
								guildId,
								userId: link.external_id,
								roleId,
								botToken: options.botToken,
							});
						}

						// Guard the transition (mirrors grant-service) before the CAS. The
						// response's `status` is the zod string union; cast to the enum
						// (identical values, already narrowed out of DELIVERED above).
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
						// Emit the lifecycle event only when THIS run won the CAS (mirrors
						// grant-service); a lost race returns null and must not re-emit.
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
						// Emit only on a winning CAS, and best-effort: a throw from the
						// emit must never mask the real delivery error we rethrow below.
						if (failed) {
							try {
								await emitBenefitFulfillmentEvent(jobCtx, failed, "failed", {
									error: { message },
								});
							} catch {
								// best-effort: swallow so the original error still propagates.
							}
						}
						// Rethrow so BullMQ retries with exponential backoff.
						throw error;
					}
				},
				options: {
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
					// Remove the job once it reaches a terminal state. The OAuth callback
					// and the fulfillment sweep BOTH re-enqueue `deliver` with the SAME
					// stable jobId (`discord-deliver:${grantId}`); BullMQ dedupes a re-add
					// against any retained job of that id, so a completed pre-connect run
					// (which returns while the customer is still unlinked) would otherwise
					// silently swallow every later re-drive and the member is never added.
					// Double-delivery is already prevented by the fulfillment-status CAS,
					// so dropping terminal jobs is safe.
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/**
			 * Revoke the Discord role (best-effort). We remove only the role, not the
			 * guild membership itself — the customer may be in the guild for other
			 * reasons. Errors are swallowed + logged: a revoke that can't reach Discord
			 * must not wedge the queue.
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
