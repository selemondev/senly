import { CONNECTOR_VERSION } from "../version";
import { buildHandshake, startStudioConnector } from "./connector";
import type { HandshakeInfo } from "./connector";
import { resolveEnvironment } from "./handshake";
import type { StudioEnvironment } from "./handshake";
import { resolveInstance } from "./instance";
import { createRpcJournal } from "./journal";
import { createStudioLanes, resolveApiVersion } from "./lanes";
import type { StudioInstance } from "./lanes";
import { generatePairingToken } from "./security";

export class StudioFlagError extends Error {}

export type StudioFlags = {
	instancePath?: string;
	port?: number;
	host?: string;
	open: boolean;
	readOnly: boolean;
	/** Port of a local Vite dev server for the Studio UI; the CLI prints a pairing URL for it. */
	devUiPort?: number;
};

export const DEV_UI_DEFAULT_PORT = 4400;

const USAGE =
	"usage: bunx @senly/studio [instance-path] [--instance <path>] [--port 4983-4993] [--host <host>] [--no-open] [--read-only] [--dev-ui [port]]";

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
			// Take the next argument only when it is a bare number, so `--dev-ui ./app.ts` keeps the instance path.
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

/** Read-only outside development or when the flag is set, so a typo in NODE_ENV never grants writes. */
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

export const launchStudio = async (input: {
	flags: StudioFlags;
	cwd: string;
	env: NodeJS.ProcessEnv;
	pickPort(preferred?: number): Promise<number>;
	openBrowser(url: string): Promise<void>;
}): Promise<StudioSession> => {
	// The worker/scheduler boot gate reads process.env live, and a library caller may pass a detached env.
	process.env.SENLY_STUDIO = "1";
	const resolved = await resolveInstance({
		cwd: input.cwd,
		instancePath: input.flags.instancePath,
		env: input.env,
	});

	const instance: StudioInstance = resolved.instance;
	const port = await input.pickPort(input.flags.port);
	const token = generatePairingToken();
	const apiVersion = resolveApiVersion(instance);
	// Resolved once from the flag and NODE_ENV, so no consumer ever sees the raw --read-only flag.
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

	const lanes = createStudioLanes({
		instance,
		apiVersion,
		readOnly,
		source: `"${resolved.path}"`,
	});

	// Rooted at the launch cwd because the record belongs to the inspected checkout, not the studio package.
	const journal = createRpcJournal({ root: input.cwd });

	const server = await startStudioConnector({
		port,
		token,
		handshake,
		...lanes,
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
