import type { LoggerOptions } from "@senly/logger";
import {
	createAppLogger,
	createRequestLog,
	initRuntimeLogger,
	registerSecretValues,
} from "@senly/logger";
import { getEnvVar, isTest, SenlyEnvEncryptedError } from "@senly/std-env";

import type { Catalog, EnvSnapshot } from "../providers/types";

const CONNECTION_URL_VARIABLES = ["DATABASE_URL", "REDIS_URL"] as const;

const connectionUrl = (name: string): string | undefined => {
	try {
		return getEnvVar(name);
	} catch (error) {
		if (error instanceof SenlyEnvEncryptedError) return undefined;
		throw error;
	}
};

export const registerInstanceSecrets = (
	webhookSecret: string,
	environment: EnvSnapshot,
	catalog: Catalog,
): void =>
	registerSecretValues([
		webhookSecret,
		...catalog.flatMap((entry) =>
			entry.variables
				.filter((variable) => variable.secret)
				.map((variable) => environment[variable.name]),
		),
		...CONNECTION_URL_VARIABLES.map(connectionUrl),
	]);

export const initRuntimeLogging = async (
	service: string,
	logger?: LoggerOptions,
) => {
	await initRuntimeLogger(service, {
		silent: getEnvVar("NODE_ENV") === "production" || isTest(),
		sampling: logger?.sampling,
		drain: logger?.drain,
		drains: logger?.drains,
		pipeline: logger?.pipeline,
		onDrainError: logger?.onDrainError,
		redact: logger?.redact,
		enrichers: logger?.enrichers,
	});
};

export const createServiceAppLogger = (
	options: {
		appName?: string | undefined;
		version?: string | undefined;
	},
	until?: Promise<unknown>,
) =>
	createAppLogger(
		{
			runtime: {
				service: options.appName || "Senly",
				version: options.version ?? null,
			},
		},
		{ until },
	);

export const createRuntimeEventLogger = (options: {
	requestId?: string;
	eventType: string;
}) =>
	createRequestLog({
		method: "EVENT",
		route: `/runtime/events/${options.eventType}`,
		requestId: options.requestId,
	});
