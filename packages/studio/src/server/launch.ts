import { createDatabaseLane } from "../lanes/database";
import { createDomainLane, domainRoutes } from "../lanes/domain";
import type { DomainWriteCallables } from "../lanes/domain";
import { createReferenceLane } from "../lanes/reference";
import type { ReferenceContext } from "../lanes/reference";
import { createSystemLane } from "../lanes/system";
import { CONNECTOR_VERSION } from "../version";
import { buildHandshake, startStudioConnector } from "./connector";
import type { HandshakeInfo } from "./connector";
// The classifier comes from the handshake module directly rather than through
// the connector's re-export barrel: it is flag logic, and the connector is
// only a consumer of the value it feeds.
import { resolveEnvironment } from "./handshake";
import type { StudioEnvironment } from "./handshake";
import { resolveInstance, StudioInstanceError } from "./instance";
import type { ResolvedInstance } from "./instance";
import { createRpcJournal } from "./journal";
import { generatePairingToken } from "./security";

export class StudioFlagError extends Error {}

export type StudioFlags = {
	instancePath?: string;
	port?: number;
	host?: string;
	open: boolean;
	readOnly: boolean;
	/**
	 * Port of a local Vite dev server running the Studio UI from source. Set
	 * it and the CLI prints a pairing URL for that server, so working on the
	 * UI does not mean hand-splicing the run's token into a localhost URL.
	 */
	devUiPort?: number;
};

export const DEV_UI_DEFAULT_PORT = 4400;

const USAGE =
	"usage: senly-studio [instance-path] [--instance <path>] [--port 4983-4993] [--host <host>] [--no-open] [--read-only] [--dev-ui [port]]";

export const parseStudioFlags = (args: string[]): StudioFlags => {
	const flags: StudioFlags = { open: true, readOnly: false };
	let positionalPath: string | undefined;
	let instanceFlagPath: string | undefined;
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === undefined) continue;
		const next = (): string => {
			const value = args[index + 1];
			if (value === undefined)
				throw new StudioFlagError(`${arg} requires a value. ${USAGE}`);
			index++;
			return value;
		};
		if (arg === "--port") {
			const raw = next();
			const port = Number.parseInt(raw, 10);
			if (Number.isNaN(port))
				throw new StudioFlagError(
					`--port must be numeric, got '${raw}'. ${USAGE}`,
				);
			flags.port = port;
		} else if (arg === "--instance") {
			instanceFlagPath = next();
		} else if (arg === "--host") {
			flags.host = next();
		} else if (arg === "--no-open") {
			flags.open = false;
		} else if (arg === "--read-only") {
			flags.readOnly = true;
		} else if (arg === "--dev-ui") {
			// The port is optional, so the next argument is consumed only when it
			// is a bare number — `--dev-ui ./app.ts` must keep the instance path.
			const candidate = args[index + 1];
			if (candidate !== undefined && /^\d+$/.test(candidate)) {
				flags.devUiPort = Number.parseInt(candidate, 10);
				index++;
			} else {
				flags.devUiPort = DEV_UI_DEFAULT_PORT;
			}
		} else if (arg.startsWith("-")) {
			throw new StudioFlagError(`unknown flag '${arg}'. ${USAGE}`);
		} else if (positionalPath === undefined) {
			positionalPath = arg;
		} else {
			throw new StudioFlagError(`unexpected argument '${arg}'. ${USAGE}`);
		}
	}
	flags.instancePath = positionalPath ?? instanceFlagPath;
	return flags;
};

/**
 * `--read-only` is the default outside Development
 * (spec, "Hosted-UI hardening, staged"). An explicit `--read-only` always
 * wins; otherwise the connector is writable only in Development.
 *
 * `"unknown"` is deliberately not Development, so an environment we could
 * not classify resolves read-only. The alternative — treating an
 * unrecognised NODE_ENV as development — means one typo in a deploy script
 * hands a hosted UI write access to a live ledger.
 */
export const resolveReadOnly = (input: {
	flag: boolean;
	environment: StudioEnvironment | "unknown";
}): boolean => input.flag || input.environment !== "development";

export type StudioSession = {
	url: string;
	pairingUrl: string;
	/** Pairing URL for a local dev-server UI; set only with `--dev-ui`. */
	devPairingUrl?: string;
	handshake: HandshakeInfo;
	stop(): Promise<void>;
};

// The booted instance carries its resolved api version in two places: an
// explicit `options.version`, or — when the app set none — the default its own
// @senly/core copy stamped onto `$schema.schemaVersion` at createSenly time
// (packages/senly/src/init/base.ts). Studio's bundled @senly/core can be a
// different release than the app's, so the fallback reads the imported
// instance, never studio's own copy.
// `$schema` is the instance's compiled SchemaIR; the lane only needs the
// declared table names, to mark which tables Senly owns.
// `$context` is the booted PaymentContext, which createSenly exposes as a
// promise. It is typed here as studio's own `ReferenceContext` (the shape the
// bundled generator needs) rather than re-declared: the app's copy of
// @senly/core may be a different release, and what matters is that the object
// structurally carries what generation reads.
type VersionedInstance = ResolvedInstance["instance"] & {
	$schema?: {
		schemaVersion?: string;
		tables?: ReadonlyArray<{ name: string }>;
	};
	$context?: Promise<ReferenceContext>;
	/**
	 * The params-aware callable tree. Optional for the same reason the two
	 * above are: the app's @senly/core may predate it, and an instance without
	 * it must still get a connector whose reads all work.
	 */
	$api?: DomainWriteCallables;
};

const resolveApiVersion = (instance: VersionedInstance): string => {
	const version = instance.options.version ?? instance.$schema?.schemaVersion;
	if (version === undefined) {
		throw new StudioInstanceError(
			"Could not resolve the booted instance's api version: neither options.version nor $schema.schemaVersion is present.",
		);
	}
	return version;
};

export const launchStudio = async (input: {
	flags: StudioFlags;
	cwd: string;
	env: NodeJS.ProcessEnv;
	pickPort(preferred?: number): Promise<number>;
	openBrowser(url: string): Promise<void>;
}): Promise<StudioSession> => {
	// The worker/scheduler boot gate reads process.env live, so the studio
	// sentinel must be set there too — a library caller may pass a detached
	// env object the gate would never see. Studio processes are single-tenant
	// (one instance per process), so the sentinel stays set for the process
	// lifetime. resolveInstance also writes it onto the injected env, before
	// the app module's createSenly boot runs at import time.
	process.env.SENLY_STUDIO = "1";
	const resolved = await resolveInstance({
		cwd: input.cwd,
		instancePath: input.flags.instancePath,
		env: input.env,
	});

	const instance: VersionedInstance = resolved.instance;
	const port = await input.pickPort(input.flags.port);
	const token = generatePairingToken();
	const apiVersion = resolveApiVersion(instance);
	// Resolved once, here: the handshake is what every consumer reads the
	// value from (the shell badge, the banner, and the connector's own
	// mutation gate via `ctx.handshake.readOnly`), so the raw flag must not
	// reach any of them.
	const environment = resolveEnvironment(input.env.NODE_ENV);
	const readOnly = resolveReadOnly({
		flag: input.flags.readOnly,
		environment,
	});
	const handshake = buildHandshake({
		connectorVersion: CONNECTOR_VERSION,
		apiVersion,
		appName: instance.options.appName ?? "Senly",
		nodeEnv: input.env.NODE_ENV,
		readOnly,
	});

	// `options.database` is the caller's original driver object, preserved
	// verbatim by createPaymentContext — the only raw-read handle a booted
	// instance leaves behind.
	const database = createDatabaseLane({
		database: instance.options.database,
		schemaIR: instance.$schema,
		readOnly,
	});

	// The reference lane owns its own failure: an instance whose context never
	// boots — or one predating `$context` — must still leave a running
	// connector with a working explorer, and answer `no_reference` on the
	// reference routes only. So the promise is handed over unawaited.
	const reference = createReferenceLane({
		ctxPromise:
			instance.$context ??
			Promise.reject(
				new StudioInstanceError(
					`"${resolved.path}" exports a senly instance without a \`$context\`, so its endpoint tree cannot be read.`,
				),
			),
		options: { pinnedVersion: apiVersion },
	});

	// Same reasoning for the domain lane: it reads Senly objects through the
	// booted context, so an instance whose context never resolves degrades to
	// `domain_unavailable` on its own routes instead of failing the boot.
	const domainLane = createDomainLane({
		ctxPromise:
			instance.$context ??
			Promise.reject(
				new StudioInstanceError(
					`"${resolved.path}" exports a senly instance without a \`$context\`, so its senly objects cannot be read.`,
				),
			),
		api: instance.$api ?? null,
	});

	// Rooted at the cwd the cli was launched from, next to the repair
	// journal's `.senly/reports`: the record belongs to the checkout being
	// inspected, not to the studio package.
	const journal = createRpcJournal({ root: input.cwd });

	// Same reasoning for the system lane: its events tail reads the booted
	// context's runtime-event bus (its logs tail reads the logger's
	// module-level stream, which needs no context), so an instance whose
	// context never resolves still gets a connector whose every other route
	// works — the tail degrades to `no_context` on its own route.
	const system = createSystemLane({
		ctxPromise:
			instance.$context ??
			Promise.reject(
				new StudioInstanceError(
					`"${resolved.path}" exports a senly instance without a \`$context\`, so its runtime events cannot be streamed.`,
				),
			),
	});
	const server = await startStudioConnector({
		port,
		token,
		handshake,
		database,
		reference,
		system,
		domain: domainRoutes(domainLane),
		journal,
	});
	const url = server.url;
	const fragment = `#token=${token}&port=${port}`;
	const pairingUrl = `https://studio.senly.app/${fragment}`;
	const devPairingUrl =
		input.flags.devUiPort === undefined
			? undefined
			: `http://localhost:${input.flags.devUiPort}/${fragment}`;

	if (input.flags.open) await input.openBrowser(devPairingUrl ?? url);

	return {
		url,
		pairingUrl,
		devPairingUrl,
		handshake,
		stop: server.stop,
	};
};
