import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as z from "zod";

import { compileSenlySchemaAtVersion } from "@/core/schema-registry";

import type { RegisteredSchemaVersion } from "./registry";
import { SCHEMA_VERSION_REGISTRY } from "./registry";

export type SchemaVersionLock = Record<string, string>;

export const SCHEMA_VERSION_LOCK_PATH = join(
	dirname(fileURLToPath(import.meta.url)),
	"schema-version-lock.json",
);

type CanonicalValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| CanonicalValue[]
	| { [key: string]: CanonicalValue };

const canonicalPrimitiveSchema = z.union([
	z.string(),
	z.number(),
	z.boolean(),
	z.null(),
	z.undefined(),
]);

const canonicalize = (value: unknown): CanonicalValue => {
	if (Array.isArray(value)) {
		return value.map(canonicalize);
	}
	const bigintValue = z.bigint().safeParse(value);
	if (bigintValue.success) {
		return `${bigintValue.data}n`;
	}
	if (value instanceof Object && !(value instanceof Function)) {
		return Object.fromEntries(
			Object.entries(value)
				.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
				.map(([key, entryValue]): [string, CanonicalValue] => [
					key,
					canonicalize(entryValue),
				]),
		);
	}
	const primitive = canonicalPrimitiveSchema.safeParse(value);
	return primitive.success ? primitive.data : undefined;
};

export const hashSchemaVersion = (version: RegisteredSchemaVersion): string => {
	const compiled = compileSenlySchemaAtVersion(version);
	const tables = [...compiled.tables].sort((a, b) =>
		a.name.localeCompare(b.name),
	);
	return createHash("sha256")
		.update(JSON.stringify(canonicalize(tables)))
		.digest("hex");
};

export const computeSchemaVersionLock = (): SchemaVersionLock => {
	// SAFETY: Object.keys over SCHEMA_VERSION_REGISTRY yields only registered schema version keys.
	const versions = Object.keys(
		SCHEMA_VERSION_REGISTRY,
	) as RegisteredSchemaVersion[];
	return Object.fromEntries(
		versions.map((version): [RegisteredSchemaVersion, string] => [
			version,
			hashSchemaVersion(version),
		]),
	);
};

export const readSchemaVersionLock = (): SchemaVersionLock | null => {
	try {
		return JSON.parse(readFileSync(SCHEMA_VERSION_LOCK_PATH, "utf8"));
	} catch {
		return null;
	}
};
