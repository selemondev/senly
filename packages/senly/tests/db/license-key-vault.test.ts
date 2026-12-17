import { describe, expect, it } from "vitest";

import {
	createLicenseKeyVault,
	type LicenseKeyVaultDeps,
} from "@/core/db/adapters/internal/license-keys";
import type { LicenseKeyResponse } from "@/core/schemas";
import type { Where } from "@/core/types/db/adapter";
import type { DbLicenseKey } from "@/core/types/db/schema/db";
import { partialFake } from "@/test-support/partial-fake";

const SECRET = "test-instance-secret-with-enough-entropy-0123456789";
const KEY = "SNLY-ABCDEF-GHJKMN-PQRSTU";

const makeRow = (overrides: Partial<DbLicenseKey> = {}): DbLicenseKey =>
	partialFake<DbLicenseKey>({
		id: "00000000-0000-7000-8000-000000000001",
		key: KEY,
		key_sealed: null,
		display_key: "SNLY-****-****-PQRSTU",
		...overrides,
	});

const makeVault = (
	rows: DbLicenseKey[],
	secret: string | undefined = SECRET,
) => {
	const matches = (row: DbLicenseKey, where: Where[]) => {
		const entries = new Map(Object.entries(row));
		return where.every((clause) => entries.get(clause.field) === clause.value);
	};
	const ops: LicenseKeyVaultDeps["ops"] = {
		findOne: async (_model, where) => {
			const row = rows.find((candidate) => matches(candidate, where)) ?? null;
			// SAFETY: createLicenseKeyVault only queries the license_keys model.
			return row as never;
		},
		findMany: async (_model, where, opts) => {
			const found = rows
				.filter((candidate) => matches(candidate, where ?? []))
				.slice(0, opts?.limit);
			// SAFETY: createLicenseKeyVault only queries the license_keys model.
			return found as never;
		},
		update: async (_model, where, data) => {
			const row = rows.find((candidate) => matches(candidate, where));
			if (!row) return null;
			Object.assign(row, data);
			// SAFETY: createLicenseKeyVault only updates the license_keys model.
			return row as never;
		},
	};
	return createLicenseKeyVault({
		ops,
		secret,
		respond: (row, key) => partialFake<LicenseKeyResponse>({ id: row.id, key }),
	});
};

describe("license key vault", () => {
	it("stores a lookup hash in the key column and a sealed copy beside it", () => {
		const vault = makeVault([]);
		const stored = vault.storedFields(KEY);
		expect(stored.key).not.toContain(KEY);
		expect(stored.key).toMatch(/^lkh1_[0-9a-f]{64}$/);
		expect(stored.key_sealed).not.toContain(KEY);
		expect(stored.key_sealed.startsWith("sb1.")).toBe(true);
	});

	it("finds a sealed key by its plain text and returns the plain text", async () => {
		const rows = [makeRow()];
		const vault = makeVault(rows);
		Object.assign(rows[0]!, vault.storedFields(KEY));
		const found = await vault.findByKey(KEY);
		expect(found?.key).toBe(KEY);
		expect(await vault.findByKey("SNLY-AAAAAA-BBBBBB-CCCCCC")).toBeNull();
	});

	it("does not accept a stored hash as a key", async () => {
		const rows = [makeRow()];
		const vault = makeVault(rows);
		Object.assign(rows[0]!, vault.storedFields(KEY));
		expect(await vault.findByKey(rows[0]!.key)).toBeNull();
	});

	it("seals a legacy clear-text row the first time it is looked up", async () => {
		const rows = [makeRow()];
		const vault = makeVault(rows);
		const found = await vault.findByKey(KEY);
		expect(found?.key).toBe(KEY);
		expect(rows[0]!.key).not.toBe(KEY);
		expect(rows[0]!.key_sealed).toBeTruthy();
		expect((await vault.findByKey(KEY))?.key).toBe(KEY);
	});

	it("seals every legacy row in one pass and reports the count", async () => {
		const rows = Array.from({ length: 205 }, (_, index) =>
			makeRow({
				id: `00000000-0000-7000-8000-${String(index).padStart(12, "0")}`,
				key: `LEGACY-${index}`,
			}),
		);
		const sealedAlready = makeRow({ id: "sealed", key: "x" });
		const vault = makeVault([...rows, sealedAlready]);
		Object.assign(sealedAlready, vault.storedFields("SEALED"));
		expect(await vault.sealLegacyKeys()).toBe(205);
		expect(rows.every((row) => row.key.startsWith("lkh1_"))).toBe(true);
		expect(await vault.sealLegacyKeys()).toBe(0);
	});

	it("refuses to seal without the instance secret", () => {
		const vault = makeVault([], "");
		expect(() => vault.storedFields(KEY)).toThrow(/instance secret/);
	});
});
