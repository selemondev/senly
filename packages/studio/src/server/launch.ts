import type { startStudioRelay } from "@senly/core/plugins";

import { CONNECTOR_VERSION } from "../version";
import { studioDeployment } from "./cloudflare";
import { buildHandshake, startStudioConnector } from "./connector";
import type { HandshakeInfo } from "./connector";
import { refuseOutsideDevelopment, StudioEnvironmentError } from "./handshake";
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
	production?: true;
	local?: true;
	help?: true;
};

export const DEV_UI_DEFAULT_PORT = 4400;

export const studioUsage = (env: NodeJS.ProcessEnv): string =>
	`usage: ${studioCommand(env)} [instance-path] [--instance <path>] [--port 4983-4993] [--host <host>] [--no-open] [--read-only] [--local | --production] [--dev-ui [port]] [--help]`;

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
		} else if (arg === "--local") {
			flags.local = true;
		} else if (arg === "--production") {
			flags.production = true;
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
	startRelay?: typeof startStudioRelay;
}): Promise<StudioSession> => {
	const nodeEnv = input.env.NODE_ENV;
	if (
		input.flags.local &&
		(input.flags.production ||
			input.flags.host !== undefined ||
			input.flags.devUiPort !== undefined)
	) {
		throw new StudioFlagError(
			"--local cannot be combined with --production, --host or --dev-ui.",
		);
	}
	if (input.flags.production) {
		if (input.env.NODE_ENV !== "production")
			throw new StudioEnvironmentError(
				"--production requires NODE_ENV=production.",
			);
		if (
			input.flags.port !== undefined ||
			input.flags.host !== undefined ||
			input.flags.devUiPort !== undefined
		)
			throw new StudioFlagError(
				"--production cannot be combined with --port, --host or --dev-ui.",
			);
	} else {
		refuseOutsideDevelopment(input.env.NODE_ENV);
	}
	process.env.SENLY_STUDIO = "1";
	const resolved = await resolveInstance({
		cwd: input.cwd,
		instancePath: input.flags.instancePath,
		env: input.env,
	});

	if (nodeEnv !== input.env.NODE_ENV)
		throw new StudioEnvironmentError(
			"NODE_ENV changed while Studio loaded the billing file.",
		);
	const instance: StudioInstance = resolved.instance;
	const host = input.flags.host ?? DEFAULT_STUDIO_HOST;
	const deployment = studioDeployment(
		input.flags.local ? undefined : instance.options.plugins,
		input.env,
		host,
	);
	const port =
		deployment.mode === "production"
			? 0
			: await input.pickPort(input.flags.port, host);
	const token = generatePairingToken();
	const apiVersion = resolveApiVersion(instance);
	const readOnly = input.flags.readOnly;
	const handshake = buildHandshake({
		connectorVersion: CONNECTOR_VERSION,
		apiVersion,
		appName: instance.options.appName ?? "Senly",
		nodeEnv: input.env.NODE_ENV,
		readOnly,
		testClocks:
			deployment.mode === "development" && testClocksEnabled(instance),
		billingTimeZone: billingTimeZoneOf(instance),
	});

	const lanes = createStudioLanes({
		instance,
		apiVersion,
		readOnly,
		environment: handshake.environment,
		source: `"${resolved.path}"`,
	});

	const journal = createRpcJournal({ root: input.cwd });

	const server = await startStudioConnector({
		port,
		host,
		hostedOrigin: deployment.origin,
		token,
		handshake,
		...lanes,
		journal,
	});
	let relay: ReturnType<typeof startStudioRelay> | undefined;
	const stop = async () => {
		try {
			await relay?.stop();
		} finally {
			await server.stop();
		}
	};
	try {
		if (deployment.mode === "production") {
			const { deriveStudioRelayKey, startStudioRelay } =
				await import("@senly/core/plugins");
			const startRelay = input.startRelay ?? startStudioRelay;
			relay = startRelay({
				url: deployment.origin,
				origin: server.url,
				token,
				key: deriveStudioRelayKey({
					key: deployment.key,
					hostname: deployment.hostname,
					owner: deployment.owner,
					appName: instance.options.appName || "Senly",
				}),
			});
			if ((await relay.ready) !== "connected")
				throw new StudioEnvironmentError(
					"The production Studio connector stopped before it connected.",
				);
			return {
				url: deployment.origin,
				pairingUrl: deployment.origin,
				handshake,
				stop,
			};
		}
		const fragment = `#token=${token}&port=${port}`;
		const pairingUrl = `${deployment.origin ?? server.url}/${fragment}`;
		const devPairingUrl =
			input.flags.devUiPort === undefined
				? undefined
				: `http://localhost:${input.flags.devUiPort}/${fragment}`;
		if (input.flags.open) await input.openBrowser(devPairingUrl ?? pairingUrl);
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
			url: server.url,
			pairingUrl,
			devPairingUrl,
			handshake,
			stop,
		};
	} catch (error) {
		await stop();
		throw error;
	}
};
