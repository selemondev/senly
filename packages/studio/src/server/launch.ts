import { CONNECTOR_VERSION } from "../version";
import { buildHandshake, startStudioConnector } from "./connector";
import type { HandshakeInfo } from "./connector";
import { resolveEnvironment, resolveReadOnly } from "./handshake";
import { resolveInstance } from "./instance";
import { createRpcJournal } from "./journal";
import {
	billingTimeZoneOf,
	createStudioLanes,
	resolveApiVersion,
	testClocksEnabled,
} from "./lanes";
import type { StudioInstance } from "./lanes";
import { studioCommand } from "./runner";
import {
	DEFAULT_STUDIO_HOST,
	bareHost,
	generatePairingToken,
} from "./security";
import {
	recordStudioLaunch,
	type StudioLaunchRecord,
	studioLaunchProperties,
} from "./telemetry";

export class StudioFlagError extends Error {}

export type StudioFlags = {
	instancePath?: string;
	port?: number;
	host?: string;
	open: boolean;
	readOnly: boolean;
	devUiPort?: number;
	help?: true;
};

export const DEV_UI_DEFAULT_PORT = 4400;

export const studioUsage = (env: NodeJS.ProcessEnv): string =>
	`usage: ${studioCommand(env)} [instance-path] [--instance <path>] [--port 4983-4993] [--host <host>] [--no-open] [--read-only] [--dev-ui [port]] [--help]`;

export const parseStudioFlags = (
	args: string[],
	env: NodeJS.ProcessEnv = process.env,
): StudioFlags => {
	const flags: StudioFlags = { open: true, readOnly: false };
	const usage = studioUsage(env);
	let positionalPath: string | undefined;
	let instanceFlagPath: string | undefined;
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === undefined) continue;
		const next = (): string => {
			const value = args[index + 1];
			if (value === undefined)
				throw new StudioFlagError(`${arg} requires a value. ${usage}`);
			index++;
			return value;
		};
		if (arg === "--port") {
			const raw = next();
			const port = Number.parseInt(raw, 10);
			if (Number.isNaN(port))
				throw new StudioFlagError(
					`--port must be numeric, got '${raw}'. ${usage}`,
				);
			flags.port = port;
		} else if (arg === "--instance") {
			instanceFlagPath = next();
		} else if (arg === "--host") {
			const host = bareHost(next());
			if (host.length === 0)
				throw new StudioFlagError(`--host requires a host. ${usage}`);
			flags.host = host;
		} else if (arg === "--no-open") {
			flags.open = false;
		} else if (arg === "--read-only") {
			flags.readOnly = true;
		} else if (arg === "--help" || arg === "-h") {
			flags.help = true;
		} else if (arg === "--dev-ui") {
			const candidate = args[index + 1];
			if (candidate !== undefined && /^\d+$/.test(candidate)) {
				flags.devUiPort = Number.parseInt(candidate, 10);
				index++;
			} else {
				flags.devUiPort = DEV_UI_DEFAULT_PORT;
			}
		} else if (arg.startsWith("-")) {
			throw new StudioFlagError(`unknown flag '${arg}'. ${usage}`);
		} else if (positionalPath === undefined) {
			positionalPath = arg;
		} else {
			throw new StudioFlagError(`unexpected argument '${arg}'. ${usage}`);
		}
	}
	flags.instancePath = positionalPath ?? instanceFlagPath;
	return flags;
};

export type StudioSession = {
	url: string;
	localPairingUrl: string;
	pairingUrl: string;
	devPairingUrl?: string;
	handshake: HandshakeInfo;
	stop(): Promise<void>;
};

export const launchStudio = async (input: {
	flags: StudioFlags;
	cwd: string;
	env: NodeJS.ProcessEnv;
	pickPort(preferred?: number, host?: string): Promise<number>;
	openBrowser(url: string): Promise<void>;
	recordLaunch?(record: StudioLaunchRecord): Promise<void>;
}): Promise<StudioSession> => {
	process.env.SENLY_STUDIO = "1";
	const resolved = await resolveInstance({
		cwd: input.cwd,
		instancePath: input.flags.instancePath,
		env: input.env,
	});

	const instance: StudioInstance = resolved.instance;
	const host = input.flags.host ?? DEFAULT_STUDIO_HOST;
	const port = await input.pickPort(input.flags.port, host);
	const token = generatePairingToken();
	const apiVersion = resolveApiVersion(instance);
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
		testClocks: testClocksEnabled(instance),
		billingTimeZone: billingTimeZoneOf(instance),
	});

	const lanes = createStudioLanes({
		instance,
		apiVersion,
		readOnly,
		source: `"${resolved.path}"`,
	});

	const journal = createRpcJournal({ root: input.cwd });

	const server = await startStudioConnector({
		port,
		host,
		token,
		handshake,
		...lanes,
		journal,
	});
	const url = server.url;
	const fragment = `#token=${token}&port=${port}`;
	const localPairingUrl = `${url}/${fragment}`;
	const pairingUrl = `https://studio.senly.app/${fragment}`;
	const devPairingUrl =
		input.flags.devUiPort === undefined
			? undefined
			: `http://localhost:${input.flags.devUiPort}/${fragment}`;

	if (input.flags.open)
		await input.openBrowser(devPairingUrl ?? localPairingUrl);

	void (input.recordLaunch ?? recordStudioLaunch)({
		properties: () =>
			studioLaunchProperties({
				database: instance.options.database,
				readOnly,
				devUi: input.flags.devUiPort !== undefined,
			}),
		cwd: input.cwd,
		telemetry: instance.options.telemetry,
	});

	return {
		url,
		localPairingUrl,
		pairingUrl,
		devPairingUrl,
		handshake,
		stop: server.stop,
	};
};
