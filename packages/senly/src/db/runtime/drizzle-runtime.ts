import type { SchemaInput } from "@senly/schema/engine";

import type { CompiledDrizzleSchema, DrizzleProvider } from "./compiler";
import { compileDrizzleSchema, providerToDialect } from "./compiler";
import type {
	DatabaseConnection,
	DatabaseRuntime,
	RuntimeClient,
} from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { toDrizzleIR } from "./drizzle-ir";
import { resolveProvider } from "./provider";

export interface DrizzleRuntimeOptions {
	/**
	 * Explicit provider. When omitted, the provider is detected from the
	 * connection (pg vs mysql2 style clients).
	 */
	provider?: DrizzleProvider;

	/**
	 * A precompiled Drizzle schema object — typically the schema the Senly CLI
	 * generates from the Portable Schema and the application imports at runtime.
	 */
	schema?: Record<string, unknown>;

	/**
	 * A Portable Schema compiled to a Drizzle schema when the runtime is
	 * constructed. Accepts the canonical Portable Schema (DSL input or Schema
	 * IR) — lowered via `toDrizzleIR` — or an already-lowered Drizzle IR.
	 */
	portableSchema?: SchemaIR | SchemaInput;
}

const isDrizzleIR = (value: SchemaIR | SchemaInput): value is SchemaIR =>
	typeof value === "object" && value !== null && "irVersion" in value;

/**
 * Create a {@link DatabaseRuntime} backed by Drizzle.
 *
 * The runtime resolves the provider/dialect, compiles the Portable Schema when
 * given one, and binds transactions to a child runtime — without ever
 * implementing CRUD. The Query Layer consumes the result.
 */
export const createDrizzleRuntime = (
	connection: DatabaseConnection,
	options: DrizzleRuntimeOptions = {},
): DatabaseRuntime => {
	const provider = resolveProvider(connection, options.provider);
	const dialect = providerToDialect(provider);

	// The single boundary where an arbitrary driver is narrowed to the
	// structural surface the Query Layer relies on.
	const client = connection as RuntimeClient;

	const compiledSchema: CompiledDrizzleSchema | null = options.portableSchema
		? compileDrizzleSchema(
				provider,
				isDrizzleIR(options.portableSchema)
					? options.portableSchema
					: toDrizzleIR(options.portableSchema, { dialect }),
			)
		: null;

	const explicitSchema = options.schema ?? compiledSchema?.schema;

	const isPostgres = dialect === "postgres";

	const bind = (target: RuntimeClient): DatabaseRuntime => ({
		provider,
		dialect,
		supportsReturning: isPostgres,
		supportsUUIDs: isPostgres,
		supportsArrays: isPostgres,
		client: target,
		compiledSchema,
		schemaSource: () => explicitSchema ?? target._?.fullSchema,
		transaction: async (run) => {
			if (typeof target.transaction !== "function") return run(bind(target));
			return target.transaction((tx: RuntimeClient) => run(bind(tx)));
		},
	});

	return bind(client);
};
