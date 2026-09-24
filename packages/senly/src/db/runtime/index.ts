// Runtime Layer: provider detection, dialect information, the compiled schema,
// and transactions for a concrete connection. It implements no CRUD logic.

export type {
	CompiledDrizzleSchema,
	Dialect,
	DrizzleProvider,
	PortableSchemaInput,
} from "./compiler";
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
export { detectProvider, resolveProvider } from "./provider";
