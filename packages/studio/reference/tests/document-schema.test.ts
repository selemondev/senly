import { describe, expect, it } from "vitest";
import * as z from "zod";

import {
	type OpenApiDocument,
	openApiDocumentSchema,
} from "../src/lib/connector.ts";

const document = {
	openapi: "3.1.0",
	info: {
		title: "Acme Payments API",
		version: "2026-11-26",
		license: { name: "MIT" },
	},
	tags: [{ name: "Agents", externalDocs: { url: "https://example.test" } }],
	paths: {
		"/agents/identities": {
			post: {
				operationId: "createAgentIdentity",
				requestBody: {
					content: {
						"application/json": {
							schema: {
								$ref: "#/components/schemas/AgentIdentityCreateRequest",
							},
						},
					},
				},
			},
		},
	},
	components: {
		schemas: {
			AgentIdentityCreateRequest: {
				type: "object",
				properties: { name: { type: "string" } },
			},
		},
	},
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(jsonValueSchema),
		z.record(z.string(), jsonValueSchema),
	]),
);

const resolvePointer = (
	root: OpenApiDocument,
	pointer: string,
): JsonValue | undefined => {
	let node: JsonValue | undefined = jsonValueSchema.parse(root);
	for (const segment of pointer.replace(/^#\//, "").split("/")) {
		if (node === null || node === undefined || !(node instanceof Object)) {
			return undefined;
		}
		if (Array.isArray(node)) {
			const index = Number(segment);
			node = Number.isInteger(index) ? node[index] : undefined;
		} else {
			node = Object.hasOwn(node, segment) ? node[segment] : undefined;
		}
	}
	return node;
};

describe("openApiDocumentSchema", () => {
	it("keeps the branch that request-body refs point at", () => {
		const parsed = openApiDocumentSchema.parse(document);

		expect(
			resolvePointer(parsed, "#/components/schemas/AgentIdentityCreateRequest"),
		).toEqual({ type: "object", properties: { name: { type: "string" } } });
	});

	it("keeps the keys it does not model inside the ones it does", () => {
		const parsed = openApiDocumentSchema.parse(document);

		expect(resolvePointer(parsed, "#/info/license/name")).toBe("MIT");
		expect(resolvePointer(parsed, "#/tags/0/externalDocs/url")).toBe(
			"https://example.test",
		);
	});

	it("still rejects a document with no paths", () => {
		expect(() =>
			openApiDocumentSchema.parse({
				openapi: "3.1.0",
				info: { title: "Acme", version: "2026-11-26" },
			}),
		).toThrow();
	});
});
