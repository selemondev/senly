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
	provider?: DrizzleProvider;

	schema?: Record<string, unknown>;

	portableSchema?: SchemaIR | SchemaInput;
}

const isDrizzleIR = (value: SchemaIR | SchemaInput): value is SchemaIR =>
	typeof value === "object" && value !== null && "irVersion" in value;

export const createDrizzleRuntime = (
	connection: DatabaseConnection,
	options: DrizzleRuntimeOptions = {},
): DatabaseRuntime => {
	const provider = resolveProvider(connection, options.provider);
	const dialect = providerToDialect(provider);

	// The one place an arbitrary driver is narrowed to the surface the query layer uses.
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
			return target.transaction(
				(tx: RuntimeClient) => run(bind(tx)),
				isPostgres ? undefined : { isolationLevel: "read committed" },
			);
		},
	});

	return bind(client);
};
