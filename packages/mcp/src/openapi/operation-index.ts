import { z } from "zod";

export type OpenApiJsonValue =
	| string
	| number
	| boolean
	| null
	| readonly OpenApiJsonValue[]
	| { readonly [key: string]: OpenApiJsonValue };

export interface IndexedOpenApiOperation {
	readonly operationId: string;
	readonly method: string;
	readonly path: string;
	readonly summary: string;
	readonly description: string;
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	readonly parameters: readonly OpenApiJsonValue[];
	readonly requestBody?: OpenApiJsonValue;
	readonly responses?: Readonly<Record<string, OpenApiJsonValue>>;
}

export interface OpenApiSearchResult {
	readonly operationId: string;
	readonly method: string;
	readonly path: string;
	readonly summary: string;
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	readonly score: number;
}

const SUPPORTED_HTTP_METHODS = new Set([
	"get",
	"post",
	"put",
	"patch",
	"delete",
]);

const openApiJsonValueSchema: z.ZodType<OpenApiJsonValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(openApiJsonValueSchema),
		z.record(z.string(), openApiJsonValueSchema),
	]),
);

const openApiJsonRecordSchema = z.record(z.string(), openApiJsonValueSchema);

const openApiOperationSchema = z.object({
	operationId: z.string().optional().catch(undefined),
	summary: z.string().catch(""),
	description: z.string().catch(""),
	tags: z
		.array(openApiJsonValueSchema.catch(null))
		.transform((items) =>
			items.flatMap((item) => {
				const parsed = z.string().safeParse(item);
				return parsed.success ? [parsed.data] : [];
			}),
		)
		.catch([]),
	deprecated: z.boolean().catch(false),
	parameters: z.array(openApiJsonValueSchema).catch([]),
	requestBody: openApiJsonValueSchema.optional().catch(undefined),
	responses: openApiJsonRecordSchema.optional().catch(undefined),
});

type ParsedOpenApiOperation = z.infer<typeof openApiOperationSchema>;

interface ParsedOpenApiPathItem {
	readonly pathLevelParameters: readonly OpenApiJsonValue[];
	readonly operations: readonly {
		readonly method: string;
		readonly operation: ParsedOpenApiOperation;
	}[];
}

const openApiPathItemSchema: z.ZodType<ParsedOpenApiPathItem> = z
	.record(
		z.string(),
		z
			.union([
				openApiOperationSchema,
				z.array(openApiJsonValueSchema),
				openApiJsonValueSchema,
			])
			.catch(null),
	)
	.transform((entries): ParsedOpenApiPathItem => {
		const pathLevelParameters = z
			.array(openApiJsonValueSchema)
			.catch([])
			.parse(entries.parameters);
		const operations: {
			readonly method: string;
			readonly operation: ParsedOpenApiOperation;
		}[] = [];

		for (const [methodKey, rawOperation] of Object.entries(entries)) {
			const loweredMethod = methodKey.toLowerCase();
			if (!SUPPORTED_HTTP_METHODS.has(loweredMethod)) {
				continue;
			}
			const parsedOperation = openApiOperationSchema.safeParse(rawOperation);
			if (!parsedOperation.success) {
				continue;
			}
			operations.push({
				method: loweredMethod,
				operation: parsedOperation.data,
			});
		}

		return { pathLevelParameters, operations };
	});

const openApiDocumentSchema = z.object({
	paths: z.record(z.string(), openApiPathItemSchema.nullable().catch(null)),
});

type ParsedOpenApiDocument = z.infer<typeof openApiDocumentSchema>;

export class OperationIndex {
	private readonly operationsById: Map<string, IndexedOpenApiOperation> =
		new Map();
	private readonly orderedOperations: IndexedOpenApiOperation[] = [];

	public constructor(openApiDocument: unknown) {
		const parsed = openApiDocumentSchema.safeParse(openApiDocument);
		if (parsed.success) {
			this.loadDocument(parsed.data);
		}
	}

	public get totalCount(): number {
		return this.orderedOperations.length;
	}

	public getById(operationId: string): IndexedOpenApiOperation | undefined {
		return this.operationsById.get(operationId);
	}

	public listTags(): readonly { tag: string; count: number }[] {
		const countsByTag = new Map<string, number>();
		for (const operation of this.orderedOperations) {
			const effectiveTags =
				operation.tags.length > 0 ? operation.tags : ["untagged"];
			for (const tag of effectiveTags) {
				countsByTag.set(tag, (countsByTag.get(tag) ?? 0) + 1);
			}
		}
		return [...countsByTag.entries()]
			.map(([tag, count]) => ({ tag, count }))
			.sort((left, right) => left.tag.localeCompare(right.tag));
	}

	public search(
		query: string,
		options: {
			readonly tag?: string;
			readonly method?: string;
			readonly limit?: number;
		} = {},
	): OpenApiSearchResult[] {
		const queryTokens = query
			.toLowerCase()
			.split(/\s+/)
			.filter((token) => token.length > 0);
		const requiredTag = options.tag?.toLowerCase();
		const requiredMethod = options.method?.toUpperCase();
		const maxResults = Math.min(Math.max(options.limit ?? 15, 1), 50);

		const scoredMatches: OpenApiSearchResult[] = [];

		for (const operation of this.orderedOperations) {
			if (requiredMethod !== undefined && operation.method !== requiredMethod) {
				continue;
			}
			if (
				requiredTag !== undefined &&
				!operation.tags.some((tag) => tag.toLowerCase() === requiredTag)
			) {
				continue;
			}

			let score = 0;
			if (queryTokens.length === 0) {
				score = 1;
			} else {
				const idLower = operation.operationId.toLowerCase();
				const pathLower = operation.path.toLowerCase();
				const summaryLower = operation.summary.toLowerCase();
				const descriptionLower = operation.description.toLowerCase();
				const tagsLower = operation.tags.join(" ").toLowerCase();

				for (const token of queryTokens) {
					if (idLower === token) score += 12;
					else if (idLower.includes(token)) score += 6;
					if (pathLower.includes(token)) score += 5;
					if (tagsLower.includes(token)) score += 4;
					if (summaryLower.includes(token)) score += 3;
					if (descriptionLower.includes(token)) score += 1;
				}
			}

			if (score > 0) {
				scoredMatches.push({
					operationId: operation.operationId,
					method: operation.method,
					path: operation.path,
					summary: operation.summary,
					tags: operation.tags,
					deprecated: operation.deprecated,
					score,
				});
			}
		}

		scoredMatches.sort(
			(left, right) =>
				right.score - left.score ||
				left.path.localeCompare(right.path) ||
				left.method.localeCompare(right.method),
		);

		return scoredMatches.slice(0, maxResults);
	}

	private loadDocument(openApiDocument: ParsedOpenApiDocument): void {
		for (const [pathTemplate, pathItem] of Object.entries(
			openApiDocument.paths,
		)) {
			if (pathItem === null) {
				continue;
			}
			const { pathLevelParameters, operations } = pathItem;

			for (const { method: loweredMethod, operation } of operations) {
				const operationId =
					operation.operationId !== undefined &&
					operation.operationId.trim() !== ""
						? operation.operationId.trim()
						: `${loweredMethod}_${pathTemplate.replace(/[^a-zA-Z0-9]+/g, "_")}`;

				const indexedOperation: IndexedOpenApiOperation = {
					operationId,
					method: loweredMethod.toUpperCase(),
					path: pathTemplate,
					summary: operation.summary,
					description: operation.description,
					tags: operation.tags,
					deprecated: operation.deprecated,
					parameters: [...pathLevelParameters, ...operation.parameters],
					requestBody: operation.requestBody,
					responses: operation.responses,
				};

				this.operationsById.set(operationId, indexedOperation);
				this.orderedOperations.push(indexedOperation);
			}
		}
	}
}
