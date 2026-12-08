export interface IndexedOpenApiOperation {
	readonly operationId: string;
	readonly method: string;
	readonly path: string;
	readonly summary: string;
	readonly description: string;
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	readonly parameters: readonly unknown[];
	readonly requestBody?: unknown;
	readonly responses?: Readonly<Record<string, unknown>>;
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

const isRecord = (candidate: unknown): candidate is Record<string, unknown> =>
	typeof candidate === "object" &&
	candidate !== null &&
	!Array.isArray(candidate);

export class OperationIndex {
	private readonly operationsById: Map<string, IndexedOpenApiOperation> =
		new Map();
	private readonly orderedOperations: IndexedOpenApiOperation[] = [];

	public constructor(openApiDocument: unknown) {
		this.loadDocument(openApiDocument);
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
		options: { readonly tag?: string; readonly method?: string; readonly limit?: number } = {},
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
			if (
				requiredMethod !== undefined &&
				operation.method !== requiredMethod
			) {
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

	private loadDocument(openApiDocument: unknown): void {
		if (!isRecord(openApiDocument) || !isRecord(openApiDocument.paths)) {
			return;
		}
		for (const [pathTemplate, pathItem] of Object.entries(
			openApiDocument.paths,
		)) {
			if (!isRecord(pathItem)) {
				continue;
			}
			const pathLevelParameters = Array.isArray(pathItem.parameters)
				? pathItem.parameters
				: [];

			for (const [methodKey, operationObject] of Object.entries(pathItem)) {
				const loweredMethod = methodKey.toLowerCase();
				if (
					!SUPPORTED_HTTP_METHODS.has(loweredMethod) ||
					!isRecord(operationObject)
				) {
					continue;
				}

				const operationId =
					typeof operationObject.operationId === "string" &&
					operationObject.operationId.trim() !== ""
						? operationObject.operationId.trim()
						: `${loweredMethod}_${pathTemplate.replace(/[^a-zA-Z0-9]+/g, "_")}`;

				const operationParameters = Array.isArray(operationObject.parameters)
					? operationObject.parameters
					: [];

				const indexedOperation: IndexedOpenApiOperation = {
					operationId,
					method: loweredMethod.toUpperCase(),
					path: pathTemplate,
					summary:
						typeof operationObject.summary === "string"
							? operationObject.summary
							: "",
					description:
						typeof operationObject.description === "string"
							? operationObject.description
							: "",
					tags: Array.isArray(operationObject.tags)
						? operationObject.tags.filter(
								(tag): tag is string => typeof tag === "string",
							)
						: [],
					deprecated: operationObject.deprecated === true,
					parameters: [...pathLevelParameters, ...operationParameters],
					requestBody: operationObject.requestBody,
					responses: isRecord(operationObject.responses)
						? operationObject.responses
						: undefined,
				};

				this.operationsById.set(operationId, indexedOperation);
				this.orderedOperations.push(indexedOperation);
			}
		}
	}
}
