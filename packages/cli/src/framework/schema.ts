export interface JsonSchema {
	type?:
		| "string"
		| "number"
		| "integer"
		| "boolean"
		| "null"
		| "object"
		| "array";
	description?: string;
	enum?: readonly (string | number | boolean | null)[];
	items?: JsonSchema;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	anyOf?: JsonSchema[];
	additionalProperties?: boolean | JsonSchema;
	"x-optional"?: true;
}

export const t = {
	string: (description?: string): JsonSchema => ({
		type: "string",
		description,
	}),
	number: (description?: string): JsonSchema => ({
		type: "number",
		description,
	}),
	integer: (description?: string): JsonSchema => ({
		type: "integer",
		description,
	}),
	boolean: (description?: string): JsonSchema => ({
		type: "boolean",
		description,
	}),
	any: (description?: string): JsonSchema => ({ description }),
	enum: (
		values: readonly (string | number | boolean)[],
		description?: string,
	): JsonSchema => ({ enum: values, description }),
	array: (items: JsonSchema, description?: string): JsonSchema => ({
		type: "array",
		items,
		description,
	}),
	nullable: (schema: JsonSchema): JsonSchema => ({
		anyOf: [schema, { type: "null" }],
	}),
	optional: (schema: JsonSchema): JsonSchema => ({
		...schema,
		"x-optional": true,
	}),
	object: (
		properties: Record<string, JsonSchema>,
		description?: string,
	): JsonSchema => {
		const required: string[] = [];
		const cleaned: Record<string, JsonSchema> = {};
		for (const [key, schema] of Object.entries(properties)) {
			const { "x-optional": optional, ...rest } = schema;
			if (optional !== true) required.push(key);
			cleaned[key] = rest;
		}
		return {
			type: "object",
			description,
			properties: cleaned,
			required,
			additionalProperties: false,
		};
	},
};
