/**
 * GitHub Repository benefit plugin.
 *
 * Invites the customer as a repository collaborator when a `GITHUB_REPOSITORY`
 * benefit is granted. The GitHub API is flaky, so the side-effect runs in its
 * own BullMQ jobs — never inside a DB transaction — where it can be retried
 * without touching billing correctness.
 *
 * Identity goes through the shared OAuth primitives: the customer opens
 * `/github/connect?token=<portal token>`, approves on GitHub with an
 * HMAC-signed `state`, and the callback seals the access token (AES-256-GCM)
 * before storing the `benefit_oauth_link`. We only need the customer's login to
 * invite them, so `read:user` is the only scope. GitHub OAuth apps issue no
 * refresh token by default, so `refresh_token` is stored null.
 *
 * The invitation itself uses the MERCHANT's repo-admin token (`options.token`) —
 * config, never DB-persisted, never logged.
 *
 * SECURITY (owner directive): the customer's access token is sealed before any
 * write; no token or client secret is ever logged.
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

// Least privilege: `read:user` gives us the login to target the invite. No repo
// scope, no email — the merchant token (not the customer's) performs the write.
const SCOPES = "read:user";
const PROVIDER = "GITHUB_REPOSITORY" as const;
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location } });

// Assumes the portal shares the API's origin (API at `https://host/api/billing`,
// portal at `https://host/benefits/:token`). If the portal ever moves to its own
// origin, thread it through the factory options.
const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=github`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/github/oauth/callback`;

export const github = (options: GithubPluginOptions) => {
	const client = options.client ?? createGithubClient();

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
			 * Portal entry: verify the portal token, then send the browser to
			 * GitHub's consent screen. The signed `state` binds the flow to this
			 * customer.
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
			 * OAuth landing: verify the state, exchange the code, seal the access
			 * token, store the link, re-drive pending deliveries, then send the
			 * browser back to the portal.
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

					// The token exchange hits GitHub and can fail (bad/expired code,
					// GitHub 5xx). Don't give the customer a raw 500 mid-connect —
					// bounce back to the portal with an error flag so it can retry.
					try {
						const tokens = await client.exchangeCode({
							code: query.code,
							redirectUri: buildRedirectUri(ctx.baseURL),
							clientId: options.clientId,
							clientSecret: options.clientSecret,
						});

						const user = await client.getCurrentUser(tokens.access_token);

						// Seal the access token before it touches the DB: a dump of
						// `benefit_oauth_links` must never yield a usable token. GitHub
						// OAuth apps issue no refresh token by default -> store null.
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
			 * Invite the customer as a collaborator. Idempotent + retry-safe:
			 * DELIVERED is a no-op, a missing OAuth link stays PENDING (the callback
			 * re-enqueues on connect), and any API failure records FAILED then
			 * rethrows so BullMQ retries with backoff.
			 *
			 * Semantics: for a non-collaborator, GitHub creates a PENDING INVITATION
			 * (201) the user must accept — we cannot accept for them. DELIVERED
			 * therefore means the invitation was SENT; an existing collaborator
			 * (204) is also DELIVERED.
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
					// Not connected yet: stay PENDING. The callback re-enqueues as
					// soon as the customer links GitHub.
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

						// Invite by the customer's GitHub LOGIN (external_username), not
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
									external_ref: username,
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
				},
			}),

			/**
			 * Revoke: remove the collaborator or cancel the invitation, best-effort.
			 * Errors are logged, not thrown: an unreachable GitHub must not wedge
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
