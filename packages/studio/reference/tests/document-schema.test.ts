import { describe, expect, it } from "vitest";

import { openApiDocumentSchema } from "../src/lib/connector.ts";

/**
 * The parsed document is forwarded whole to the renderer, which resolves
 * `$ref` pointers by looking them up in that same object. So validation that
 * drops a branch produces a document that is valid and unrenderable — which
 * is what happened: a strict object deleted `components`, every request-body
 * ref dangled, and the throw unmounted the page.
 */
const document = {
	openapi: "3.1.0",
	info: {
		title: "Acme Payments API",
		version: "2026-08-27",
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

/** Walks a `#/a/b/c` pointer the way the renderer's proxy does. */
const resolvePointer = (root: unknown, pointer: string): unknown => {
	let node = root;
	for (const segment of pointer.replace(/^#\//, "").split("/")) {
		if (typeof node !== "object" || node === null || !(segment in node)) {
			return undefined;
		}
		const record: Record<string, unknown> = { ...node };
		node = record[segment];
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
				info: { title: "Acme", version: "2026-08-27" },
			}),
		).toThrow();
	});
});
