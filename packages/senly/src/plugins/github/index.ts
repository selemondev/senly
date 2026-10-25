// Delivery runs in BullMQ jobs, never inside a DB transaction, because the GitHub API is flaky.
// The customer's token only learns their login and is sealed before any write; the invite uses the merchant's credential. Tokens are never logged.

import { ApiError } from "@senly/errors";
import { transitionBenefitFulfillment } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
} from "@senly/shared";
import * as z from "zod";

import { verifyBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import {
	MAX_FULFILLMENT_ATTEMPTS,
	recordFulfillmentTransition,
} from "@/core/benefits/fulfillment-events";
import { signOAuthState, verifyOAuthState } from "@/core/benefits/oauth-state";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { createSenlyEndpoint } from "@/core/init";
import type { SenlyPluginContext } from "@/core/plugins";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";
import { isSenlyPluginError } from "@/core/plugins/errors";
import { benefitDeliveryJobId } from "@/core/plugins/job-ids";
import type { BenefitFulfillmentResponse } from "@/core/schemas";
import { sealSecret } from "@/core/security/secret-box";

import { createGithubClient } from "./client";
import type { GithubCredentials, GithubRepository } from "./credentials";
import { createGithubCredentials } from "./credentials";
import type { GithubJobPayload, GithubPluginOptions } from "./types";

export { createGithubClient } from "./client";
export { createGithubCredentials } from "./credentials";
export type { GithubCredentials, GithubRepository } from "./credentials";
export { githubErrors } from "./errors";
export type {
	GithubClient,
	GithubInvitation,
	GithubPluginOptions,
	GithubTokenResponse,
	GithubUser,
} from "./types";

// Least privilege: `read:user` for the login only; the merchant's credential performs the write.
const SCOPES = "read:user";
const PROVIDER = "GITHUB_REPOSITORY" as const;
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
// GitHub expires an unaccepted repository invitation after 7 days.
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DELIVER_JOB_OPTIONS = {
	attempts: 5,
	backoff: { type: "exponential", delay: 5_000 },
} as const;

type DeliveryMetadata = {
	owner: string;
	repository: string;
	permission: string | null;
	login: string;
	invited: boolean;
	invitation_id: number | null;
	invited_at: string | null;
	preexisting: boolean;
};

const readDeliveryMetadata = (
	fulfillment: BenefitFulfillmentResponse | null,
): DeliveryMetadata | null => {
	const metadata = fulfillment?.metadata;
	if (
		!metadata ||
		typeof metadata.owner !== "string" ||
		typeof metadata.repository !== "string" ||
		typeof metadata.login !== "string"
	) {
		return null;
	}
	return {
		owner: metadata.owner,
		repository: metadata.repository,
		permission:
			typeof metadata.permission === "string" ? metadata.permission : null,
		login: metadata.login,
		invited: metadata.invited === true,
		invitation_id:
			typeof metadata.invitation_id === "number"
				? metadata.invitation_id
				: null,
		invited_at:
			typeof metadata.invited_at === "string" ? metadata.invited_at : null,
		preexisting: metadata.preexisting === true,
	};
};

const invitationExpired = (
	metadata: DeliveryMetadata | null,
	nowMs: number,
): metadata is DeliveryMetadata & { invited_at: string } =>
	metadata?.invited === true &&
	metadata.invited_at !== null &&
	Date.parse(metadata.invited_at) <= nowMs - INVITATION_TTL_MS;

const sameLogin = (a: string | null, b: string): boolean =>
	a?.toLowerCase() === b.toLowerCase();

const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location } });

// Assumes the portal shares the API's origin; pass it through the factory options if that changes.
const buildPortalReturnUrl = (baseURL: string, portalToken: string): string =>
	`${new URL(baseURL).origin}/benefits/${portalToken}?connected=github`;

const buildRedirectUri = (baseURL: string): string =>
	`${baseURL}/github/oauth/callback`;

export const github = (options: GithubPluginOptions) => {
	const client =
		options.client ??
		createGithubClient({
			apiBase: options.apiBase,
			fetchImpl: options.fetchImpl,
		});
	let credentials: GithubCredentials | undefined;
	const getCredentials = (): GithubCredentials => {
		credentials ??= createGithubCredentials({
			token: options.token,
			app: options.app,
			apiBase: options.apiBase,
			fetchImpl: options.fetchImpl,
		});
		return credentials;
	};

	// Called from the OAuth callback so benefits granted before the customer connected deliver without another grant,
	// and an invitation that expired unaccepted is sent again.
	const enqueuePendingDeliveries = async (
		ctx: SenlyPluginContext,
		customerId: string,
	): Promise<void> => {
		const fulfillments =
			await ctx.internalAdapter.findBenefitFulfillmentsByCustomer(customerId);
		const nowMs = realClock.now().getTime();

		for (const fulfillment of fulfillments) {
			if (fulfillment.provider !== PROVIDER) continue;
			// FAILED is retried here on purpose: the sweep only scans PENDING and the exhausted job is gone.
			if (
				fulfillment.status === BenefitFulfillmentStatus.DELIVERED &&
				!invitationExpired(readDeliveryMetadata(fulfillment), nowMs)
			) {
				continue;
			}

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
					...DELIVER_JOB_OPTIONS,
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
							error: errorMessage(error),
						});
						return redirect(
							`${new URL(ctx.baseURL).origin}/benefits/${state.portalToken}?error=github_connect_failed`,
						);
					}
				},
			),

			/** server: the repositories the merchant's credential administers, for the Studio benefit form. */
			listRepositories: createSenlyEndpoint(
				"/github/internal/repositories",
				{
					method: "GET",
					metadata: { scope: "server" },
				},
				async () => {
					try {
						const repositories = await getCredentials().listRepositories();
						return {
							object: "list" as const,
							data: repositories.map((repository) => ({
								owner: repository.owner,
								name: repository.name,
								private: repository.private,
								owner_type: repository.ownerType,
								paid_plan: repository.paidPlan,
							})),
						};
					} catch (error) {
						throw new ApiError(
							`GitHub repositories could not be listed: ${errorMessage(error)}`,
							"GITHUB_REPOSITORIES_UNAVAILABLE",
							502,
						);
					}
				},
			),
		}),

		validateBenefit: async (input) => {
			if (input.type !== BenefitType.GITHUB_REPOSITORY) return;
			const owner = String(input.properties.owner ?? "");
			const repository = String(input.properties.repository ?? "");

			let found: GithubRepository;
			try {
				found = await getCredentials().checkRepository({
					owner,
					repo: repository,
				});
			} catch (error) {
				if (
					isSenlyPluginError(error) &&
					error.code === "GITHUB_REPOSITORY_UNAVAILABLE"
				) {
					throw new ApiError(
						`Choose a repository the GitHub credential administers; ${owner}/${repository} is not available to it.`,
						"BENEFIT_INVALID_PROPERTIES",
						422,
					);
				}
				throw error;
			}

			// GitHub gives collaborators on personal repositories write access whatever permission is requested.
			if (found.ownerType === "User") {
				throw new ApiError(
					`Choose a repository owned by an organization; ${owner}/${repository} belongs to a personal account.`,
					"BENEFIT_INVALID_PROPERTIES",
					422,
				);
			}
		},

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
						...DELIVER_JOB_OPTIONS,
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
			 * Idempotent: DELIVERED is a no-op unless its invitation expired unaccepted, an unlinked customer stays PENDING,
			 * and API errors record FAILED then rethrow for retry. DELIVERED means the invitation was sent; a new collaborator must still accept it.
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

					const stored = readDeliveryMetadata(fulfillment);
					const resend =
						fulfillment.status === BenefitFulfillmentStatus.DELIVERED;
					if (resend && !invitationExpired(stored, realClock.now().getTime())) {
						return;
					}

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

					const properties = (benefit.properties ?? {}) as Record<
						string,
						unknown
					>;
					// A resend targets the repository the original invitation was for.
					const owner =
						resend && stored
							? stored.owner
							: (properties.owner as string | undefined);
					const repository =
						resend && stored
							? stored.repository
							: (properties.repository as string | undefined);
					const permission =
						resend && stored
							? (stored.permission ?? undefined)
							: (properties.permission as string | undefined);

					let delivered: DeliveryMetadata | null = null;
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

						const token = await getCredentials().tokenFor({
							owner,
							repo: repository,
						});

						// GitHub refuses a new invitation while an expired one for the same user still exists.
						const invitations = await client.listInvitations({
							owner,
							repo: repository,
							token,
						});
						const expired = invitations.filter(
							(invitation) =>
								invitation.expired && sameLogin(invitation.login, username),
						);
						for (const invitation of expired) {
							await client.deleteInvitation({
								owner,
								repo: repository,
								invitationId: invitation.id,
								token,
							});
						}
						// A live invitation is still waiting for the customer; anything else is invited again.
						if (
							resend &&
							invitations.some(
								(invitation) =>
									!invitation.expired && sameLogin(invitation.login, username),
							)
						) {
							return;
						}

						const result = await client.addCollaborator({
							owner,
							repo: repository,
							username,
							permission,
							token,
						});

						// A 204 after Senly's own invitation was accepted is not preexisting access.
						const invitedBySenly =
							stored !== null &&
							!stored.preexisting &&
							stored.owner === owner &&
							stored.repository === repository &&
							sameLogin(stored.login, username);
						delivered = {
							owner,
							repository,
							permission: permission ?? null,
							login: username,
							invited: result.invited,
							invitation_id: result.invitationId,
							invited_at: result.invited ? realClock.now().toISOString() : null,
							preexisting: !result.invited && !invitedBySenly,
						};
						if (resend) {
							await recordFulfillmentTransition(jobCtx, {
								customerId: grant.customer_id,
								fulfillmentId: fulfillment.id,
								from: [BenefitFulfillmentStatus.DELIVERED],
								patch: {
									status: BenefitFulfillmentStatus.DELIVERED,
									metadata: delivered,
								},
							});
							return;
						}

						// `status` is a string union matching the enum, and DELIVERED is handled above.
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
								metadata: delivered,
							},
							event: { kind: "delivered" },
						});
					} catch (error) {
						// A failed resend leaves the DELIVERED row as it is; BullMQ retries the job.
						if (resend) throw error;
						const message = errorMessage(error);
						// One attempt and one failed event per job run: a BullMQ retry of a FAILED row only refreshes the error.
						const firstFailure =
							fulfillment.status === BenefitFulfillmentStatus.PENDING;
						try {
							await recordFulfillmentTransition(jobCtx, {
								customerId: grant.customer_id,
								fulfillmentId: fulfillment.id,
								from: [fulfillment.status as BenefitFulfillmentStatus],
								patch: {
									status: BenefitFulfillmentStatus.FAILED,
									last_error: message,
									...(firstFailure
										? { attempts: (fulfillment.attempts ?? 0) + 1 }
										: {}),
									// Keeps the invite result when only the DELIVERED write failed, so a retry's 204 is not read as preexisting access.
									...(delivered ? { metadata: delivered } : {}),
								},
								...(firstFailure
									? {
											event: {
												kind: "failed" as const,
												extra: { error: { message } },
											},
										}
									: {}),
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
					...DELIVER_JOB_OPTIONS,
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/**
			 * Cancels a pending invitation or removes the collaborator, using the repository and login recorded at delivery.
			 * Errors are rethrown for retry; each failure records `last_error` on a FAILED row the sweep no longer retries.
			 */
			revoke: defineSenlyJob<GithubJobPayload>({
				handler: async (payload, jobCtx) => {
					const fulfillment =
						await jobCtx.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
							payload.benefitGrantId,
							PROVIDER,
						);
					const stored = readDeliveryMetadata(fulfillment);
					if (stored?.preexisting) {
						jobCtx.logger.debug(
							"github revoke: access predates the benefit, leaving it",
							{ benefitGrantId: payload.benefitGrantId },
						);
						return;
					}

					let target = stored
						? {
								owner: stored.owner,
								repository: stored.repository,
								login: stored.login,
							}
						: null;
					// Rows delivered before metadata was recorded fall back to the current benefit and link.
					if (!target) {
						const link = await jobCtx.internalAdapter.findBenefitOauthLink(
							payload.customerId,
							PROVIDER,
						);
						const benefit = await jobCtx.internalAdapter.findBenefitById(
							payload.benefitId,
						);
						const properties = (benefit?.properties ?? {}) as Record<
							string,
							unknown
						>;
						const owner = properties.owner as string | undefined;
						const repository = properties.repository as string | undefined;
						const login = link?.external_username;
						if (!owner || !repository || !login) return;
						target = { owner, repository, login };
					}
					const { owner, repository, login } = target;

					try {
						const token = await getCredentials().tokenFor({
							owner,
							repo: repository,
						});
						const invitations = await client.listInvitations({
							owner,
							repo: repository,
							token,
						});
						const pending = invitations.find(
							(invitation) =>
								invitation.id === stored?.invitation_id ||
								sameLogin(invitation.login, login),
						);
						if (pending) {
							await client.deleteInvitation({
								owner,
								repo: repository,
								invitationId: pending.id,
								token,
							});
						} else {
							await client.removeCollaborator({
								owner,
								repo: repository,
								username: login,
								token,
							});
						}
					} catch (error) {
						const message = errorMessage(error);
						jobCtx.logger.warn("github revoke failed", {
							benefitGrantId: payload.benefitGrantId,
							error: message,
						});
						if (fulfillment) {
							try {
								await recordFulfillmentTransition(jobCtx, {
									customerId: payload.customerId,
									fulfillmentId: fulfillment.id,
									from: [
										BenefitFulfillmentStatus.PENDING,
										BenefitFulfillmentStatus.FAILED,
									],
									patch: {
										status: BenefitFulfillmentStatus.FAILED,
										last_error: `Revoke failed: ${message}`,
										attempts: Math.max(
											fulfillment.attempts ?? 0,
											MAX_FULFILLMENT_ATTEMPTS,
										),
									},
								});
							} catch (writeError) {
								jobCtx.logger.error(
									"github revoke: recording last_error did not commit",
									{ error: writeError },
								);
							}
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
		}),

		init: (ctx) => {
			if (!options.clientId || !options.clientSecret) {
				throw new Error("github plugin requires clientId and clientSecret.");
			}
			if (Boolean(options.token) === Boolean(options.app)) {
				throw new Error(
					"github plugin requires exactly one of `token` (a personal access token) or `app` ({ id, privateKey } of a GitHub App).",
				);
			}
			getCredentials();
			if (!ctx.options.secret) {
				ctx.logger.warn(
					"github plugin: no instance secret configured; OAuth state signing and token sealing will fail.",
				);
			}
		},
	});
};
