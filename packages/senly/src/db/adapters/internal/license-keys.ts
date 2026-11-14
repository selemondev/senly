import { createHmac } from "node:crypto";

import type { AdapterOperations } from "@/core/db/hooks";
import type { LicenseKeyResponse } from "@/core/schemas";
import { deriveInstanceKey } from "@/core/security/instance-key";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type { DbLicenseKey } from "@/core/types/db/schema/db";

const LEGACY_SEAL_BATCH = 100;
const HASH_PREFIX = "lkh1_";

const hashLicenseKey = (key: string, secret: string): string =>
	`${HASH_PREFIX}${createHmac("sha256", deriveInstanceKey(secret, "license-key-lookup")).update(key).digest("hex")}`;

export interface LicenseKeyVaultDeps {
	ops: Pick<AdapterOperations, "findOne" | "findMany" | "update">;
	secret: string | undefined;
	respond: (row: DbLicenseKey, key: string) => LicenseKeyResponse;
}

export const createLicenseKeyVault = (deps: LicenseKeyVaultDeps) => {
	const { ops, secret, respond } = deps;

	const instanceSecret = (): string => {
		if (!secret) {
			throw new Error(
				"License keys are stored sealed and need the instance secret: pass it as the internal adapter's `licenseKeySecret` option.",
			);
		}
		return secret;
	};

	const reveal = (row: DbLicenseKey): string =>
		row.key_sealed === null || row.key_sealed === undefined
			? row.key
			: openSecret(row.key_sealed, instanceSecret());

	const toResponse = (row: DbLicenseKey): LicenseKeyResponse =>
		respond(row, reveal(row));

	const storedFields = (key: string) => ({
		key: hashLicenseKey(key, instanceSecret()),
		key_sealed: sealSecret(key, instanceSecret()),
	});

	const sealLegacyRow = async (
		row: DbLicenseKey,
	): Promise<DbLicenseKey | null> =>
		ops.update(
			"license_keys",
			[
				{ field: "id", value: row.id },
				{ field: "key", value: row.key },
				{ field: "key_sealed", value: null },
			],
			storedFields(row.key),
		);

	const findByKey = async (key: string): Promise<LicenseKeyResponse | null> => {
		const hashed = await ops.findOne("license_keys", [
			{ field: "key", value: hashLicenseKey(key, instanceSecret()) },
		]);
		if (hashed) return toResponse(hashed);

		const legacy = await ops.findOne("license_keys", [
			{ field: "key", value: key },
			{ field: "key_sealed", value: null },
		]);
		if (!legacy) return null;
		const sealed = await sealLegacyRow(legacy);
		if (sealed) return toResponse(sealed);
		const current = await ops.findOne("license_keys", [
			{ field: "id", value: legacy.id },
		]);
		return current ? toResponse(current) : null;
	};

	const sealLegacyKeys = async (): Promise<number> => {
		let sealed = 0;
		for (;;) {
			const rows = await ops.findMany(
				"license_keys",
				[{ field: "key_sealed", value: null }],
				{ limit: LEGACY_SEAL_BATCH },
			);
			let progressed = 0;
			for (const row of rows) {
				if (await sealLegacyRow(row)) progressed++;
			}
			sealed += progressed;
			if (rows.length < LEGACY_SEAL_BATCH || progressed === 0) return sealed;
		}
	};

	return { toResponse, storedFields, findByKey, sealLegacyKeys };
};
