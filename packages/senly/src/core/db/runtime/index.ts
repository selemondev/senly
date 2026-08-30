// Runtime Layer — the abstraction between Senly and a concrete database
// connection. It owns provider detection, dialect information, the compiled
// Portable Schema, and transaction handling, and exposes the connection the
// Query Layer executes against. It implements no CRUD logic.

export type {
	CompiledDrizzleSchema,
	Dialect,
	DrizzleProvider,
	PortableSchemaInput,
} from "./compiler";
// --- PortableSchemaCompiler ------------------------------------------------
// Lowers a Schema IR to executable Drizzle objects (or generated source).
export {
	compileDrizzleSchema,
	generateDrizzleSchemaSource,
	generateRelationsSource,
	providerToDialect,
} from "./compiler";
export type {
	DatabaseConnection,
	DatabaseRuntime,
	DrizzleQueryBuilder,
	DrizzleRow,
	DrizzleTable,
	RuntimeClient,
} from "./database-runtime";
export {
	createDrizzleRuntime,
	type DrizzleRuntimeOptions,
} from "./drizzle-runtime";
export {
	isValidJsIdentifier,
	toCamelIdentifier,
	uniqueIdentifier,
} from "./identifier";
// --- IR validation + identifier helpers ------------------------------------
export { validateIR } from "./ir-validation";
export {
	createMySqlRuntime,
	type MySqlPool,
	type MySqlRuntimeOptions,
} from "./mysql-runtime";
export {
	createPostgresRuntime,
	type PostgresRuntimeOptions,
} from "./postgres-runtime";
export type { DetectedProvider } from "./provider";
// --- ProviderResolver ------------------------------------------------------
export { detectProvider, resolveProvider } from "./provider";
