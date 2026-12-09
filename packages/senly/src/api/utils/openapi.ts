import type { EndpointOptions } from "better-call";

import type { PublicIdPrefix } from "@/core/db/utils";
import { publicIdPattern } from "@/core/utils/public-id";

export type BetterCallOpenAPI = NonNullable<
	NonNullable<EndpointOptions["metadata"]>["openapi"]
>;

export type BetterCallOpenAPIResponse = NonNullable<
	BetterCallOpenAPI["responses"]
>[string];

export type BetterCallOpenAPISchema = NonNullable<
	NonNullable<BetterCallOpenAPIResponse["content"]>["application/json"]
>["schema"];

export type OpenApiJsonValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| readonly OpenApiJsonValue[]
	| { readonly [key: string]: OpenApiJsonValue };

export interface OpenApiJsonObject {
	[key: string]: OpenApiJsonValue;
}

export type SenlyOpenAPIMediaType = {
	schema: BetterCallOpenAPISchema;
	example?: OpenApiJsonValue;
};

export type SenlyOpenAPIHeader = {
	description?: string;
	required?: boolean;
	deprecated?: boolean;
	schema?: OpenApiJsonObject;
	example?: OpenApiJsonValue;
};

export type SenlyOpenAPIParameter = {
	name: string;
	in: string;
	required?: boolean;
	deprecated?: boolean;
	description?: string;
	schema?: OpenApiJsonObject;
	example?: OpenApiJsonValue;
};

export type SenlyOpenAPIResponse = Omit<
	BetterCallOpenAPIResponse,
	"content"
> & {
	headers?: Record<string, SenlyOpenAPIHeader>;
	content?: {
		"application/json"?: SenlyOpenAPIMediaType;
		"text/plain"?: { schema?: BetterCallOpenAPISchema };
		"text/csv"?: { schema?: BetterCallOpenAPISchema };
		"text/html"?: { schema?: BetterCallOpenAPISchema };
		"application/pdf"?: { schema: { type: "string"; format: "binary" } };
	};
};

export type SenlyOpenAPI = Omit<
	BetterCallOpenAPI,
	"parameters" | "requestBody" | "responses"
> & {
	parameters?: Array<SenlyOpenAPIParameter>;
	requestBody?: {
		content: {
			"application/json": SenlyOpenAPIMediaType;
		};
	};
	requestBodyExample?: OpenApiJsonValue;
	responses?: Record<string, SenlyOpenAPIResponse>;
};

export const openapi = (schema: SenlyOpenAPI): BetterCallOpenAPI => {
	// SAFETY: SenlyOpenAPI extends BetterCallOpenAPI with media types, headers, and parameter metadata consumed by OpenAPI generation.
	return schema as BetterCallOpenAPI;
};

const EXAMPLE_UUID = "0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e";

export const publicIdOpenApi = (
	prefix: PublicIdPrefix,
	options: { description?: string; nullable?: boolean } = {},
) => ({
	type: "string" as const,
	pattern: publicIdPattern(prefix),
	example: `${prefix}_${EXAMPLE_UUID}`,
	...options,
});

/** Returns the example `publicIdOpenApi` shows for a schema whose pattern is a public id pattern. */
export const publicIdExample = (pattern: string): string | undefined => {
	const prefix = /^\^([a-z0-9]+)_/.exec(pattern)?.[1];
	return prefix && pattern === publicIdPattern(prefix)
		? `${prefix}_${EXAMPLE_UUID}`
		: undefined;
};

export const idempotencyKeyParameter = (required: boolean) => ({
	name: "Idempotency-Key",
	in: "header",
	required,
	description:
		"Unique key for this request, at most 255 characters, such as a UUID. A retry with the same key and body within 24 hours returns the first response. The same key with a different body returns 422 IDEMPOTENCY_KEY_REUSE. A retry while the first request is still running returns 409 IDEMPOTENCY_IN_PROGRESS for up to 5 minutes.",
	schema: { type: "string", maxLength: 255 },
});
