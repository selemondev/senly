/**
 * Public Drizzle integration for schema compilation, runtime detection, and database queries.
 */

export { DrizzleAdapterError } from "@senly/errors";
export type { DrizzleAdapterErrorCode } from "@senly/errors/types";
export type {
	CompiledDrizzleSchema,
	DatabaseRuntime,
	DetectedProvider,
	Dialect,
	DrizzleProvider,
	DrizzleRuntimeOptions,
	PortableSchemaInput,
	RuntimeClient,
} from "@/core/db/runtime";
export {
	compileDrizzleSchema,
	createDrizzleRuntime,
	detectProvider,
	generateDrizzleSchemaSource,
	generateRelationsSource,
	isValidJsIdentifier,
	providerToDialect,
	resolveProvider,
	toCamelIdentifier,
	uniqueIdentifier,
	validateIR,
} from "@/core/db/runtime";
export type { DB, DrizzleAdapterConfig } from "./adapter";
export { drizzleAdapter } from "./adapter";
