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
	MAX_FULFILLMENT_ATTEMPTS,
	FIRST_FAILURE_FULFILLMENT_STATUSES,
	recordFulfillmentTransition,
} from "@/core/benefits/fulfillment-events";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";
import { benefitDeliveryJobId } from "@/core/plugins/job-ids";
import { resolveUsageAlertRecipient } from "@/core/plugins/usage-alert-retry";

import { createSlackClient, slackUserId } from "./client";
import type { SlackJobPayload, SlackPluginOptions } from "./types";

export { createSlackClient } from "./client";
export { slackErrors } from "./errors";
export type {
	InviteToChannelResult,
	SlackClient,
	SlackPluginOptions,
} from "./types";

const PROVIDER = "SLACK_CONNECT" as const;
const DELIVERABLE_FULFILLMENT_STATUSES = benefitFulfillmentLifecycle.sources({
	type: "DELIVER_SUCCEEDED",
});

const slackBenefitPropertiesSchema = z.object({
	channel_id: z.string().optional(),
});

export const slack = (options: SlackPluginOptions) => {
	const client = options.client ?? createSlackClient();
	const { resolveUserId } = options;
	const sendDirectMessage = client.sendDirectMessage?.bind(client);

	return defineSenlyPlugin({
		id: "slack",
		version: "1.0.0",

		usageAlert:
			resolveUserId && sendDirectMessage
				? async ({ customerId, text, idempotencyKey, signal }) => {
						const userId = slackUserId.safeParse(
							await resolveUsageAlertRecipient(signal, () =>
								resolveUserId({ customerId, signal }),
							),
						);
						if (!userId.success) return;
						signal.throwIfAborted();
						await sendDirectMessage({
							userId: userId.data,
							botToken: options.botToken,
							text,
							idempotencyKey,
							signal,
						});
					}
				: undefined,

		hooks: {
			onBenefitGranted: async (event, ctx) => {
				if (event.benefitType !== BenefitType.SLACK_CONNECT) return;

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
						jobId: benefitDeliveryJobId("slack", event.benefitGrantId),
						attempts: 5,
						backoff: { type: "exponential", delay: 5_000 },
					},
				);
			},
		},

		jobs: () => ({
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

					const parsedProperties = slackBenefitPropertiesSchema.safeParse(
						benefit.properties,
					);
					const channelId = parsedProperties.success
						? parsedProperties.data.channel_id
						: undefined;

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
					if (
						fulfillment.status !== BenefitFulfillmentStatus.PENDING ||
						fulfillment.metadata?.invite_unconfirmed ||
						fulfillment.attempts >= MAX_FULFILLMENT_ATTEMPTS
					)
						return;

					const grant = await jobCtx.internalAdapter.findBenefitGrantById(
						payload.benefitGrantId,
					);
					if (grant?.status !== BenefitGrantStatus.GRANTED) return;

					const customer = await jobCtx.internalAdapter.findCustomerById(
						payload.customerId,
					);

					if (!customer?.email) {
						jobCtx.logger.warn(
							"slack deliver: customer has no email, marking FAILED",
							{ customerId: payload.customerId },
						);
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
								last_error: "customer has no email",
								attempts: (fulfillment.attempts ?? 0) + 1,
							},
							event: {
								kind: "failed",
								extra: { error: { message: "customer has no email" } },
							},
						});
						return;
					}

					// Slack invitations have no idempotency key. Only the worker that
					// reserved this attempt may send it, even across queue restarts.
					const attempts = fulfillment.attempts + 1;
					const claimed =
						await jobCtx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
							fulfillment.id,
							[BenefitFulfillmentStatus.PENDING],
							{
								status: BenefitFulfillmentStatus.PENDING,
								attempts,
								metadata: {
									...fulfillment.metadata,
									invite_unconfirmed: true,
									channel_id: channelId ?? null,
								},
							},
							fulfillment.attempts,
						);
					if (!claimed) return;
					let sent = false;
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

						sent = true;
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
								external_ref: inviteId,
								metadata: { channel_id: channelId },
								last_error: null,
							},
							event: { kind: "delivered" },
						});
					} catch (error) {
						const uncertain =
							!!channelId &&
							(sent ||
								!(
									error instanceof Error &&
									"code" in error &&
									error.code === "SLACK_INVITE_FAILED"
								));
						const message =
							(uncertain
								? "Verify the invitation in Slack before retrying. "
								: "") +
							(error instanceof Error ? error.message : String(error));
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
									attempts: uncertain ? MAX_FULFILLMENT_ATTEMPTS : attempts,
									metadata: {
										...claimed.metadata,
										invite_unconfirmed: uncertain,
									},
								},
								event: { kind: "failed", extra: { error: { message } } },
							});
						} catch (writeError) {
							jobCtx.logger.error(
								"slack deliver: recording FAILED did not commit",
								{ error: writeError },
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
		}),

		init: () => {
			if (!options.botToken) {
				throw new Error("slack plugin requires a botToken.");
			}
		},
	});
};
