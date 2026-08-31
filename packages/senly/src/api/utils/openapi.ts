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

export type SenlyOpenAPI = Omit<
	BetterCallOpenAPI,
	"parameters" | "responses"
> & {
	parameters?: Array<Record<string, unknown>>;
	responses?: Record<
		string,
		BetterCallOpenAPIResponse & {
			headers?: Record<string, unknown>;
		}
	>;
};

export const openapi = (schema: SenlyOpenAPI): BetterCallOpenAPI =>
	schema as BetterCallOpenAPI;
