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
		"text/csv"?: { schema?: BetterCallOpenAPISchema };
		"text/html"?: { schema?: BetterCallOpenAPISchema };
		"application/pdf"?: { schema: { type: "string"; format: "binary" } };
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

export const dunningOverrideOpenApi = (
	options: { nullable?: boolean } = {},
) => ({
	type: "object" as const,
	additionalProperties: false,
	description:
		"Dunning schedule for this object. Fields left out inherit the instance dunning setting. A subscription override wins over its product override.",
	properties: {
		retryDelaysDays: {
			type: "array" as const,
			minItems: 1,
			maxItems: 8,
			items: { type: "integer" as const, minimum: 1, maximum: 30 },
			description: "Days between payment retries, one entry per retry.",
		},
		retryHours: {
			type: "object" as const,
			required: ["start", "end"],
			properties: {
				start: { type: "integer" as const, minimum: 0, maximum: 24 },
				end: { type: "integer" as const, minimum: 0, maximum: 24 },
			},
			description:
				"Local hours in which a retry prompt is sent. end is after start.",
		},
		spreadMinutes: {
			type: "integer" as const,
			minimum: 0,
			description:
				"Minutes over which prompt times are spread, at most the length of retryHours in minutes.",
		},
		paydayWindow: {
			oneOf: [
				{
					type: "object" as const,
					required: ["fromDay", "toDay"],
					properties: {
						fromDay: { type: "integer" as const, minimum: 1, maximum: 31 },
						toDay: { type: "integer" as const, minimum: 1, maximum: 31 },
					},
				},
				{ type: "boolean" as const, enum: [false] },
			],
			description: "Days of the month preferred for retry prompts, or false.",
		},
		emails: {
			type: "object" as const,
			additionalProperties: false,
			properties: {
				paymentFailed: { type: "boolean" as const },
				retryUpcoming: {
					oneOf: [
						{ type: "boolean" as const },
						{
							type: "object" as const,
							required: ["leadHours"],
							properties: {
								leadHours: {
									type: "integer" as const,
									minimum: 1,
									maximum: 168,
								},
							},
						},
					],
				},
				unpaid: { type: "boolean" as const },
			},
		},
		invoiceReminders: {
			type: "object" as const,
			required: ["offsetsDays", "uncollectibleAfterDays"],
			properties: {
				offsetsDays: {
					type: "array" as const,
					minItems: 1,
					maxItems: 10,
					items: { type: "integer" as const, minimum: -30, maximum: 30 },
				},
				uncollectibleAfterDays: {
					type: "integer" as const,
					maximum: 90,
				},
			},
		},
		endAction: {
			type: "string" as const,
			enum: ["UNPAID", "CANCEL", "PAST_DUE"],
			description:
				"What happens after the last retry fails: UNPAID marks the subscription UNPAID, CANCEL cancels it and marks its open invoice uncollectible, PAST_DUE leaves it PAST_DUE with no further retries.",
		},
	},
	...options,
});
