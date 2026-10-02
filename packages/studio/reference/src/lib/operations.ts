import type { HttpMethods } from "fumadocs-openapi";
import * as z from "zod";

import type { OpenApiDocument } from "./connector.ts";

// Fixed order so the sidebar doesn't depend on each generator's key order.
const HTTP_METHODS = [
	"get",
	"post",
	"put",
	"patch",
	"delete",
	"head",
	"options",
	"trace",
	"query",
] as const satisfies readonly HttpMethods[];

/** Operations with no `tags` still need a home in the sidebar. */
export const UNTAGGED_GROUP = "Other";

const operationMetaSchema = z.object({
	operationId: z.string().min(1).optional(),
	summary: z.string().min(1).optional(),
	deprecated: z.boolean().optional(),
	tags: z.array(z.string().min(1)).optional(),
});

export type ReferenceOperation = {
	/** Stable, URL-safe id used by `#op=` deep links. */
	id: string;
	path: string;
	method: HttpMethods;
	title: string;
	deprecated: boolean;
	tags: string[];
};

export type ReferenceTagGroup = {
	name: string;
	description?: string;
	operations: ReferenceOperation[];
};

export type ReferenceModel = {
	operations: ReferenceOperation[];
	groups: ReferenceTagGroup[];
	byId: Record<string, ReferenceOperation>;
};

const slugify = (value: string): string =>
	value
		.replace(/\{([^}]*)\}/g, "$1")
		.replace(/[^A-Za-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.toLowerCase();

/** Prefers `operationId` because it survives a path rename; a numeric suffix breaks ties. */
const assignId = (
	taken: Record<string, true>,
	operationId: string | undefined,
	method: string,
	path: string,
): string => {
	const preferred =
		operationId === undefined
			? `${method}-${slugify(path)}`
			: slugify(operationId);
	const base = preferred === "" ? `${method}-operation` : preferred;
	if (taken[base] !== true) {
		taken[base] = true;
		return base;
	}
	let suffix = 2;
	while (taken[`${base}-${suffix}`] === true) suffix += 1;
	const unique = `${base}-${suffix}`;
	taken[unique] = true;
	return unique;
};

/** Humanises `operationId` when there is no `summary`, so the sidebar avoids raw paths. */
const titleOf = (
	summary: string | undefined,
	operationId: string | undefined,
	method: string,
	path: string,
): string => {
	if (summary !== undefined) return summary;
	if (operationId === undefined) return `${method.toUpperCase()} ${path}`;
	const spaced = operationId
		.replace(/[_-]+/g, " ")
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.trim();
	return spaced === ""
		? `${method.toUpperCase()} ${path}`
		: `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
};

export const buildReferenceModel = (
	document: OpenApiDocument,
): ReferenceModel => {
	const operations: ReferenceOperation[] = [];
	const byId: Record<string, ReferenceOperation> = {};
	const taken: Record<string, true> = {};

	for (const [path, pathItem] of Object.entries(document.paths)) {
		for (const method of HTTP_METHODS) {
			const raw = pathItem[method];
			if (raw === undefined || raw === null) continue;
			const meta = operationMetaSchema.safeParse(raw);
			// Skip entries that don't parse as operation objects; the shell can't link to them.
			if (!meta.success) continue;

			const operation: ReferenceOperation = {
				id: assignId(taken, meta.data.operationId, method, path),
				path,
				method,
				title: titleOf(meta.data.summary, meta.data.operationId, method, path),
				deprecated: meta.data.deprecated === true,
				tags: meta.data.tags ?? [],
			};
			operations.push(operation);
			byId[operation.id] = operation;
		}
	}

	return { operations, groups: groupByTag(document, operations), byId };
};

/** Declared tags first, then undeclared ones, then untagged, so nothing drops from the sidebar. */
const groupByTag = (
	document: OpenApiDocument,
	operations: readonly ReferenceOperation[],
): ReferenceTagGroup[] => {
	const groups: ReferenceTagGroup[] = [];
	const index: Record<string, ReferenceTagGroup> = {};

	for (const tag of document.tags ?? []) {
		if (index[tag.name] !== undefined) continue;
		const group: ReferenceTagGroup = {
			name: tag.name,
			description: tag.description,
			operations: [],
		};
		index[tag.name] = group;
		groups.push(group);
	}

	const undeclared: ReferenceTagGroup[] = [];
	const untagged: ReferenceTagGroup = { name: UNTAGGED_GROUP, operations: [] };

	for (const operation of operations) {
		if (operation.tags.length === 0) {
			untagged.operations.push(operation);
			continue;
		}
		for (const name of operation.tags) {
			const existing = index[name];
			if (existing !== undefined) {
				existing.operations.push(operation);
				continue;
			}
			const group: ReferenceTagGroup = { name, operations: [operation] };
			index[name] = group;
			undeclared.push(group);
		}
	}

	const ordered = [...groups, ...undeclared].filter(
		(group) => group.operations.length > 0,
	);
	if (untagged.operations.length > 0) ordered.push(untagged);
	return ordered;
};
