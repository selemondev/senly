import type { LoggerOptions, PublicSamplingConfig } from "@senly/logger";
import {
	createAppLogger,
	createRequestLog,
	initRuntimeLogger,
} from "@senly/logger";
import { isProductionEnv, isTest } from "@senly/std-env";

const mapPublicSampling = (sampling: PublicSamplingConfig | undefined) =>
	sampling
		? {
				rates: sampling.rates,
				keep: sampling.keep?.map((rule) => ({
					statusCode: rule.status,
					durationMs: rule.duration,
					level: rule.level,
					outcome: rule.outcome,
					domain: rule.domain,
					provider: rule.provider,
				})),
			}
		: undefined;

export const initRuntimeLogging = async (
	service: string,
	logger?: LoggerOptions,
) => {
	await initRuntimeLogger(service, {
		silent: isProductionEnv() || isTest(),
		sampling: mapPublicSampling(logger?.sampling),
		drain: logger?.drain,
		onDrainError: logger?.onDrainError,
		redact: logger?.redact,
	});
};

/**
 * The one place app-level loggers are built from Senly options, so the
 * bootstrap fields stay identical across the instance logger and the
 * payment-context logger.
 */
export const createServiceAppLogger = (options: {
	appName?: string | undefined;
	version?: string | undefined;
}) =>
	createAppLogger({
		runtime: {
			service: options.appName || "Senly",
			version: options.version ?? null,
		},
	});

export const createRuntimeEventLogger = (options: {
	requestId?: string;
	eventType: string;
}) =>
	createRequestLog({
		method: "EVENT",
		route: `/runtime/events/${options.eventType}`,
		requestId: options.requestId,
	});
