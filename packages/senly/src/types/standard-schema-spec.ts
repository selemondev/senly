export interface StandardTypedV1<Input = unknown, Output = Input> {
	readonly "~standard": StandardTypedV1.Props<Input, Output>;
}

export declare namespace StandardTypedV1 {
	export interface Props<Input = unknown, Output = Input> {
		readonly version: 1;
		readonly vendor: string;
		readonly types?: Types<Input, Output> | undefined;
	}

	export interface Types<Input = unknown, Output = Input> {
		readonly input: Input;
		readonly output: Output;
	}

	export type InferInput<Schema extends StandardTypedV1> = NonNullable<
		Schema["~standard"]["types"]
	>["input"];

	export type InferOutput<Schema extends StandardTypedV1> = NonNullable<
		Schema["~standard"]["types"]
	>["output"];
}

export interface StandardSchemaV1<Input = unknown, Output = Input> {
	readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}

export declare namespace StandardSchemaV1 {
	export interface Props<
		Input = unknown,
		Output = Input,
	> extends StandardTypedV1.Props<Input, Output> {
		readonly validate: (
			value: unknown,
			options?: StandardSchemaV1.Options | undefined,
		) => Result<Output> | Promise<Result<Output>>;
	}

	export type Result<Output> = SuccessResult<Output> | FailureResult;

	export interface SuccessResult<Output> {
		readonly value: Output;
		/** A falsy value for `issues` indicates success. */
		readonly issues?: undefined;
	}

	export interface Options {
		readonly libraryOptions?: Record<string, unknown> | undefined;
	}

	export interface FailureResult {
		readonly issues: ReadonlyArray<Issue>;
	}

	export interface Issue {
		readonly message: string;
		readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
	}

	export interface PathSegment {
		readonly key: PropertyKey;
	}

	export interface Types<
		Input = unknown,
		Output = Input,
	> extends StandardTypedV1.Types<Input, Output> {}

	export type InferInput<Schema extends StandardTypedV1> =
		StandardTypedV1.InferInput<Schema>;

	export type InferOutput<Schema extends StandardTypedV1> =
		StandardTypedV1.InferOutput<Schema>;
}

export interface StandardJSONSchemaV1<Input = unknown, Output = Input> {
	readonly "~standard": StandardJSONSchemaV1.Props<Input, Output>;
}

export declare namespace StandardJSONSchemaV1 {
	export interface Props<
		Input = unknown,
		Output = Input,
	> extends StandardTypedV1.Props<Input, Output> {
		readonly jsonSchema: StandardJSONSchemaV1.Converter;
	}

	export interface Converter {
		/** Converts the input type to JSON Schema. May throw if conversion is not supported. */
		readonly input: (
			options: StandardJSONSchemaV1.Options,
		) => Record<string, unknown>;
		/** Converts the output type to JSON Schema. May throw if conversion is not supported. */
		readonly output: (
			options: StandardJSONSchemaV1.Options,
		) => Record<string, unknown>;
	}

	/**
	 * The target version of the generated JSON Schema.
	 *
	 * It is *strongly recommended* that implementers support `"draft-2020-12"` and `"draft-07"`, as they are both in wide use. All other targets can be implemented on a best-effort basis. Libraries should throw if they don't support a specified target.
	 *
	 * The `"openapi-3.0"` target is intended as a standardized specifier for OpenAPI 3.0 which is a superset of JSON Schema `"draft-04"`.
	 */
	export type Target =
		| "draft-2020-12"
		| "draft-07"
		| "openapi-3.0"
		// Accepts any string for future targets while preserving autocomplete
		| ({} & string);

	export interface Options {
		/** Specifies the target version of the generated JSON Schema. Support for all versions is on a best-effort basis. If a given version is not supported, the library should throw. */
		readonly target: Target;

		readonly libraryOptions?: Record<string, unknown> | undefined;
	}

	export interface Types<
		Input = unknown,
		Output = Input,
	> extends StandardTypedV1.Types<Input, Output> {}

	export type InferInput<Schema extends StandardTypedV1> =
		StandardTypedV1.InferInput<Schema>;

	export type InferOutput<Schema extends StandardTypedV1> =
		StandardTypedV1.InferOutput<Schema>;
}
