import type { EndpointOptions } from "better-call";

import type { PREFIXES } from "@/core/db/utils";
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

export type SenlyOpenAPIMediaType = {
	schema: BetterCallOpenAPISchema;
	example?: unknown;
};

export type SenlyOpenAPIResponse = Omit<
	BetterCallOpenAPIResponse,
	"content"
> & {
	headers?: Record<string, unknown>;
	content?: {
		"application/json"?: SenlyOpenAPIMediaType;
		"text/plain"?: { schema?: BetterCallOpenAPISchema };
		"text/html"?: { schema?: BetterCallOpenAPISchema };
	};
};

export type SenlyOpenAPI = Omit<
	BetterCallOpenAPI,
	"parameters" | "requestBody" | "responses"
> & {
	parameters?: Array<Record<string, unknown>>;
	requestBody?: {
		content: {
			"application/json": SenlyOpenAPIMediaType;
		};
	};
	responses?: Record<string, SenlyOpenAPIResponse>;
};

export const openapi = (schema: SenlyOpenAPI): BetterCallOpenAPI =>
	schema as BetterCallOpenAPI;

const EXAMPLE_UUID = "0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e";

/** A prefixed public id field, documented with the pattern `publicIdSchema` validates. */
export const publicIdOpenApi = (
	prefix: (typeof PREFIXES)[keyof typeof PREFIXES],
	options: { description?: string; nullable?: boolean } = {},
) => ({
	type: "string" as const,
	pattern: publicIdPattern(prefix),
	example: `${prefix}_${EXAMPLE_UUID}`,
	...options,
});
