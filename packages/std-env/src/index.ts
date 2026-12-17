export { getColorDepth } from "./color-depth.js";
export type { EnvObject } from "./env.js";
export {
	ENV,
	env,
	getBooleanEnvVar,
	getEnvVar,
	isDevelopment,
	isProduction,
	isProductionEnv,
	isStudioRun,
	isTest,
	nodeENV,
} from "./env.js";
export type { SenlyEnvEncryptedReason } from "./errors.js";
export { SenlyEnvEncryptedError } from "./errors.js";
export type {
	InternalLogger,
	LoggerOptions,
	LogHandlerParams,
	LogLevel,
} from "./logger.js";
export {
	createLogger,
	levels,
	logger,
	shouldPublishLog,
	TTY_COLORS,
} from "./logger.js";

export type Environment = Readonly<Record<string, string | undefined>>;
