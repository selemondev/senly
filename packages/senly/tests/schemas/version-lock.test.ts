import { describe, expect, it } from "vitest";

import { SCHEMA_VERSION_REGISTRY } from "@/core/schemas/registry";
import {
	computeSchemaVersionLock,
	hashSchemaVersion,
	readSchemaVersionLock,
} from "@/core/schemas/version-lock";

const registeredVersions = Object.keys(
	SCHEMA_VERSION_REGISTRY,
) as (keyof typeof SCHEMA_VERSION_REGISTRY)[];

describe("schema-version immutability lock (F10 / invariant I8)", () => {
	const committed = readSchemaVersionLock();

	it("a committed lock file exists", () => {
		expect(committed).not.toBeNull();
	});

	it("every registered schema version is locked", () => {
		for (const version of registeredVersions) {
			expect(committed?.[version]).toBeDefined();
		}
	});

	it("no frozen version's resolved schema has drifted", () => {
		// If this fails: a frozen schema version was edited. Reverting the edit is almost
		// always correct — a genuine change belongs in a NEW version. Only if a version was
		// legitimately released/added should the lock be regenerated (`pnpm schema:lock`).
		expect(computeSchemaVersionLock()).toEqual(committed ?? {});
	});

	it("hashing a version is deterministic", () => {
		for (const version of registeredVersions) {
			expect(hashSchemaVersion(version)).toBe(hashSchemaVersion(version));
		}
	});
});
