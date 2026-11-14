import { ApiError } from "@senly/errors";
import type { LicenseKeyEvent } from "@senly/machines/license_key/license_key.machine";
import { licenseKeyLifecycle } from "@senly/machines/license_key/license_key.transition.machine";
import { EventsEnum, LicenseKeyStatus } from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi, publicIdOpenApi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import {
	generateLicenseKey,
	LICENSE_KEY_SEGMENT_COUNT,
	maskLicenseKey,
} from "@/core/benefits/license-key";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context";
import { nowUnix, runWithClock } from "@/core/context/clock";
import type {
	LicenseKeyActivationListRequest,
	LicenseKeyListRequest,
	LicenseKeyResponse,
	LicenseKeyUpdateRequest,
	LicenseKeyValidateRequest,
	LicenseKeyValidateResponse,
} from "@/core/schemas";
import {
	licenseKeyActivationListSchema,
	licenseKeyActivationRetrieveRequestSchema,
	licenseKeyListSchema,
	licenseKeyRetrieveRequestSchema,
	licenseKeyUpdateSchema,
	licenseKeyValidateSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";
import { resolveCustomerClock } from "../customer-clock";

const validationFailure = (
	code: NonNullable<LicenseKeyValidateResponse["code"]>,
): LicenseKeyValidateResponse => ({
	object: "license_key_validation",
	valid: false,
	code,
	license_key: null,
	activation: null,
});

export const validateLicenseKey = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/validate",
		{
			method: "POST",
			operationId: "validateLicenseKey",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.validate],
			body: licenseKeyValidateSchema,
			metadata: {
				public: true,
				$Infer: { body: {} as LicenseKeyValidateRequest },
				openapi: openapi({
					summary: "Validate a license key",
					tags: ["License Keys"],
					description:
						"Validate a license key. Returns a structured result (never the " +
						"full key). Invalid/revoked/disabled/expired keys return " +
						"valid=false with a code. Optionally records an activation.",
					responses: {
						"200": {
							description: "Validation result",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"409": {
							description: "Activation limit reached",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LICENSE_KEY_ACTIVATION_LIMIT",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { key, activation_label, increment_usage } = ctx.body;

			const found = await ctx.context.internalAdapter.findLicenseKeyByKey(key);
			if (!found) {
				return ctx.json(validationFailure("LICENSE_KEY_INVALID"), {
					status: 200,
				});
			}

			const clock = await resolveCustomerClock(
				ctx.context.internalAdapter,
				found.customer_id,
			);
			const result = await runWithClock(clock, () =>
				runWithTransaction(
					ctx.context.adapter,
					async (): Promise<LicenseKeyValidateResponse> => {
						const license =
							(await ctx.context.internalAdapter.lockLicenseKey(found.id)) ??
							found;
						if (license.status === LicenseKeyStatus.REVOKED) {
							return validationFailure("LICENSE_KEY_REVOKED");
						}
						if (license.status === LicenseKeyStatus.DISABLED) {
							return validationFailure("LICENSE_KEY_DISABLED");
						}
						if (
							license.expires_at !== null &&
							license.expires_at <= nowUnix()
						) {
							return validationFailure("LICENSE_KEY_EXPIRED");
						}

						if (
							license.limit_usage !== null &&
							license.usage + increment_usage > license.limit_usage
						) {
							return validationFailure("LICENSE_KEY_USAGE_LIMIT");
						}

						let current = license;

						if (increment_usage > 0) {
							const bumped =
								await ctx.context.internalAdapter.incrementLicenseKeyUsage(
									license.id,
									increment_usage,
								);
							if (!bumped) {
								return validationFailure("LICENSE_KEY_USAGE_LIMIT");
							}
							current = bumped;
						}

						const updated =
							await ctx.context.internalAdapter.recordLicenseKeyValidation(
								current.id,
							);
						current = updated ?? current;

						let activation: LicenseKeyValidateResponse["activation"] = null;
						if (activation_label) {
							const existing =
								await ctx.context.internalAdapter.findLicenseKeyActivationByLabel(
									license.id,
									activation_label,
								);
							if (existing) {
								activation = existing;
							} else {
								if (current.limit_activations !== null) {
									const count =
										await ctx.context.internalAdapter.countLicenseKeyActivations(
											license.id,
										);
									if (count >= current.limit_activations) {
										throw new ApiError(
											`License key ${license.id} has reached its activation limit of ${current.limit_activations}`,
											"LICENSE_KEY_ACTIVATION_LIMIT",
											409,
										);
									}
								}
								activation =
									await ctx.context.internalAdapter.createLicenseKeyActivation({
										license_key_id: license.id,
										label: activation_label,
									});
							}
						}

						return {
							object: "license_key_validation",
							valid: true,
							code: "VALID",
							license_key: {
								id: current.id,
								display_key: current.display_key,
								status: current.status,
								usage: current.usage,
								limit_usage: current.limit_usage,
								limit_activations: current.limit_activations,
								expires_at: current.expires_at,
							},
							activation,
						};
					},
				),
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const retrieveLicenseKey = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/:id",
		{
			method: "GET",
			operationId: "retrieveLicenseKey",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: licenseKeyRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a license key",
					tags: ["License Keys"],
					description: "Retrieve a license key by its ID (management).",
					responses: {
						"200": {
							description: "License key retrieved",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "License key not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LICENSE_KEY_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const license = await ctx.context.internalAdapter.findLicenseKeyById(id);
			if (!license) {
				throw new ApiError(
					`License key ${id} not found`,
					"LICENSE_KEY_NOT_FOUND",
					404,
				);
			}
			return ctx.json(license, { status: 200 });
		},
	);

export const listLicenseKeys = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys",
		{
			method: "GET",
			operationId: "listLicenseKeys",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: licenseKeyListSchema,
			metadata: {
				$Infer: { query: {} as LicenseKeyListRequest },
				openapi: openapi({
					summary: "List license keys",
					tags: ["License Keys"],
					description:
						"List license keys, optionally filtered by customer/status.",
					responses: {
						"200": {
							description: "License keys retrieved",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { customer_id, status, limit, starting_after, ending_before } =
				ctx.query;
			const result = await ctx.context.internalAdapter.listLicenseKeys(
				limit,
				starting_after,
				ending_before,
				{ customer_id, status: status as LicenseKeyStatus | undefined },
			);
			return ctx.json(result, { status: 200 });
		},
	);

const statusChangeEvents = {
	[LicenseKeyStatus.GRANTED]: { type: "ENABLE" },
	[LicenseKeyStatus.DISABLED]: { type: "DISABLE" },
	[LicenseKeyStatus.REVOKED]: { type: "REVOKE" },
} satisfies Record<LicenseKeyStatus, LicenseKeyEvent>;

class UnchangedLicenseKey extends Error {}

const licenseKeyPrefix = (key: string): string | undefined => {
	const segments = key.split("-");
	return segments.length > LICENSE_KEY_SEGMENT_COUNT
		? segments.slice(0, -LICENSE_KEY_SEGMENT_COUNT).join("-")
		: undefined;
};

export const updateLicenseKey = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/:id",
		{
			method: "PATCH",
			operationId: "updateLicenseKey",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: licenseKeyRetrieveRequestSchema,
			body: licenseKeyUpdateSchema,
			metadata: {
				$Infer: { body: {} as LicenseKeyUpdateRequest },
				openapi: openapi({
					summary: "Update a license key",
					tags: ["License Keys"],
					description:
						"Update a license key (merchant management). Change status " +
						"(disable/enable/revoke) and/or limits and expiry. Revoked keys " +
						"are immutable.",
					responses: {
						"200": {
							description: "License key updated",
							headers: { ...commonHeaders },
						},
						"400": {
							description:
								"Invalid request body, or an illegal status transition",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"LICENSE_KEY_INVALID_STATUS_TRANSITION",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "License key not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"LICENSE_KEY_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "License key revoked (immutable)",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LICENSE_KEY_REVOKED_IMMUTABLE",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const { status, limit_activations, limit_usage, expires_at } = ctx.body;
			const { internalAdapter } = ctx.context;

			const found = await internalAdapter.findLicenseKeyById(id);
			if (!found) {
				throw new ApiError(
					`License key ${id} not found`,
					"LICENSE_KEY_NOT_FOUND",
					404,
				);
			}

			try {
				const result = await runWithTransaction(
					ctx.context.adapter,
					async () => {
						await emitCustomerStateChanged(ctx.context, found.customer_id);

						const existing = await internalAdapter.lockLicenseKey(id);
						if (!existing) {
							throw new ApiError(
								`License key ${id} not found`,
								"LICENSE_KEY_NOT_FOUND",
								404,
							);
						}

						if (existing.status === LicenseKeyStatus.REVOKED) {
							throw new ApiError(
								`License key ${id} is revoked and can no longer be modified`,
								"LICENSE_KEY_REVOKED_IMMUTABLE",
								409,
							);
						}

						let current = existing;
						const previous: Partial<Omit<LicenseKeyResponse, "key">> = {};

						if (status !== undefined && status !== existing.status) {
							const from = existing.status as LicenseKeyStatus;
							const to = licenseKeyLifecycle.transition(
								from,
								statusChangeEvents[status as LicenseKeyStatus],
							);
							const moved =
								await internalAdapter.updateLicenseKeyStatusIfCurrent(
									id,
									[from],
									to,
								);
							if (!moved) {
								throw new ApiError(
									`License key ${id} not found`,
									"LICENSE_KEY_NOT_FOUND",
									404,
								);
							}
							previous.status = existing.status;
							current = moved;
						}

						const limits: Parameters<
							typeof internalAdapter.updateLicenseKey
						>[1] = {};
						if (
							limit_activations !== undefined &&
							limit_activations !== existing.limit_activations
						) {
							limits.limit_activations = limit_activations;
							previous.limit_activations = existing.limit_activations;
						}
						if (
							limit_usage !== undefined &&
							limit_usage !== existing.limit_usage
						) {
							limits.limit_usage = limit_usage;
							previous.limit_usage = existing.limit_usage;
						}
						if (
							expires_at !== undefined &&
							expires_at !== existing.expires_at
						) {
							limits.expires_at = expires_at;
							previous.expires_at = existing.expires_at;
						}
						if (Object.keys(limits).length > 0) {
							const updated = await internalAdapter.updateLicenseKey(
								id,
								limits,
							);
							if (!updated) {
								throw new ApiError(
									`License key ${id} not found`,
									"LICENSE_KEY_NOT_FOUND",
									404,
								);
							}
							current = updated;
						}

						if (Object.keys(previous).length === 0) {
							throw new UnchangedLicenseKey();
						}

						const { key: _key, ...licenseKey } = current;
						await internalAdapter.createEvent({
							type: EventsEnum.LICENSE_KEY_UPDATED,
							data: { license_key: licenseKey, previous_attributes: previous },
							object_type: "license_key",
							object_id: current.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.LICENSE_KEY_UPDATED,
								current.id,
							),
						});
						return current;
					},
				);
				return ctx.json(result, { status: 200 });
			} catch (error) {
				if (error instanceof UnchangedLicenseKey) {
					const unchanged = await internalAdapter.findLicenseKeyById(id);
					return ctx.json(unchanged ?? found, { status: 200 });
				}
				throw error;
			}
		},
	);

export const reissueLicenseKey = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/:id/reissue",
		{
			method: "POST",
			operationId: "reissueLicenseKey",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: licenseKeyRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Reissue a license key",
					tags: ["License Keys"],
					description:
						"Revoke a license key and issue a new key on the same benefit " +
						"grant with the same activation limit, usage limit, expiry and " +
						"metadata. Returns the new key. Revoked keys cannot be reissued.",
					responses: {
						"201": {
							description: "New license key issued",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "License key not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LICENSE_KEY_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "License key revoked (immutable)",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LICENSE_KEY_REVOKED_IMMUTABLE",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const { internalAdapter } = ctx.context;

			const found = await internalAdapter.findLicenseKeyById(id);
			if (!found) {
				throw new ApiError(
					`License key ${id} not found`,
					"LICENSE_KEY_NOT_FOUND",
					404,
				);
			}

			const issued = await runWithTransaction(ctx.context.adapter, async () => {
				await emitCustomerStateChanged(ctx.context, found.customer_id);

				const existing = await internalAdapter.lockLicenseKey(id);
				if (!existing) {
					throw new ApiError(
						`License key ${id} not found`,
						"LICENSE_KEY_NOT_FOUND",
						404,
					);
				}
				if (existing.status === LicenseKeyStatus.REVOKED) {
					throw new ApiError(
						`License key ${id} is revoked and can no longer be reissued`,
						"LICENSE_KEY_REVOKED_IMMUTABLE",
						409,
					);
				}

				const from = existing.status as LicenseKeyStatus;
				const to = licenseKeyLifecycle.transition(from, {
					type: "REVOKE",
				});
				const revoked = await internalAdapter.updateLicenseKeyStatusIfCurrent(
					id,
					[from],
					to,
				);
				if (!revoked) {
					throw new ApiError(
						`License key ${id} is revoked and can no longer be reissued`,
						"LICENSE_KEY_REVOKED_IMMUTABLE",
						409,
					);
				}

				const key = generateLicenseKey(licenseKeyPrefix(existing.key));
				const replacement = await internalAdapter.createLicenseKey({
					benefit_grant_id: existing.benefit_grant_id,
					customer_id: existing.customer_id,
					key,
					display_key: maskLicenseKey(key),
					limit_activations: existing.limit_activations,
					limit_usage: existing.limit_usage,
					expires_at:
						existing.expires_at === null
							? null
							: new Date(existing.expires_at * 1000),
					metadata: existing.metadata,
				});

				const { key: _key, ...licenseKey } = revoked;
				await internalAdapter.createEvent({
					type: EventsEnum.LICENSE_KEY_UPDATED,
					data: {
						license_key: licenseKey,
						previous_attributes: { status: existing.status },
					},
					object_type: "license_key",
					object_id: revoked.id,
					api_version: ctx.context.version,
					request_id: ctx.context.requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.LICENSE_KEY_UPDATED,
						revoked.id,
					),
				});
				return replacement;
			});
			return ctx.json(issued, { status: 201 });
		},
	);

export const listLicenseKeyActivations = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/:id/activations",
		{
			method: "GET",
			operationId: "listLicenseKeyActivations",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: licenseKeyRetrieveRequestSchema,
			query: licenseKeyActivationListSchema,
			metadata: {
				$Infer: { query: {} as LicenseKeyActivationListRequest },
				openapi: openapi({
					summary: "List license key activations",
					tags: ["License Keys"],
					description:
						"List a license key's active (non-deactivated) activations, newest first.",
					parameters: [
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
							},
							description: "Number of activations to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("lka"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("lka"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Activations retrieved",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter or query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "License key not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LICENSE_KEY_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const license = await ctx.context.internalAdapter.findLicenseKeyById(id);
			if (!license) {
				throw new ApiError(
					`License key ${id} not found`,
					"LICENSE_KEY_NOT_FOUND",
					404,
				);
			}
			const { limit, starting_after, ending_before } = ctx.query;
			const result =
				await ctx.context.internalAdapter.listLicenseKeyActivations(
					id,
					limit,
					starting_after,
					ending_before,
				);
			return ctx.json(result, { status: 200 });
		},
	);

export const deactivateLicenseKeyActivation = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/:id/activations/:activationId",
		{
			method: "DELETE",
			operationId: "deactivateLicenseKeyActivation",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: licenseKeyActivationRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Deactivate a license key activation",
					tags: ["License Keys"],
					description:
						"Deactivate (soft-delete) an activation, freeing an activation " +
						"slot for the license key.",
					responses: {
						"200": {
							description: "Activation deactivated",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "License key or activation not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LICENSE_KEY_ACTIVATION_NOT_FOUND",
										"LICENSE_KEY_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id, activationId } = ctx.params;
			const license = await ctx.context.internalAdapter.findLicenseKeyById(id);
			if (!license) {
				throw new ApiError(
					`License key ${id} not found`,
					"LICENSE_KEY_NOT_FOUND",
					404,
				);
			}
			const deactivated =
				await ctx.context.internalAdapter.deleteLicenseKeyActivation(
					id,
					activationId,
				);
			if (!deactivated) {
				throw new ApiError(
					`Activation ${activationId} not found for license key ${id}`,
					"LICENSE_KEY_ACTIVATION_NOT_FOUND",
					404,
				);
			}
			return ctx.json(
				{
					id: activationId,
					object: "license_key_activation" as const,
					deleted: true,
				},
				{ status: 200 },
			);
		},
	);
