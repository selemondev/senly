import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor } from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { usageAlertChannels } from "@/core/plugins/usage-alerts";
import type {
	UsageAlertChannel,
	UsageAlertCreateRequest,
	UsageAlertListRequest,
	UsageAlertUpdateRequest,
} from "@/core/schemas";
import {
	usageAlertCreateSchema,
	usageAlertListSchema,
	usageAlertRetrieveSchema,
	usageAlertUpdateSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const use = (rateLimiter: RateLimiters, limiter: keyof RateLimiters) => [
	versionMiddleware,
	requestIdMiddleware,
	rateLimiter[limiter],
];

const responses = (description: string, status = "200") => ({
	[status]: { description, headers: { ...commonHeaders } },
});

const alertNotFound = (id: string) =>
	new ApiError(`Usage alert ${id} not found`, "USAGE_ALERT_NOT_FOUND", 404);

const checkChannels = (
	channels: readonly UsageAlertChannel[] | undefined,
	ctx: PaymentContext,
) => {
	if (!channels?.length) return;
	const available = new Set(usageAlertChannels(ctx.plugins).keys());
	available.add("email");
	if (ctx.options.sms) available.add("sms");
	const unknown = channels.find((id) => !available.has(id));
	if (unknown === undefined) return;
	const message =
		unknown === "sms"
			? "Configure an SMS sender before selecting the sms channel."
			: `Configure a usage alert plugin and queue before selecting the ${unknown} channel.`;
	throw new ApiError(message, "VALIDATION_ERROR", 400, {
		param: "channels",
		location: "body",
		errors: [{ param: "channels", location: "body", message }],
	});
};

export const createUsageAlert = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_alerts",
		{
			method: "POST",
			operationId: "createUsageAlert",
			use: use(r, "create"),
			body: usageAlertCreateSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as UsageAlertCreateRequest },
				openapi: openapi({
					summary: "Create a usage alert",
					tags: ["Usage alerts"],
					description:
						"Create usage thresholds for one customer and meter, or for one subscription item. " +
						"A threshold is a percentage of limit or a number of units, and fires " +
						"meter.threshold_reached once per period. With stop_at_limit, a meter event or usage " +
						"record that takes period usage past limit is refused (409 USAGE_LIMIT_REACHED). " +
						"Usage equal to the limit is accepted and reported as blocked; the next unit is refused. " +
						"An alert with stop_at_limit and no 100% percent threshold also fires a 100% threshold.",
					responses: {
						...responses("Usage alert created", "201"),
						"400": errorResponseOpenApi(400, "Invalid request body", [
							"USAGE_ALERT_ITEM_NOT_METERED",
							"VALIDATION_ERROR",
						]),
						"404": errorResponseOpenApi(
							404,
							"Customer, meter or subscription item not found",
							[
								"CUSTOMER_NOT_FOUND",
								"METER_NOT_FOUND",
								"SUBSCRIPTION_ITEM_NOT_FOUND",
							],
						),
					},
				}),
			},
		},
		async (ctx) => {
			checkChannels(ctx.body.channels, ctx.context);
			const alert = await runWithTransaction(ctx.context.adapter, async () => {
				const created = await ctx.context.internalAdapter.createUsageAlert(
					ctx.body,
				);
				await ctx.context.internalAdapter.createAuditLog({
					action: AuditAction.CREATE,
					actor_type: AuditActor.API,
					object_type: "usage_alert",
					object_id: created.id,
					changes: { after: created },
					api_version: ctx.context.version,
					metadata: { request_id: ctx.context.requestId ?? null },
				});
				return created;
			});
			return ctx.json(alert, { status: 201 });
		},
	);

export const retrieveUsageAlert = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_alerts/:id",
		{
			method: "GET",
			operationId: "retrieveUsageAlert",
			use: use(r, "read"),
			params: usageAlertRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a usage alert",
					tags: ["Usage alerts"],
					description: "Retrieve a usage alert.",
					responses: {
						...responses("Usage alert retrieved"),
						"404": errorResponseOpenApi(404, "Usage alert not found", [
							"USAGE_ALERT_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const alert = await ctx.context.internalAdapter.findUsageAlertById(
				ctx.params.id,
			);
			if (!alert) throw alertNotFound(ctx.params.id);
			return ctx.json(alert);
		},
	);

export const updateUsageAlert = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_alerts/:id",
		{
			method: "PUT",
			operationId: "updateUsageAlert",
			use: use(r, "update"),
			params: usageAlertRetrieveSchema,
			body: usageAlertUpdateSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as UsageAlertUpdateRequest },
				openapi: openapi({
					summary: "Update a usage alert",
					tags: ["Usage alerts"],
					description:
						"Change the limit, thresholds, channels, stop_at_limit and metadata of a usage alert. " +
						"Fields left out keep their value, and the result must pass the checks of creation. " +
						"A threshold that fired in the period does not fire again after a change that keeps its units.",
					responses: {
						...responses("Usage alert updated"),
						"400": errorResponseOpenApi(400, "Invalid request body", [
							"VALIDATION_ERROR",
						]),
						"404": errorResponseOpenApi(404, "Usage alert not found", [
							"USAGE_ALERT_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const { internalAdapter } = ctx.context;
			checkChannels(ctx.body.channels, ctx.context);
			const updated = await runWithTransaction(
				ctx.context.adapter,
				async () => {
					const existing = await internalAdapter.findUsageAlertById(
						ctx.params.id,
					);
					if (!existing) throw alertNotFound(ctx.params.id);
					const result = await internalAdapter.updateUsageAlert(
						existing.id,
						ctx.body,
					);
					if (!result) throw alertNotFound(ctx.params.id);
					await internalAdapter.createAuditLog({
						action: AuditAction.UPDATE,
						actor_type: AuditActor.API,
						object_type: "usage_alert",
						object_id: existing.id,
						changes: { before: existing, after: result },
						api_version: ctx.context.version,
						metadata: { request_id: ctx.context.requestId ?? null },
					});
					if (
						(existing.stop_at_limit || result.stop_at_limit) &&
						(existing.stop_at_limit !== result.stop_at_limit ||
							existing.limit !== result.limit)
					) {
						await emitCustomerStateChanged(
							{
								internalAdapter,
								version: ctx.context.version,
								requestId: ctx.context.requestId,
							},
							stripPrefix(existing.customer_id),
						);
					}
					return result;
				},
			);
			return ctx.json(updated);
		},
	);

export const listUsageAlerts = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_alerts",
		{
			method: "GET",
			operationId: "listUsageAlerts",
			use: use(r, "read"),
			query: usageAlertListSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as UsageAlertListRequest },
				openapi: openapi({
					summary: "List usage alerts",
					tags: ["Usage alerts"],
					description:
						"List usage alerts, filtered by customer, meter or subscription item.",
					responses: {
						...responses("Usage alerts listed"),
					},
				}),
			},
		},
		async (ctx) => {
			const {
				limit,
				starting_after,
				ending_before,
				customer_id,
				meter_id,
				subscription_item_id,
			} = ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.listUsageAlerts(
					limit,
					starting_after,
					ending_before,
					{ customer_id, meter_id, subscription_item_id },
				),
			);
		},
	);

export const deleteUsageAlert = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_alerts/:id",
		{
			method: "DELETE",
			operationId: "deleteUsageAlert",
			use: use(r, "delete"),
			params: usageAlertRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Delete a usage alert",
					tags: ["Usage alerts"],
					description:
						"Delete a usage alert. A meter or item it blocked accepts usage again.",
					responses: {
						...responses("Usage alert deleted"),
						"404": errorResponseOpenApi(404, "Usage alert not found", [
							"USAGE_ALERT_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const { internalAdapter } = ctx.context;
			const deleted = await runWithTransaction(
				ctx.context.adapter,
				async () => {
					const existing = await internalAdapter.findUsageAlertById(
						ctx.params.id,
					);
					if (!existing) throw alertNotFound(ctx.params.id);
					const result = await internalAdapter.deleteUsageAlert(existing.id);
					if (!result) throw alertNotFound(ctx.params.id);
					await internalAdapter.createAuditLog({
						action: AuditAction.DELETE,
						actor_type: AuditActor.API,
						object_type: "usage_alert",
						object_id: existing.id,
						changes: { before: existing },
						api_version: ctx.context.version,
						metadata: { request_id: ctx.context.requestId ?? null },
					});
					if (existing.stop_at_limit) {
						await emitCustomerStateChanged(
							{
								internalAdapter,
								version: ctx.context.version,
								requestId: ctx.context.requestId,
							},
							stripPrefix(existing.customer_id),
						);
					}
					return result;
				},
			);
			return ctx.json(deleted);
		},
	);
