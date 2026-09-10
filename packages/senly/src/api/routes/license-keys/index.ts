import { ApiError } from "@senly/errors";
import { LicenseKeyStatus } from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import type {
	LicenseKeyListRequest,
	LicenseKeyUpdateRequest,
	LicenseKeyValidateRequest,
	LicenseKeyValidateResponse,
} from "@/core/schemas";
import {
	licenseKeyListSchema,
	licenseKeyUpdateSchema,
	licenseKeyValidateSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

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
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			body: licenseKeyValidateSchema,
			metadata: {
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
						"409": {
							description: "Activation limit reached",
							headers: { ...commonHeaders },
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { key, activation_label, increment_usage } = ctx.body;

			const license =
				await ctx.context.internalAdapter.findLicenseKeyByKey(key);
			if (!license) {
				return ctx.json(validationFailure("LICENSE_KEY_INVALID"), {
					status: 200,
				});
			}
			if (license.status === LicenseKeyStatus.REVOKED) {
				return ctx.json(validationFailure("LICENSE_KEY_REVOKED"), {
					status: 200,
				});
			}
			if (license.status === LicenseKeyStatus.DISABLED) {
				return ctx.json(validationFailure("LICENSE_KEY_DISABLED"), {
					status: 200,
				});
			}
			if (
				license.expires_at !== null &&
				license.expires_at * 1000 <= Date.now()
			) {
				return ctx.json(validationFailure("LICENSE_KEY_EXPIRED"), {
					status: 200,
				});
			}

			// Usage enforcement. Reject up-front when the pre-read usage already
			// exceeds the limit, then consume atomically. `incrementLicenseKeyUsage`
			// returns null when the limit is hit or a concurrent bump wins the race;
			// both are the same soft failure (200, valid=false).
			if (
				license.limit_usage !== null &&
				license.usage + increment_usage > license.limit_usage
			) {
				return ctx.json(validationFailure("LICENSE_KEY_USAGE_LIMIT"), {
					status: 200,
				});
			}

			let current = license;

			// Consume usage FIRST. A request the usage limit rejects must not count as
			// a validation, so `recordLicenseKeyValidation` runs only after the bump is
			// accepted (below). `incrementLicenseKeyUsage` returns null on limit-hit or
			// a lost race — both are the same soft failure.
			if (increment_usage > 0) {
				const bumped =
					await ctx.context.internalAdapter.incrementLicenseKeyUsage(
						license.id,
						increment_usage,
					);
				if (!bumped) {
					return ctx.json(validationFailure("LICENSE_KEY_USAGE_LIMIT"), {
						status: 200,
					});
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

			const result: LicenseKeyValidateResponse = {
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

// Legal status moves (REVOKED is terminal — no transitions out of it):
//   GRANTED  -> DISABLED (disable)
//   DISABLED -> GRANTED  (enable)
//   GRANTED | DISABLED -> REVOKED (revoke)
const statusTransitionSources: Record<LicenseKeyStatus, LicenseKeyStatus[]> = {
	[LicenseKeyStatus.DISABLED]: [LicenseKeyStatus.GRANTED],
	[LicenseKeyStatus.GRANTED]: [LicenseKeyStatus.DISABLED],
	[LicenseKeyStatus.REVOKED]: [
		LicenseKeyStatus.GRANTED,
		LicenseKeyStatus.DISABLED,
	],
};

export const updateLicenseKey = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/:id",
		{
			method: "PATCH",
			operationId: "updateLicenseKey",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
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
							description: "Illegal status transition",
							headers: { ...commonHeaders },
						},
						"404": {
							description: "License key not found",
							headers: { ...commonHeaders },
						},
						"409": {
							description: "License key revoked (immutable) or lost race",
							headers: { ...commonHeaders },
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
			const { status, limit_activations, limit_usage, expires_at } = ctx.body;

			const existing = await ctx.context.internalAdapter.findLicenseKeyById(id);
			if (!existing) {
				throw new ApiError(
					`License key ${id} not found`,
					"LICENSE_KEY_NOT_FOUND",
					404,
				);
			}

			// Revoked is terminal: no further changes of any kind.
			if (existing.status === LicenseKeyStatus.REVOKED) {
				throw new ApiError(
					`License key ${id} is revoked and can no longer be modified`,
					"LICENSE_KEY_REVOKED_IMMUTABLE",
					409,
				);
			}

			let current = existing;

			if (status !== undefined && status !== existing.status) {
				const sources = statusTransitionSources[status as LicenseKeyStatus];
				if (!sources.includes(existing.status as LicenseKeyStatus)) {
					throw new ApiError(
						`Cannot change license key status from ${existing.status} to ${status}`,
						"LICENSE_KEY_INVALID_STATUS_TRANSITION",
						400,
					);
				}
				const moved =
					await ctx.context.internalAdapter.updateLicenseKeyStatusIfCurrent(
						id,
						[existing.status as LicenseKeyStatus],
						status as LicenseKeyStatus,
					);
				if (!moved) {
					// Lost race: another writer changed the status concurrently.
					throw new ApiError(
						`License key ${id} was modified concurrently; retry`,
						"LICENSE_KEY_STATUS_CONFLICT",
						409,
					);
				}
				current = moved;
			}

			if (
				limit_activations !== undefined ||
				limit_usage !== undefined ||
				expires_at !== undefined
			) {
				const updated = await ctx.context.internalAdapter.updateLicenseKey(id, {
					...(limit_activations !== undefined && { limit_activations }),
					...(limit_usage !== undefined && { limit_usage }),
					...(expires_at !== undefined && { expires_at }),
				});
				if (!updated) {
					throw new ApiError(
						`License key ${id} not found`,
						"LICENSE_KEY_NOT_FOUND",
						404,
					);
				}
				current = updated;
			}

			return ctx.json(current, { status: 200 });
		},
	);

export const listLicenseKeyActivations = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/license_keys/:id/activations",
		{
			method: "GET",
			operationId: "listLicenseKeyActivations",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				openapi: openapi({
					summary: "List license key activations",
					tags: ["License Keys"],
					description:
						"List a license key's active (non-deactivated) activations.",
					responses: {
						"200": {
							description: "Activations retrieved",
							headers: { ...commonHeaders },
						},
						"404": {
							description: "License key not found",
							headers: { ...commonHeaders },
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
			const result =
				await ctx.context.internalAdapter.listLicenseKeyActivations(id);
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
						"404": {
							description: "License key or activation not found",
							headers: { ...commonHeaders },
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
			// Ensure the activation belongs to this key before deactivating so an
			// activation id from another key cannot be soft-deleted through it.
			const { data: activations } =
				await ctx.context.internalAdapter.listLicenseKeyActivations(id);
			const owned = activations.some((a) => a.id === activationId);
			const deactivated = owned
				? await ctx.context.internalAdapter.deleteLicenseKeyActivation(
						activationId,
					)
				: false;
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
