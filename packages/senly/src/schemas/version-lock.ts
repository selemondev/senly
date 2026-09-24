/**
 * Schema-version immutability lock. A released version's resolved table set
 * must never change; this records a content hash per version and the guard
 * test fails if a locked hash changes. When a new version is released,
 * regenerate with `pnpm --filter senly schema:lock`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { compileSenlySchemaAtVersion } from "@/core/schema-registry";

import type { RegisteredSchemaVersion } from "./registry";
import { SCHEMA_VERSION_REGISTRY } from "./registry";

/** version → sha256 of its resolved, canonically-serialized schema. */
export type SchemaVersionLock = Record<string, string>;

export const SCHEMA_VERSION_LOCK_PATH = join(
	dirname(fileURLToPath(import.meta.url)),
	"schema-version-lock.json",
);

/** Deterministic serialization: object keys sorted recursively, arrays preserved. */
const canonicalize = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		return value.map(canonicalize);
	}
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.keys(value as Record<string, unknown>)
				.sort()
				.map((key) => [
					key,
					canonicalize((value as Record<string, unknown>)[key]),
				]),
		);
	}
	return value;
};

/** sha256 of a version's resolved schema (tables sorted by name, canonically serialized). */
export const hashSchemaVersion = (version: RegisteredSchemaVersion): string => {
	const compiled = compileSenlySchemaAtVersion(version);
	const tables = [...compiled.tables].sort((a, b) =>
		a.name.localeCompare(b.name),
	);
	return createHash("sha256")
		.update(JSON.stringify(canonicalize(tables)))
		.digest("hex");
};

/** Compute the lock for every registered version. */
export const computeSchemaVersionLock = (): SchemaVersionLock => {
	const lock: SchemaVersionLock = {};
	for (const version of Object.keys(
		SCHEMA_VERSION_REGISTRY,
	) as RegisteredSchemaVersion[]) {
		lock[version] = hashSchemaVersion(version);
	}
	return lock;
};

/** Read the committed lock file, or null if it does not exist yet. */
export const readSchemaVersionLock = (): SchemaVersionLock | null => {
	try {
		return JSON.parse(readFileSync(SCHEMA_VERSION_LOCK_PATH, "utf8"));
	} catch {
		return null;
	}
};
