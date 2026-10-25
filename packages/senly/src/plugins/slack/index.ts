// Delivery runs in BullMQ jobs so a flaky Slack API can retry without touching billing.

import { transitionBenefitFulfillment } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
} from "@senly/shared";

import { recordFulfillmentTransition } from "@/core/benefits/fulfillment-events";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";
import { benefitDeliveryJobId } from "@/core/plugins/job-ids";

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

		// No endpoints: delivery is email-driven, so there is no OAuth surface.

		hooks: {
			onBenefitGranted: async (event, ctx) => {
				if (event.benefitType !== BenefitType.SLACK_CONNECT) return;

				// A re-grant of the same benefit reuses the existing fulfillment row.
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
			/** Idempotent: DELIVERED is a no-op, a missing email fails permanently without a rethrow, and Slack errors rethrow so BullMQ retries. */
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

					const grant = await jobCtx.internalAdapter.findBenefitGrantById(
						payload.benefitGrantId,
					);
					if (grant?.status !== BenefitGrantStatus.GRANTED) return;

					const customer = await jobCtx.internalAdapter.findCustomerById(
						payload.customerId,
					);

					// A retry can't add an email, so record FAILED and return instead of rethrowing.
					if (!customer?.email) {
						jobCtx.logger.warn(
							"slack deliver: customer has no email, marking FAILED",
							{ customerId: payload.customerId },
						);
						// A failed write leaves the fulfillment PENDING and rethrows, so BullMQ retries the write.
						await recordFulfillmentTransition(jobCtx, {
							customerId: grant.customer_id,
							fulfillmentId: fulfillment.id,
							from: [BenefitFulfillmentStatus.PENDING],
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
								external_ref: inviteId,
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
								"slack deliver: recording FAILED did not commit",
								{ error: writeError },
							);
						}
						// Rethrow so BullMQ retries the transient case with backoff.
						throw error;
					}
				},
				options: {
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
					// Drop terminal jobs: BullMQ would dedupe the sweep's re-enqueued jobId against a retained one; the CAS prevents double delivery.
					removeOnComplete: true,
					removeOnFail: true,
				},
			}),

			/** Only logs that manual removal may be needed: Slack Connect invites can't be rescinded through the Web API. Never throws. */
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
