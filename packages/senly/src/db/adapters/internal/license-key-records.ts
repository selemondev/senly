import { LicenseKeyStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	GRANT_RESTORABLE_LICENSE_KEY_STATUSES,
	GRANT_REVOCABLE_LICENSE_KEY_STATUSES,
} from "@/core/db/adapters/internal/adapter-statuses";
import { licenseKeyActivationResponse } from "@/core/db/adapters/internal/responses/benefits";
import type {
	LicenseKeyActivationListResponse,
	LicenseKeyListResponse,
} from "@/core/schemas";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbLicenseKeyInsert } from "@/core/types/db/schema/db";

type LicenseKeysMethodKeys =
	| "createLicenseKey"
	| "findLicenseKeyById"
	| "findLicenseKeyByKey"
	| "sealLegacyLicenseKeys"
	| "lockLicenseKey"
	| "findLicenseKeysByGrant"
	| "findLicenseKeysByGrants"
	| "updateLicenseKeyStatusIfCurrent"
	| "revokeLicenseKeyForGrant"
	| "reactivateLicenseKeyRevokedByGrant"
	| "updateLicenseKey"
	| "incrementLicenseKeyUsage"
	| "recordLicenseKeyValidation"
	| "findLicenseKeyActivationByLabel"
	| "countLicenseKeyActivations"
	| "createLicenseKeyActivation"
	| "listLicenseKeyActivations"
	| "deleteLicenseKeyActivation"
	| "listLicenseKeys";

export const createLicenseKeysMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, LicenseKeysMethodKeys> => {
	const {
		count,
		create,
		cursorPage,
		findAll,
		findMany,
		findOne,
		licenseKeys,
		update,
	} = ctx;

	return {
		createLicenseKey: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("license_keys", {
				benefit_grant_id: input.benefit_grant_id,
				customer_id: input.customer_id,
				...licenseKeys.storedFields(input.key),
				display_key: input.display_key,
				status: "GRANTED",
				limit_activations: input.limit_activations ?? null,
				limit_usage: input.limit_usage ?? null,
				usage: 0,
				validations: 0,
				expires_at: input.expires_at ?? null,
				metadata: input.metadata ?? null,
				...timestamps,
			});
			return licenseKeys.toResponse(result);
		},

		findLicenseKeyById: async (licenseKeyId) => {
			const result = await findOne("license_keys", [
				{ field: "id", value: licenseKeyId },
			]);
			return result ? licenseKeys.toResponse(result) : null;
		},

		findLicenseKeyByKey: (key) => licenseKeys.findByKey(key),

		sealLegacyLicenseKeys: () => licenseKeys.sealLegacyKeys(),

		lockLicenseKey: async (licenseKeyId) => {
			const result = await update(
				"license_keys",
				[{ field: "id", value: licenseKeyId }],
				{ updated_at: realClock.now() },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		findLicenseKeysByGrant: async (benefitGrantId) => {
			const results = await findMany("license_keys", [
				{ field: "benefit_grant_id", value: benefitGrantId },
			]);
			return results.map(licenseKeys.toResponse);
		},

		findLicenseKeysByGrants: async (grantIds) => {
			if (grantIds.length === 0) return [];
			const results = await findAll("license_keys", [
				{ field: "benefit_grant_id", value: grantIds, operator: "in" },
			]);
			return results.map(licenseKeys.toResponse);
		},

		updateLicenseKeyStatusIfCurrent: async (
			licenseKeyId,
			currentStatuses,
			status,
		) => {
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				{ status },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		revokeLicenseKeyForGrant: async (licenseKeyId) => {
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{
						field: "status",
						value: GRANT_REVOCABLE_LICENSE_KEY_STATUSES,
						operator: "in",
					},
				],
				{ status: LicenseKeyStatus.REVOKED, revoked_by_grant: true },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		reactivateLicenseKeyRevokedByGrant: async (licenseKeyId) => {
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{
						field: "status",
						value: GRANT_RESTORABLE_LICENSE_KEY_STATUSES,
						operator: "in",
					},
					{ field: "revoked_by_grant", value: true },
				],
				{ status: LicenseKeyStatus.GRANTED, revoked_by_grant: false },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		updateLicenseKey: async (licenseKeyId, input) => {
			const data: Partial<DbLicenseKeyInsert> = {};
			if (input.limit_activations !== undefined)
				data.limit_activations = input.limit_activations;
			if (input.limit_usage !== undefined) data.limit_usage = input.limit_usage;
			if (input.expires_at !== undefined)
				data.expires_at =
					input.expires_at === null ? null : new Date(input.expires_at * 1000);
			if (Object.keys(data).length === 0) {
				const existing = await findOne("license_keys", [
					{ field: "id", value: licenseKeyId },
				]);
				return existing ? licenseKeys.toResponse(existing) : null;
			}
			const result = await update(
				"license_keys",
				[{ field: "id", value: licenseKeyId }],
				data,
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		incrementLicenseKeyUsage: async (licenseKeyId, amount) => {
			const current = await findOne("license_keys", [
				{ field: "id", value: licenseKeyId },
			]);
			if (!current) return null;
			if (
				current.limit_usage !== null &&
				current.usage + amount > current.limit_usage
			) {
				return null;
			}
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{ field: "usage", value: current.usage },
				],
				{ usage: current.usage + amount },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		recordLicenseKeyValidation: async (licenseKeyId) => {
			const current = await findOne("license_keys", [
				{ field: "id", value: licenseKeyId },
			]);
			if (!current) return null;
			const result = await update(
				"license_keys",
				[{ field: "id", value: licenseKeyId }],
				{
					validations: (current.validations ?? 0) + 1,
					last_validated_at: realClock.now(),
				},
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		findLicenseKeyActivationByLabel: async (licenseKeyId, label) => {
			const result = await findOne("license_key_activations", [
				{ field: "license_key_id", value: licenseKeyId },
				{ field: "label", value: label },
				{ field: "deleted", value: false },
			]);
			return result ? licenseKeyActivationResponse(result) : null;
		},

		countLicenseKeyActivations: async (licenseKeyId) => {
			return count("license_key_activations", [
				{ field: "license_key_id", value: licenseKeyId },
				{ field: "deleted", value: false },
			]);
		},

		createLicenseKeyActivation: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("license_key_activations", {
				license_key_id: input.license_key_id,
				label: input.label,
				conditions: {},
				meta: {},
				...timestamps,
			});
			return licenseKeyActivationResponse(result);
		},

		listLicenseKeyActivations: async (
			licenseKeyId,
			limit,
			starting_after,
			ending_before,
		) => {
			const { rows, hasMore } = await cursorPage(
				"license_key_activations",
				[
					{ field: "license_key_id", value: licenseKeyId },
					{ field: "deleted", value: false },
				],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return {
				object: "list" as const,
				data: rows.map(licenseKeyActivationResponse),
				has_more: hasMore,
			} satisfies AdapterList<LicenseKeyActivationListResponse>;
		},

		deleteLicenseKeyActivation: async (licenseKeyId, activationId) => {
			const result = await update(
				"license_key_activations",
				[
					{ field: "id", value: activationId },
					{ field: "license_key_id", value: licenseKeyId },
					{ field: "deleted", value: false },
				],
				{ deleted: true, deleted_at: realClock.now() },
			);
			return result !== null;
		},

		listLicenseKeys: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"license_keys",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(licenseKeys.toResponse),
				has_more: hasMore,
			} satisfies AdapterList<LicenseKeyListResponse>;
		},
	};
};
