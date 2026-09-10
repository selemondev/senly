import type { HttpMethods } from "fumadocs-openapi";
import * as z from "zod";

import type { OpenApiDocument } from "./connector.ts";

/**
 * Turns a fetched OpenAPI document into the two things the shell needs: a flat
 * list of operations addressable by a deep-link id, and the tag groups the
 * sidebar renders. Everything the operation body needs is left in the document
 * for Fumadocs to read.
 */

/**
 * Ordered so the sidebar and the method badges follow the reading order of the
 * spec rather than object key order, which varies per generator.
 */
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

/**
 * Only the fields the shell itself displays or routes by. The operation object
 * carries much more; Fumadocs reads that straight off the document.
 */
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
	/** Sidebar label. */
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

/**
 * `operationId` is the author's own name for the endpoint and survives a path
 * rename, so it makes the better shareable link. Paths are the fallback for
 * documents that omit it, and a numeric suffix breaks the (illegal but
 * possible) tie.
 */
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

/**
 * Humanise an `operationId` (`CreateCustomer` -> `Create customer`) when the
 * document carries no `summary`, so the sidebar never falls back to a raw path
 * for an endpoint that does have a name.
 */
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
			// A path item entry that is not an operation object (a `$ref`, a
			// vendor extension) is not something the shell can link to.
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

/**
 * Declared `tags[]` order wins, because it is the document author's intended
 * navigation order. Tags used by an operation but never declared follow, then
 * the untagged bucket — so nothing silently disappears from the sidebar.
 */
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
