import type { LogFieldInput } from "./fields.js";

export { createConsoleDrain, createDrain } from "./drains.js";

export { createEnricher, createRuntimeEnricher } from "./enrichers.js";

export type {
	LogFieldInput,
	LogFields,
	LogLevel,
	LogOutcome,
} from "./fields.js";
export type LogContext = Readonly<LogFieldInput>;

/** Provider-neutral structured logging surface used by Senly. */
export interface Logger {
	debug(message: string, context?: LogContext): void;
	info(message: string, context?: LogContext): void;
	warn(message: string, context?: LogContext): void;
	error(message: string, context?: LogContext): void;
}

export type {
	DrainPipelineOptions,
	LogDrain,
	LogDrainErrorHandler,
	LogDrainRecord,
	LogEnricher,
	LoggerOptions,
	PublicLogger,
} from "./logger.js";
export {
	createAppLogger,
	createLogContext,
	createPaymentLog,
	createProviderLog,
	createRequestLog,
	createWorkerLog,
	flushRuntimeLogs,
	initRuntimeLogger,
	RuntimeLogger,
} from "./logger.js";

export type { RedactionConfig } from "./redact.js";
export {
	ensureGlobalRegExp,
	redactLogValue,
	redactStringValue,
} from "./redact.js";

export type { SamplingConfig } from "./sampling.js";
export { shouldKeepLog } from "./sampling.js";

export type {
	LogStream,
	LogStreamFilter,
	LogStreamListener,
	LogStreamOptions,
} from "./stream.js";
export {
	createLogStream,
	createStream,
	getDefaultLogStream,
	getRecentLogs,
	setDefaultLogStream,
	subscribeToLogs,
} from "./stream.js";
