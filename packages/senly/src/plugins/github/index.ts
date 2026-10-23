// Delivery runs in BullMQ jobs, never inside a DB transaction, because the GitHub API is flaky.
// The customer's token only learns their login and is sealed before any write; the invite uses the merchant's token. Tokens are never logged.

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

// Least privilege: `read:user` for the login only; the merchant's token performs the write.
const SCOPES = "read:user";
const PROVIDER = "GITHUB_REPOSITORY" as const;
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location } });

// Assumes the portal shares the API's origin; pass it through the factory options if that changes.
const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=github`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/github/oauth/callback`;

export const github = (options: GithubPluginOptions) => {
	const client = options.client ?? createGithubClient();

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
				} satisfies GithubJobPayload,
				{
					jobId: benefitDeliveryJobId("github", grant.id),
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
			/** Portal entry: verifies the portal token and redirects to GitHub's consent screen; the signed `state` binds the flow to this customer. */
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
							nowSeconds: Math.floor(realClock.now().getTime() / 1000),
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

					// The exchange can fail (expired code, GitHub 5xx), so bounce back to the portal with an error flag instead of a raw 500.
					try {
						const tokens = await client.exchangeCode({
							code: query.code,
							redirectUri: buildRedirectUri(ctx.baseURL),
							clientId: options.clientId,
							clientSecret: options.clientSecret,
						});

						const user = await client.getCurrentUser(tokens.access_token);

						// Seal the token so a dump of `benefit_oauth_links` never yields a usable one; GitHub OAuth apps issue no refresh token.
						const sealedAccess = sealSecret(tokens.access_token, secret);

						await runWithTransaction(ctx.adapter, async () => {
							await emitCustomerStateChanged(ctx, customerId);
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
						jobId: benefitDeliveryJobId("github", event.benefitGrantId),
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
			 * Idempotent: DELIVERED is a no-op, an unlinked customer stays PENDING, and API errors record FAILED then rethrow for retry.
			 * DELIVERED means the invitation was sent; a new collaborator must still accept it.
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

					const grant = await jobCtx.internalAdapter.findBenefitGrantById(
						payload.benefitGrantId,
					);
					if (grant?.status !== BenefitGrantStatus.GRANTED) return;

					const link = await jobCtx.internalAdapter.findBenefitOauthLink(
						payload.customerId,
						PROVIDER,
					);
					// Not connected yet: stay PENDING; the callback re-enqueues once the customer links GitHub.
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

						// The collaborators endpoint keys on login, not the numeric id.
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
								external_ref: username,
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
								"github deliver: recording FAILED did not commit",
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
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/** Removes the collaborator or cancels the invitation; logs errors so an unreachable GitHub can't wedge the queue. */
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
