import { createDatabaseLane } from "../lanes/database";
import type { DatabaseLane } from "../lanes/database";
import { createDomainLane, domainRoutes } from "../lanes/domain";
import type { DomainRoute, DomainWriteCallables } from "../lanes/domain";
import { createReferenceLane } from "../lanes/reference";
import type { ReferenceContext, ReferenceLane } from "../lanes/reference";
import { createSystemLane } from "../lanes/system";
import type { SystemRoute } from "../lanes/system";
import { StudioInstanceError } from "./instance-error";

// The app's @senly/core can differ from studio's, so these fields are typed structurally and read off the imported instance.
export type StudioInstance = {
	options: { appName?: string; version?: string; database?: unknown };
	$schema?: {
		schemaVersion?: string;
		tables?: ReadonlyArray<{ name: string }>;
	};
	$context?: Promise<ReferenceContext>;
	/** Optional because the app's @senly/core may predate it; reads must still work without it. */
	$api?: DomainWriteCallables;
};

export type StudioLanes = {
	database: DatabaseLane;
	reference: ReferenceLane;
	domain: DomainRoute[];
	system: { routes: SystemRoute[] };
};

export const resolveApiVersion = (instance: StudioInstance): string => {
	const version = instance.options.version ?? instance.$schema?.schemaVersion;
	if (version === undefined) {
		throw new StudioInstanceError(
			"Could not resolve the booted instance's api version: neither options.version nor $schema.schemaVersion is present.",
		);
	}
	return version;
};

export const createStudioLanes = (input: {
	instance: StudioInstance;
	apiVersion: string;
	readOnly: boolean;
	/** Names the instance in the errors a lane answers when its `$context` is missing. */
	source: string;
}): StudioLanes => {
	const { instance, source } = input;
	const missingContext = (consequence: string): Promise<never> =>
		Promise.reject(
			new StudioInstanceError(
				`${source} exports a senly instance without a \`$context\`, so ${consequence}.`,
			),
		);

	// `options.database` is the caller's original driver, the only raw-read handle a booted instance keeps.
	const database = createDatabaseLane({
		database: instance.options.database,
		schemaIR: instance.$schema,
		readOnly: input.readOnly,
	});

	// Handed over unawaited so a context that never boots fails only the reference routes, with `no_reference`.
	const reference = createReferenceLane({
		ctxPromise:
			instance.$context ?? missingContext("its endpoint tree cannot be read"),
		options: { pinnedVersion: input.apiVersion },
	});

	// Same for the domain lane: a missing context degrades its routes to `domain_unavailable`.
	const domainLane = createDomainLane({
		ctxPromise:
			instance.$context ?? missingContext("its senly objects cannot be read"),
		api: instance.$api ?? null,
	});

	// Same for the system lane: only its events tail needs the context, and it degrades to `no_context`.
	const system = createSystemLane({
		ctxPromise:
			instance.$context ??
			missingContext("its runtime events cannot be streamed"),
	});

	return {
		database,
		reference,
		domain: domainRoutes(domainLane),
		system,
	};
};
