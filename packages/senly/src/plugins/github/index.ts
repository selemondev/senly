/**
 * GitHub Repository benefit plugin.
 *
 * Opt-in integration that invites the customer as a collaborator on a GitHub
 * repository when a `GITHUB_REPOSITORY` benefit is granted. It reacts to the
 * core `onBenefitGranted`/`onBenefitRevoked` lifecycle hooks and performs the
 * actual side-effect in its own BullMQ jobs — never inside a DB transaction — so
 * a flaky GitHub API can be retried without touching billing correctness.
 *
 * Identity is threaded through the shared OAuth broker primitives: the customer
 * opens `/github/connect?token=<portal token>`, is bounced through GitHub's
 * OAuth screen carrying an HMAC-signed `state`, and the callback seals their
 * `access_token` (AES-256-GCM via secret-box) before persisting the
 * `benefit_oauth_link`. We only need the customer's login to invite them, so the
 * least-privilege scope `read:user` is requested. GitHub OAuth apps do NOT issue
 * refresh tokens by default, so `refresh_token` is stored null.
 *
 * The invitation itself uses the MERCHANT's repo-admin token (`options.token`),
 * which is config — never DB-persisted and never logged.
 *
 * SECURITY (owner directive): the customer's OAuth access token is sealed via
 * secret-box before any write; the least-privilege scope `read:user` is
 * requested; no token or client secret is ever logged.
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
import { sealSecret } from "@/core/security/secret-box";
import { createGithubClient } from "./client";
import type { GithubJobPayload, GithubPluginOptions } from "./types";

export { createGithubClient } from "./client";
export { githubErrors } from "./errors";
export type {
	GithubClient,
	GithubPluginOptions,
	GithubTokenResponse,
	GithubUser,
} from "./types";

// Least-privilege: `read:user` is the ONLY scope needed to resolve the
// customer's login so we can address the collaborator invite. No repo scope, no
// email — the merchant token (not the customer's) performs the write.
const SCOPES = "read:user";
const PROVIDER = "GITHUB_REPOSITORY" as const;
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location } });

// The web portal is assumed to share the API's origin (e.g. API at
// `https://host/api/billing`, portal page at `https://host/benefits/:token`).
// Documented assumption — see the plugin README/handoff. If the portal is ever
// hosted on a separate origin, thread that origin through the factory options.
const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=github`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/github/oauth/callback`;

export const github = (options: GithubPluginOptions) => {
	const client = options.client ?? createGithubClient();

	// Re-enqueue delivery for every PENDING GitHub fulfillment a customer owns.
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
			// Re-drive anything not already delivered (FAILED included): this is the
			// customer "Retry" path, the only recovery route for a hard-failed
			// delivery. FAILED -> DELIVERED is permitted by the CAS + machine.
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
				} satisfies GithubJobPayload,
				{
					jobId: `github-deliver:${grant.id}`,
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
				},
			);
		}
	};

	return defineSenlyPlugin({
		id: "github",
		version: "1.0.0",

		endpoints: (ctx) => ({
			/**
			 * http — entry point for "Connect GitHub" on the customer portal.
			 * `GET /github/connect?token=<portal token>`. Verifies the portal token,
			 * then 302-redirects the browser to GitHub's OAuth consent screen with an
			 * HMAC-signed `state` binding this flow to the customer.
			 */
			connect: createSenlyEndpoint(
				"/github/connect",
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
			 * http — GitHub's OAuth redirect target.
			 * `GET /github/oauth/callback?code=…&state=…`. Verifies the signed state,
			 * exchanges the code, seals the access token, upserts the
			 * `benefit_oauth_link`, then re-enqueues delivery for the customer's
			 * pending GitHub benefits and bounces the browser back to the portal.
			 */
			oauthCallback: createSenlyEndpoint(
				"/github/oauth/callback",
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

					// Token exchange + user lookup hit GitHub and can fail (bad/expired
					// code, GitHub 5xx). Bounce the customer back to the portal with an
					// error flag rather than surfacing a raw 500 mid-connect.
					try {
						const tokens = await client.exchangeCode({
							code: query.code,
							redirectUri: buildRedirectUri(ctx.baseURL),
							clientId: options.clientId,
							clientSecret: options.clientSecret,
						});

						const user = await client.getCurrentUser(tokens.access_token);

						// SECURE BY DEFAULT: seal the access token before it touches the DB.
						// A dump of `benefit_oauth_links` never yields a usable GitHub token.
						// GitHub OAuth apps issue no refresh token by default -> store null.
						const sealedAccess = sealSecret(tokens.access_token, secret);

						await ctx.internalAdapter.upsertBenefitOauthLink({
							customer_id: customerId,
							provider: PROVIDER,
							external_id: String(user.id),
							external_username: user.login,
							access_token: sealedAccess,
							refresh_token: null,
							scopes: tokens.scope ?? SCOPES,
							expires_at: null,
						});

						await enqueuePendingDeliveries(ctx, customerId);

						return redirect(
							buildPortalReturnUrl(ctx.baseURL, state.portalToken),
						);
					} catch (error) {
						ctx.logger.error("github oauth callback failed", {
							error: error instanceof Error ? error.message : String(error),
						});
						return redirect(
							`${new URL(ctx.baseURL).origin}/benefits/${state.portalToken}?error=github_connect_failed`,
						);
					}
				},
			),
		}),

		hooks: {
			onBenefitGranted: async (event, ctx) => {
				if (event.benefitType !== BenefitType.GITHUB_REPOSITORY) return;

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
					} satisfies GithubJobPayload,
					{
						jobId: `github-deliver:${event.benefitGrantId}`,
						attempts: 5,
						backoff: { type: "exponential", delay: 5_000 },
					},
				);
			},

			onBenefitRevoked: async (event, ctx) => {
				if (event.benefitType !== BenefitType.GITHUB_REPOSITORY) return;

				await ctx.jobs.enqueue("revoke", {
					benefitGrantId: event.benefitGrantId,
					benefitId: event.benefitId,
					customerId: event.customerId,
				} satisfies GithubJobPayload);
			},
		},

		jobs: () => ({
			/**
			 * Invite the customer as a collaborator. Idempotent + retry-safe: a
			 * DELIVERED fulfillment is a no-op; a missing OAuth link parks the
			 * fulfillment at PENDING (the OAuth callback re-enqueues once the customer
			 * connects); any API failure records FAILED and RETHROWS so BullMQ retries
			 * with backoff.
			 *
			 * NOTE on semantics: for a user who is not yet a collaborator, GitHub
			 * creates a PENDING INVITATION (201) that the user must accept before they
			 * gain access. "DELIVERED" here therefore means the invitation was SENT —
			 * an honest fulfillment semantic identical to Polar's GitHub benefit (we
			 * cannot force-accept on the user's behalf). An already-collaborator (204)
			 * is likewise DELIVERED.
			 */
			deliver: defineSenlyJob<GithubJobPayload>({
				handler: async (payload, jobCtx) => {
					const benefit = await jobCtx.internalAdapter.findBenefitById(
						payload.benefitId,
					);
					if (!benefit) {
						jobCtx.logger.warn("github deliver: benefit not found", {
							benefitId: payload.benefitId,
						});
						return;
					}

					const properties = (benefit.properties ?? {}) as Record<
						string,
						unknown
					>;
					const owner = properties.owner as string | undefined;
					const repository = properties.repository as string | undefined;
					const permission = properties.permission as string | undefined;

					const fulfillment =
						await jobCtx.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
							payload.benefitGrantId,
							PROVIDER,
						);
					if (!fulfillment) {
						jobCtx.logger.warn("github deliver: fulfillment missing", {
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
					// delivery the moment the customer links their GitHub identity.
					if (!link) {
						jobCtx.logger.debug(
							"github deliver: customer not linked, leaving PENDING",
							{ customerId: payload.customerId },
						);
						return;
					}

					try {
						if (!owner || !repository) {
							throw new ApiError(
								`GitHub benefit ${benefit.id} is missing owner/repository`,
								"GITHUB_BENEFIT_MISSING_REPO",
								400,
							);
						}

						// We invite by the customer's GitHub LOGIN (external_username), not
						// their numeric id — the collaborators endpoint keys on login.
						const username = link.external_username;
						if (!username) {
							throw new ApiError(
								"GitHub OAuth link is missing the customer login",
								"GITHUB_LINK_MISSING_USERNAME",
								400,
							);
						}

						await client.addCollaborator({
							owner,
							repo: repository,
							username,
							permission,
							token: options.token,
						});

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
									external_ref: username,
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
					// Remove terminal jobs so the OAuth callback + sweep re-enqueue of the
					// same stable jobId (`github-deliver:${grantId}`) is not swallowed by a
					// retained completed pre-connect run (which returns while the customer
					// is still unlinked), leaving them never invited. The fulfillment CAS
					// already prevents double-delivery, so dropping terminal jobs is safe.
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/**
			 * Remove the collaborator / cancel the invitation (best-effort). Errors
			 * are swallowed + logged: a revoke that can't reach GitHub must not wedge
			 * the queue.
			 */
			revoke: defineSenlyJob<GithubJobPayload>({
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
					const owner = properties.owner as string | undefined;
					const repository = properties.repository as string | undefined;
					const username = link.external_username;
					if (!owner || !repository || !username) return;

					try {
						await client.removeCollaborator({
							owner,
							repo: repository,
							username,
							token: options.token,
						});
					} catch (error) {
						const message =
							error instanceof Error ? error.message : String(error);
						jobCtx.logger.warn("github revoke: collaborator removal failed", {
							benefitGrantId: payload.benefitGrantId,
							error: message,
						});
					}
				},
				options: { attempts: 3 },
			}),
		}),

		init: (ctx) => {
			if (!options.clientId || !options.clientSecret || !options.token) {
				throw new Error(
					"github plugin requires clientId, clientSecret and token.",
				);
			}
			if (!ctx.options.secret) {
				ctx.logger.warn(
					"github plugin: no instance secret configured; OAuth state signing and token sealing will fail.",
				);
			}
		},
	});
};
