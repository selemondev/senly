import { DEFAULT_VERSION } from "@senly/core";

import { CONNECTOR_VERSION } from "../version";
import { buildHandshake, startStudioConnector } from "./connector";
import type { HandshakeInfo } from "./connector";
import { resolveInstance } from "./instance";
import { generatePairingToken } from "./security";

export class StudioFlagError extends Error {}

export type StudioFlags = {
	instancePath?: string;
	port?: number;
	host?: string;
	open: boolean;
	readOnly: boolean;
};

const USAGE =
	"usage: senly-studio [instance-path] [--instance <path>] [--port 4983-4993] [--host <host>] [--no-open] [--read-only]";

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

export type StudioSession = {
	url: string;
	pairingUrl: string;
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

	const port = await input.pickPort(input.flags.port);
	const token = generatePairingToken();
	const handshake = buildHandshake({
		connectorVersion: CONNECTOR_VERSION,
		apiVersion: resolved.instance.options.version ?? DEFAULT_VERSION,
		appName: resolved.instance.options.appName ?? "Senly",
		nodeEnv: input.env.NODE_ENV,
		readOnly: input.flags.readOnly,
	});

	const server = await startStudioConnector({ port, token, handshake });
	const url = server.url;
	const pairingUrl = `https://studio.senly.app/#token=${token}&port=${port}`;

	if (input.flags.open) await input.openBrowser(url);

	return {
		url,
		pairingUrl,
		handshake,
		stop: server.stop,
	};
};
