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

const RESPONSE_SCHEMAS_WITHOUT_SUFFIX = new Set(["customerStateSchema"]);

const DOCUMENTATION_KEYS = new Set(["description", "$schema", "default"]);

const SCHEMA_MAP_KEYS = new Set([
	"properties",
	"$defs",
	"definitions",
	"patternProperties",
]);

const VALUE_KEYS = new Set(["const", "enum", "examples"]);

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

const missingFileSchema = z.object({ code: z.literal("ENOENT") });

const isObject = (value: JsonValue | undefined): value is JsonObject =>
	value instanceof Object && !Array.isArray(value);

const isString = (value: JsonValue | undefined): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const byCodeUnit = ([a]: [string, unknown], [b]: [string, unknown]) =>
	a < b ? -1 : a > b ? 1 : 0;

const withoutDocumentation = (node: JsonValue): JsonValue => {
	if (Array.isArray(node)) return node.map(withoutDocumentation);
	if (!isObject(node)) return node;
	return Object.fromEntries(
		Object.entries(node)
			.filter(([key]) => !DOCUMENTATION_KEYS.has(key))
			.sort(byCodeUnit)
			.map(([key, value]) => {
				if (VALUE_KEYS.has(key)) return [key, value];
				if (SCHEMA_MAP_KEYS.has(key) && isObject(value)) {
					return [
						key,
						Object.fromEntries(
							Object.entries(value)
								.sort(byCodeUnit)
								.map(([name, schema]) => [name, withoutDocumentation(schema)]),
						),
					];
				}
				return [key, withoutDocumentation(value)];
			}),
	);
};

export const snapshotResponseSchemas = (
	version: RegisteredSchemaVersion,
): ResponseSnapshot => {
	const exported = Object.entries(resolveSchemaVersion(version))
		.flatMap(([name, value]): [string, z.ZodType][] =>
			(/ResponseSchema$/i.test(name) ||
				RESPONSE_SCHEMAS_WITHOUT_SUFFIX.has(name)) &&
			value instanceof z.ZodType
				? [[name, value]]
				: [],
		)
		.sort(byCodeUnit);
	return Object.fromEntries(
		exported.map(([name, schema]): [string, JsonValue] => [
			name,
			withoutDocumentation(
				jsonValueSchema.parse(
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
				),
			),
		]),
	);
};

export const readResponseSnapshot = (
	version: RegisteredSchemaVersion,
): ResponseSnapshot | null => {
	let text: string;
	try {
		text = readFileSync(responseSnapshotPath(version), "utf8");
	} catch (error) {
		if (missingFileSchema.safeParse(error).success) return null;
		throw error;
	}
	return snapshotFileSchema.parse(JSON.parse(text));
};

const stringList = (value: JsonValue | undefined): string[] =>
	Array.isArray(value)
		? value.filter(isString)
		: isString(value)
			? [value]
			: [];

const branches = (node: JsonObject): JsonObject[] =>
	[node.anyOf, node.oneOf].flatMap((list) =>
		Array.isArray(list) ? list.filter(isObject) : [],
	);

const flatten = (node: JsonObject): JsonObject[] =>
	branches(node).length === 0 ? [node] : branches(node).flatMap(flatten);

const constKind = (value: JsonValue) => `const:${JSON.stringify(value)}`;

const baseKind = (value: JsonValue): string => {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	switch (Object.prototype.toString.call(value)) {
		case "[object String]":
			return "string";
		case "[object Number]":
			return "number";
		case "[object Boolean]":
			return "boolean";
		default:
			return "object";
	}
};

const valueKinds = (node: JsonObject): Set<string> => {
	const kinds = new Set<string>();
	for (const part of flatten(node)) {
		for (const type of stringList(part.type)) kinds.add(type);
		if ("const" in part) kinds.add(constKind(part.const ?? null));
		if (Array.isArray(part.enum)) {
			for (const value of part.enum) kinds.add(constKind(value));
		}
		if (isString(part.$ref)) kinds.add(`ref:${part.$ref}`);
	}
	return kinds;
};

const enumValues = (node: JsonObject): Set<string> =>
	new Set(
		flatten(node).flatMap((part) =>
			Array.isArray(part.enum)
				? part.enum.map((item) => JSON.stringify(item))
				: [],
		),
	);

const constValues = (node: JsonObject): Set<string> =>
	new Set(
		flatten(node).flatMap((part) =>
			"const" in part ? [JSON.stringify(part.const ?? null)] : [],
		),
	);

const keywordValues = (node: JsonObject, keyword: string): string[] =>
	[
		...new Set(
			flatten(node).flatMap((part) => {
				const value = part[keyword];
				return isString(value) ? [value] : [];
			}),
		),
	].sort();

const coveredBy = (kind: string, before: Set<string>) => {
	if (before.has(kind)) return true;
	if (kind === "integer") return before.has("number");
	if (!kind.startsWith("const:")) return false;
	const value = jsonValueSchema.parse(JSON.parse(kind.slice("const:".length)));
	const base = baseKind(value);
	return (
		before.has(base) ||
		(base === "number" && Number.isInteger(value) && before.has("integer"))
	);
};

type ObjectBranch = {
	key: string;
	properties: JsonObject;
	required: Set<string>;
	additional: JsonObject | null;
};

const discriminator = (parts: JsonObject[]): string | null => {
	const [first] = parts;
	if (!first || !isObject(first.properties)) return null;
	for (const name of Object.keys(first.properties)) {
		if (
			parts.every(
				(part) =>
					isObject(part.properties) &&
					isObject(part.properties[name]) &&
					"const" in part.properties[name],
			)
		) {
			return name;
		}
	}
	return null;
};

const objectBranches = (node: JsonObject): ObjectBranch[] => {
	const parts = flatten(node).filter(
		(part) =>
			isObject(part.properties) ||
			isObject(part.additionalProperties) ||
			stringList(part.type).includes("object"),
	);
	const tag = parts.length > 1 ? discriminator(parts) : null;
	return parts.map((part, index) => {
		const properties = isObject(part.properties) ? part.properties : {};
		const tagSchema = tag ? properties[tag] : undefined;
		return {
			key:
				tag && isObject(tagSchema)
					? `${tag}=${JSON.stringify(tagSchema.const ?? null)}`
					: String(index),
			properties,
			required: new Set(stringList(part.required)),
			additional: isObject(part.additionalProperties)
				? part.additionalProperties
				: null,
		};
	});
};

const itemsOf = (node: JsonObject): JsonObject | null => {
	const arrays = flatten(node).filter((part) => isObject(part.items));
	return arrays.length === 1 && isObject(arrays[0]?.items)
		? arrays[0].items
		: null;
};

const compareObjects = (
	schema: string,
	path: string,
	before: ObjectBranch,
	after: ObjectBranch,
	changes: BreakingChange[],
) => {
	for (const [key, beforeField] of Object.entries(before.properties)) {
		const fieldPath = path === "" ? key : `${path}.${key}`;
		const afterField = after.properties[key];
		if (!isObject(afterField)) {
			changes.push({ schema, path: fieldPath, change: "field removed" });
			continue;
		}
		if (before.required.has(key) && !after.required.has(key)) {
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
	if (before.additional && after.additional) {
		compareNode(
			schema,
			path === "" ? "*" : `${path}.*`,
			before.additional,
			after.additional,
			changes,
		);
	}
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
	const sorted = (kinds: Set<string>) => [...kinds].sort().join(" | ");
	if (beforeKinds.size > 0 && afterKinds.size === 0) {
		changes.push({
			schema,
			path,
			change: `type changed from ${sorted(beforeKinds)} to any value`,
		});
	} else if (
		beforeKinds.size > 0 &&
		[...afterKinds].some((kind) => !coveredBy(kind, beforeKinds))
	) {
		changes.push({
			schema,
			path,
			change: `type changed from ${sorted(beforeKinds)} to ${sorted(afterKinds)}`,
		});
	}

	const beforeEnum = enumValues(before);
	const afterEnum = enumValues(after);
	const afterConst = constValues(after);
	const removedEnum = [...beforeEnum].filter(
		(value) => !afterEnum.has(value) && !afterConst.has(value),
	);
	if (beforeEnum.size > 0 && afterEnum.size === 0 && afterConst.size === 0) {
		changes.push({
			schema,
			path,
			change: "enum is no longer limited to its values",
		});
	} else if (removedEnum.length > 0) {
		changes.push({
			schema,
			path,
			change: `enum value removed: ${removedEnum.join(", ")}`,
		});
	}

	for (const keyword of ["pattern", "format"]) {
		const beforeValues = keywordValues(before, keyword);
		const afterValues = keywordValues(after, keyword);
		if (beforeValues.join("\n") !== afterValues.join("\n")) {
			const list = (values: string[]) =>
				values.length === 0 ? "none" : values.join(" | ");
			changes.push({
				schema,
				path,
				change: `${keyword} changed from ${list(beforeValues)} to ${list(afterValues)}`,
			});
		}
	}

	const beforeObjects = objectBranches(before);
	const afterObjects = objectBranches(after);
	if (beforeObjects.length > 0 && afterObjects.length === 0) {
		changes.push({ schema, path, change: "no longer an object" });
	}
	const singlePair = beforeObjects.length === 1 && afterObjects.length === 1;
	for (const beforeObject of beforeObjects) {
		const afterObject = singlePair
			? afterObjects[0]
			: afterObjects.find((candidate) => candidate.key === beforeObject.key);
		if (!afterObject) continue;
		const branchPath =
			singlePair || beforeObjects.length === 1
				? path
				: `${path}<${beforeObject.key}>`;
		compareObjects(schema, branchPath, beforeObject, afterObject, changes);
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
	for (const [schema, beforeNode] of Object.entries(before)) {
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
