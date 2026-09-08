/**
 * Slack Connect benefit plugin.
 *
 * The SIMPLEST integration Senly ships. When a `SLACK_CONNECT` benefit is
 * granted, the plugin invites the customer's email address (which Senly already
 * holds on the customer record) to a Slack channel via Slack Connect. Because
 * the invite target is an email, there is NO OAuth, no connect endpoint, no
 * token storage, and NO HTTP endpoints at all — only lifecycle hooks and the
 * BullMQ jobs that perform the side-effect outside any DB transaction, so a
 * flaky Slack API can be retried without touching billing correctness.
 *
 * SECURITY (owner directive): the Slack `botToken` is config — never persisted,
 * never logged. No customer secrets are stored (no OAuth link), so there is
 * nothing to seal here.
 */

import { transitionBenefitFulfillment } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import { BenefitFulfillmentStatus, BenefitType } from "@senly/shared";
import { emitBenefitFulfillmentEvent } from "@/core/benefits/fulfillment-events";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";
import { createSlackClient } from "./client";
import type { SlackJobPayload, SlackPluginOptions } from "./types";

export { createSlackClient } from "./client";
export { slackErrors } from "./errors";
export type {
	InviteToChannelResult,
	SlackClient,
	SlackPluginOptions,
} from "./types";

const PROVIDER = "SLACK_CONNECT" as const;

export const slack = (options: SlackPluginOptions) => {
	const client = options.client ?? createSlackClient();

	return defineSenlyPlugin({
		id: "slack",
		version: "1.0.0",

		// No endpoints: Slack Connect delivery is email-driven, so there is no
		// OAuth connect/callback surface to expose.

		hooks: {
			onBenefitGranted: async (event, ctx) => {
				if (event.benefitType !== BenefitType.SLACK_CONNECT) return;

				// Ensure a PENDING fulfillment exists (find-or-create). Idempotent: a
				// re-grant of the same benefit reuses the existing fulfillment row.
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
					} satisfies SlackJobPayload,
					{
						jobId: `slack-deliver:${event.benefitGrantId}`,
						attempts: 5,
						backoff: { type: "exponential", delay: 5_000 },
					},
				);
			},

			onBenefitRevoked: async (event, ctx) => {
				if (event.benefitType !== BenefitType.SLACK_CONNECT) return;

				await ctx.jobs.enqueue("revoke", {
					benefitGrantId: event.benefitGrantId,
					benefitId: event.benefitId,
					customerId: event.customerId,
				} satisfies SlackJobPayload);
			},
		},

		jobs: () => ({
			/**
			 * Deliver the Slack Connect invite. Idempotent + retry-safe: a DELIVERED
			 * fulfillment is a no-op; a customer with NO email is a PERMANENT failure
			 * (recorded FAILED, NOT rethrown — a missing email won't fix itself on
			 * retry); any Slack/API failure records FAILED and RETHROWS so BullMQ
			 * retries the transient case with backoff.
			 */
			deliver: defineSenlyJob<SlackJobPayload>({
				handler: async (payload, jobCtx) => {
					const benefit = await jobCtx.internalAdapter.findBenefitById(
						payload.benefitId,
					);
					if (!benefit) {
						jobCtx.logger.warn("slack deliver: benefit not found", {
							benefitId: payload.benefitId,
						});
						return;
					}

					const properties = (benefit.properties ?? {}) as Record<
						string,
						unknown
					>;
					const channelId = properties.channel_id as string | undefined;

					const fulfillment =
						await jobCtx.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
							payload.benefitGrantId,
							PROVIDER,
						);
					if (!fulfillment) {
						jobCtx.logger.warn("slack deliver: fulfillment missing", {
							benefitGrantId: payload.benefitGrantId,
						});
						return;
					}
					if (fulfillment.status === BenefitFulfillmentStatus.DELIVERED) return;

					const customer = await jobCtx.internalAdapter.findCustomerById(
						payload.customerId,
					);

					// Permanent failure: without an email there is nowhere to send the
					// Slack Connect invite, and a retry can't change that. Record FAILED
					// and RETURN (do NOT rethrow) so we surface it without wedging the
					// queue on hopeless retries.
					if (!customer?.email) {
						jobCtx.logger.warn(
							"slack deliver: customer has no email, marking FAILED",
							{ customerId: payload.customerId },
						);
						const failedNoEmail =
							await jobCtx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
								fulfillment.id,
								[BenefitFulfillmentStatus.PENDING],
								{
									status: BenefitFulfillmentStatus.FAILED,
									last_error: "customer has no email",
									attempts: (fulfillment.attempts ?? 0) + 1,
								},
							);
						// Emit only on a winning CAS, best-effort: a permanent no-email
						// failure is still a fulfillment.failed event for webhooks.
						if (failedNoEmail) {
							try {
								await emitBenefitFulfillmentEvent(
									jobCtx,
									failedNoEmail,
									"failed",
									{ error: { message: "customer has no email" } },
								);
							} catch {
								// best-effort: swallow so the no-op return still happens.
							}
						}
						return;
					}

					try {
						if (!channelId) {
							throw new Error(
								`Slack benefit ${benefit.id} is missing channel_id`,
							);
						}

						const { inviteId } = await client.inviteToChannel({
							channel: channelId,
							email: customer.email,
							botToken: options.botToken,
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
									external_ref: inviteId,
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
						// Rethrow so BullMQ retries the transient case with backoff.
						throw error;
					}
				},
				options: {
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
					// Remove terminal jobs so the fulfillment sweep's re-drive (which
					// re-enqueues the same stable jobId `slack-deliver:${grantId}` via the
					// grant hook) is not swallowed by a retained completed run. The
					// fulfillment CAS already prevents double-delivery.
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/**
			 * Revoke a Slack Connect invite (best-effort).
			 *
			 * LIMITATION: Slack Connect shared-channel invites are not cleanly
			 * revocable via the public Web API. Once accepted, the external user's
			 * channel membership is managed by their own workspace admin, and there is
			 * no stable `conversations.*` endpoint to rescind an outstanding invite by
			 * `invite_id`. So this job is a no-op that logs a note that manual removal
			 * (via the Slack admin UI) may be required. It NEVER throws — a revoke
			 * that can't reach Slack must not wedge the queue. If Slack later exposes a
			 * reliable rescind-by-invite endpoint, thread it through the client and
			 * call it here for the not-yet-accepted case.
			 */
			revoke: defineSenlyJob<SlackJobPayload>({
				handler: async (payload, jobCtx) => {
					jobCtx.logger.info(
						"slack revoke: Slack Connect invites are not API-revocable; manual channel removal may be required",
						{
							benefitGrantId: payload.benefitGrantId,
							customerId: payload.customerId,
						},
					);
				},
				options: { attempts: 1 },
			}),
		}),

		init: () => {
			if (!options.botToken) {
				throw new Error("slack plugin requires a botToken.");
			}
		},
	});
};
