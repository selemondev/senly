// Drizzle integration for Senly's database layer.
//
//   Portable Schema (IR)  →  Runtime Layer  →  Query Layer  →  Database API
//
// This package provides:
//   • drizzleAdapter (Query Layer) — the stable public entry returning a DBAdapter
//   • re-exports of the Runtime Layer (DrizzleRuntime, PortableSchemaCompiler,
//     ProviderResolver) for callers that historically imported them from here.

// --- Errors ---------------------------------------------------------------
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
// --- Runtime Layer (re-exported for API stability) -------------------------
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
// --- Query Layer (public entry) -------------------------------------------
export { drizzleAdapter } from "./adapter";
