import { describe, expect, it } from "vitest";

import { SCHEMA_VERSION_REGISTRY } from "@/core/schemas/registry";
import {
	computeSchemaVersionLock,
	hashSchemaVersion,
	readSchemaVersionLock,
} from "@/core/schemas/version-lock";

// SAFETY: SCHEMA_VERSION_REGISTRY is a static object whose keys are its registered version literals.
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
		expect(computeSchemaVersionLock()).toEqual(committed ?? {});
	});

	it("hashing a version is deterministic", () => {
		for (const version of registeredVersions) {
			expect(hashSchemaVersion(version)).toBe(hashSchemaVersion(version));
		}
	});
});
