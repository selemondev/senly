// Compiler and generator entry; schema declarations use the root `@senly/schema` entry.

export type { BuildSchemaInput } from "./compiler.js";
export {
	buildSchema,
	defineSchema,
	markPluginArtifactsOrphaned,
	ownerLabel,
	toSchemaIR,
} from "./compiler.js";
export type {
	DiffSchemaInput,
	MigrationPlan,
	MigrationRefusal,
	PlannedStatement,
} from "./diff/plan.js";
export { diffSchema, RenameError } from "./diff/plan.js";
export { SchemaError, throwOnErrors } from "./errors/schema-error.js";
export { requiredSessionSQL } from "./generators/literals.js";
export type {
	GenerateSQLInput,
	MysqlEmulatedColumn,
	MysqlEnumDomainCheck,
	MysqlIndexPlan,
	MysqlTablePlan,
} from "./generators/sql.js";
export {
	generateSQL,
	mysqlEmulatesReferentialAction,
	mysqlEnumDomainChecks,
	planMysqlTable,
	renderExpression,
} from "./generators/sql.js";
export type { GenerateTriggersInput } from "./generators/triggers.js";
export {
	generateTriggers,
	MUTATION_GUARD_MESSAGE_PREFIX,
	MUTATION_GUARD_SQLSTATE,
} from "./generators/triggers.js";
export type {
	IntrospectInput,
	LiveColumn,
	LiveConstraint,
	LiveEnum,
	LiveForeignKey,
	LiveIndex,
	LiveSchema,
	LiveTable,
	QueryFn,
} from "./introspect/index.js";
export { introspect } from "./introspect/index.js";
export * from "./ir.js";
export { ownerKey, REGISTRY_TABLE, registrySQL } from "./registry.js";
export { sameColumn, sameTable } from "./validators/equivalence.js";
export {
	IDENTIFIER_MAX_LENGTH,
	isDangerousObjectKey,
	isValidIdentifier,
	quoteIdentifier,
	truncateIdentifier,
	validateIdentifier,
} from "./validators/identifiers.js";
export type {
	DetectionQuery,
	NotInLiveDatabase,
	RefusalRule,
} from "./validators/refusals.js";
export {
	filterVersionedRefusals,
	REFUSAL_RULES,
	refusalActiveAt,
} from "./validators/refusals.js";
