import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as z from "zod";

import type { RegisteredSchemaVersion } from "./registry";
import { resolveSchemaVersion } from "./registry";

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

type JsonObject = { [key: string]: JsonValue };

export type ResponseSnapshot = { [schemaName: string]: JsonValue };

export type BreakingChange = { schema: string; path: string; change: string };

const SNAPSHOT_DIR = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	"api-snapshots",
);

export const responseSnapshotPath = (version: RegisteredSchemaVersion) =>
	join(SNAPSHOT_DIR, `${version}.json`);

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(jsonValueSchema),
		z.record(z.string(), jsonValueSchema),
	]),
);

const snapshotFileSchema = z.record(z.string(), jsonValueSchema);

const isObject = (value: JsonValue | undefined): value is JsonObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const byCodeUnit = ([a]: [string, unknown], [b]: [string, unknown]) =>
	a < b ? -1 : a > b ? 1 : 0;

const withoutDocumentation = (value: JsonValue): JsonValue => {
	if (Array.isArray(value)) return value.map(withoutDocumentation);
	if (!isObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(
				([key]) =>
					key !== "description" && key !== "$schema" && key !== "default",
			)
			.sort(byCodeUnit)
			.map(([key, item]) => [key, withoutDocumentation(item)]),
	);
};

export const snapshotResponseSchemas = (
	version: RegisteredSchemaVersion,
): ResponseSnapshot => {
	const snapshot: ResponseSnapshot = {};
	const exported = Object.entries(resolveSchemaVersion(version))
		.flatMap(([name, value]): [string, z.ZodType][] =>
			/ResponseSchema$/i.test(name) && value instanceof z.ZodType
				? [[name, value]]
				: [],
		)
		.sort(byCodeUnit);
	for (const [name, schema] of exported) {
		const converted = jsonValueSchema.parse(
			JSON.parse(
				JSON.stringify(
					z.toJSONSchema(schema, {
						io: "output",
						unrepresentable: "any",
						cycles: "ref",
						reused: "inline",
					}),
				),
			),
		);
		snapshot[name] = withoutDocumentation(converted);
	}
	return snapshot;
};

export const readResponseSnapshot = (
	version: RegisteredSchemaVersion,
): ResponseSnapshot | null => {
	try {
		return snapshotFileSchema.parse(
			JSON.parse(readFileSync(responseSnapshotPath(version), "utf8")),
		);
	} catch {
		return null;
	}
};

const stringList = (value: JsonValue | undefined): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: typeof value === "string"
			? [value]
			: [];

const branches = (node: JsonObject): JsonObject[] =>
	[node.anyOf, node.oneOf].flatMap((list) =>
		Array.isArray(list) ? list.filter(isObject) : [],
	);

const valueKinds = (node: JsonObject): Set<string> => {
	const kinds = new Set<string>();
	for (const type of stringList(node.type)) kinds.add(type);
	if ("const" in node) kinds.add(`const:${JSON.stringify(node.const)}`);
	if (typeof node.$ref === "string") kinds.add(`ref:${node.$ref}`);
	for (const branch of branches(node)) {
		for (const kind of valueKinds(branch)) kinds.add(kind);
	}
	return kinds;
};

const enumValues = (node: JsonObject): string[] =>
	[node, ...branches(node)].flatMap((part) =>
		Array.isArray(part.enum)
			? part.enum.map((item) => JSON.stringify(item))
			: [],
	);

const objectBranch = (
	node: JsonObject,
): { properties: JsonObject; required: Set<string> } | null => {
	const objects = [node, ...branches(node)].flatMap((part) =>
		isObject(part.properties)
			? [
					{
						properties: part.properties,
						required: new Set(stringList(part.required)),
					},
				]
			: [],
	);
	return objects.length === 1 ? (objects[0] ?? null) : null;
};

const itemsOf = (node: JsonObject): JsonObject | null => {
	if (isObject(node.items)) return node.items;
	const arrays = branches(node).filter((branch) => isObject(branch.items));
	return arrays.length === 1 && isObject(arrays[0]?.items)
		? arrays[0].items
		: null;
};

const compareNode = (
	schema: string,
	path: string,
	before: JsonObject,
	after: JsonObject,
	changes: BreakingChange[],
) => {
	const beforeKinds = valueKinds(before);
	const afterKinds = valueKinds(after);
	const added = [...afterKinds].filter((kind) => !beforeKinds.has(kind));
	if (beforeKinds.size > 0 && added.length > 0) {
		changes.push({
			schema,
			path,
			change: `type changed from ${[...beforeKinds].sort().join(" | ")} to ${[...afterKinds].sort().join(" | ")}`,
		});
	}
	const afterEnum = new Set(enumValues(after));
	const removedEnum = enumValues(before).filter(
		(value) => !afterEnum.has(value),
	);
	if (removedEnum.length > 0 && afterEnum.size > 0) {
		changes.push({
			schema,
			path,
			change: `enum value removed: ${removedEnum.join(", ")}`,
		});
	}

	const beforeObject = objectBranch(before);
	const afterObject = objectBranch(after);
	if (beforeObject && afterObject) {
		const beforeProps = beforeObject.properties;
		const afterProps = afterObject.properties;
		const afterRequired = afterObject.required;
		const beforeRequired = beforeObject.required;
		for (const key of Object.keys(beforeProps)) {
			const fieldPath = path === "" ? key : `${path}.${key}`;
			const beforeField = beforeProps[key];
			const afterField = afterProps[key];
			if (!isObject(afterField)) {
				changes.push({ schema, path: fieldPath, change: "field removed" });
				continue;
			}
			if (beforeRequired.has(key) && !afterRequired.has(key)) {
				changes.push({
					schema,
					path: fieldPath,
					change: "field is no longer always present",
				});
			}
			if (isObject(beforeField)) {
				compareNode(schema, fieldPath, beforeField, afterField, changes);
			}
		}
	}

	const beforeItems = itemsOf(before);
	const afterItems = itemsOf(after);
	if (beforeItems && afterItems) {
		compareNode(schema, `${path}[]`, beforeItems, afterItems, changes);
	}
};

export const findBreakingChanges = (
	before: ResponseSnapshot,
	after: ResponseSnapshot,
): BreakingChange[] => {
	const changes: BreakingChange[] = [];
	for (const schema of Object.keys(before)) {
		const beforeNode = before[schema];
		const afterNode = after[schema];
		if (!isObject(afterNode)) {
			changes.push({ schema, path: "", change: "response schema removed" });
			continue;
		}
		if (isObject(beforeNode)) {
			compareNode(schema, "", beforeNode, afterNode, changes);
		}
	}
	return changes;
};

export const describeBreakingChanges = (
	version: RegisteredSchemaVersion,
	changes: readonly BreakingChange[],
): string[] =>
	changes.map(
		(change) =>
			`${version} ${change.schema}${change.path === "" ? "" : `.${change.path}`}: ${change.change}`,
	);
