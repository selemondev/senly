import type { HttpMethods } from "fumadocs-openapi";
import * as z from "zod";

import type { OpenApiDocument } from "./connector.ts";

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

export const UNTAGGED_GROUP = "Other";
export const UNTAGGED_WEBHOOK_GROUP = "Other webhooks";

const operationMetaSchema = z.object({
	operationId: z.string().min(1).optional(),
	summary: z.string().min(1).optional(),
	deprecated: z.boolean().optional(),
	tags: z.array(z.string().min(1)).optional(),
});

export type ReferenceOperationKind = "endpoint" | "webhook";

export type ReferenceOperation = {
	id: string;
	kind: ReferenceOperationKind;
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
	endpointCount: number;
	webhookCount: number;
};

const slugify = (value: string): string =>
	value
		.replace(/\{([^}]*)\}/g, "$1")
		.replace(/[^A-Za-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.toLowerCase();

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

const collectOperations = (
	kind: ReferenceOperationKind,
	items: OpenApiDocument["paths"],
	taken: Record<string, true>,
): ReferenceOperation[] => {
	const operations: ReferenceOperation[] = [];
	for (const [path, pathItem] of Object.entries(items)) {
		for (const method of HTTP_METHODS) {
			const raw = pathItem[method];
			if (raw === undefined || raw === null) continue;
			const meta = operationMetaSchema.safeParse(raw);
			if (!meta.success) continue;

			operations.push({
				id: assignId(taken, meta.data.operationId, method, path),
				kind,
				path,
				method,
				title: titleOf(meta.data.summary, meta.data.operationId, method, path),
				deprecated: meta.data.deprecated === true,
				tags: meta.data.tags ?? [],
			});
		}
	}
	return operations;
};

export const buildReferenceModel = (
	document: OpenApiDocument,
): ReferenceModel => {
	const taken: Record<string, true> = {};
	const endpoints = collectOperations("endpoint", document.paths, taken);
	const webhooks = collectOperations("webhook", document.webhooks ?? {}, taken);
	const operations = [...endpoints, ...webhooks];
	const byId: Record<string, ReferenceOperation> = {};
	for (const operation of operations) byId[operation.id] = operation;

	return {
		operations,
		groups: [
			...groupByTag(document, endpoints, UNTAGGED_GROUP),
			...groupByTag(document, webhooks, UNTAGGED_WEBHOOK_GROUP),
		],
		byId,
		endpointCount: endpoints.length,
		webhookCount: webhooks.length,
	};
};

const groupByTag = (
	document: OpenApiDocument,
	operations: readonly ReferenceOperation[],
	untaggedName: string,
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
	const untagged: ReferenceTagGroup = { name: untaggedName, operations: [] };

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
