import { createDatabaseLane } from "../lanes/database";
import type { DatabaseLane } from "../lanes/database";
import { createDomainLane, domainRoutes } from "../lanes/domain";
import type { DomainRoute, DomainWriteCallables } from "../lanes/domain";
import { createJobsLane, jobsRoutes, resolveJobsQueues } from "../lanes/jobs";
import type { JobsRouteHandlers } from "../lanes/jobs";
import { createReferenceLane } from "../lanes/reference";
import type {
	ReferenceContext,
	ReferenceLane,
	ReferenceRequestHandler,
} from "../lanes/reference";
import { createSystemLane } from "../lanes/system";
import type { SystemRoute } from "../lanes/system";
import type { StudioEnvironment } from "./handshake";
import { StudioInstanceError } from "./instance-error";

export type StudioInstance = {
	options: {
		appName?: string;
		plugins?: readonly { id: string; cloudflare?: unknown }[];
		version?: string;
		database?: unknown;
		testClocks?: boolean;
		billingTimeZone?: string;
		telemetry?: unknown;
	};
	handler?: ReferenceRequestHandler | undefined;
	$schema?: {
		schemaVersion?: string;
		tables?: ReadonlyArray<{ name: string }>;
	};
	$context?: Promise<ReferenceContext>;
	$api?: DomainWriteCallables;
	$queues?: Promise<object | undefined>;
};

export type StudioLanes = {
	database: DatabaseLane;
	reference: ReferenceLane;
	domain: DomainRoute[];
	system: { routes: SystemRoute[] };
	jobs: JobsRouteHandlers;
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

export const testClocksEnabled = (instance: StudioInstance): boolean =>
	instance.options.testClocks === true &&
	instance.$api?.testClocks !== undefined;

const DEFAULT_BILLING_TIME_ZONE = "Africa/Nairobi";

export const billingTimeZoneOf = (instance: StudioInstance): string => {
	const zone = instance.options.billingTimeZone;
	if (zone === undefined) return DEFAULT_BILLING_TIME_ZONE;
	try {
		return new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
		}).resolvedOptions().timeZone;
	} catch {
		return DEFAULT_BILLING_TIME_ZONE;
	}
};

export const createStudioLanes = (input: {
	instance: StudioInstance;
	environment: StudioEnvironment;
	apiVersion: string;
	readOnly: boolean;
	source: string;
}): StudioLanes => {
	const { instance, source } = input;
	const missingContext = (consequence: string): Promise<never> =>
		Promise.reject(
			new StudioInstanceError(
				`${source} exports a senly instance without a \`$context\`, so ${consequence}.`,
			),
		);

	const database = createDatabaseLane({
		database: instance.options.database,
		schemaIR: instance.$schema,
		// The console borrows the application's pool. Even a write to an
		// unrelated table can reach billing rows via triggers or cascades.
		readOnly: true,
	});

	const reference = createReferenceLane({
		ctxPromise:
			instance.$context ?? missingContext("its endpoint tree cannot be read"),
		handler: instance.handler,
		options: {
			pinnedVersion: input.apiVersion,
			readOnly: input.readOnly,
			playground: input.environment === "development",
		},
	});

	const domainLane = createDomainLane({
		ctxPromise:
			instance.$context ?? missingContext("its senly objects cannot be read"),
		api: instance.$api ?? null,
	});

	const system = createSystemLane({
		ctxPromise:
			instance.$context ??
			missingContext("its runtime events cannot be streamed"),
	});

	const jobs = createJobsLane({ queuesPromise: resolveJobsQueues(instance) });

	return {
		database,
		reference,
		domain: domainRoutes(domainLane),
		system,
		jobs: jobsRoutes(jobs),
	};
};
