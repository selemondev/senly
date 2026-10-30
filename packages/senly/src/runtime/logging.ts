import type { LoggerOptions } from "@senly/logger";
import {
	createAppLogger,
	createRequestLog,
	initRuntimeLogger,
} from "@senly/logger";
import { isProductionEnv, isTest } from "@senly/std-env";

export const initRuntimeLogging = async (
	service: string,
	logger?: LoggerOptions,
) => {
	await initRuntimeLogger(service, {
		silent: isProductionEnv() || isTest(),
		sampling: logger?.sampling,
		drain: logger?.drain,
		drains: logger?.drains,
		pipeline: logger?.pipeline,
		onDrainError: logger?.onDrainError,
		redact: logger?.redact,
		enrichers: logger?.enrichers,
	});
};

/** The one place app loggers are built, so the instance and payment-context loggers stay identical. */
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
