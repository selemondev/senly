import type { EndpointOptions } from "better-call";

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
