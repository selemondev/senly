import { createConsoleDrain, createDrain } from "./drains.js";
import { createEnricher, createRuntimeEnricher } from "./enrichers.js";
import type { LogFieldInput } from "./fields.js";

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

import {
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

import {
	ensureGlobalRegExp,
	redactLogValue,
	redactStringValue,
} from "./redact.js";

export type { SamplingConfig } from "./sampling.js";

import { shouldKeepLog } from "./sampling.js";

export type {
	LogStream,
	LogStreamFilter,
	LogStreamListener,
	LogStreamOptions,
} from "./stream.js";

import {
	createLogStream,
	createStream,
	getDefaultLogStream,
	getRecentLogs,
	setDefaultLogStream,
	subscribeToLogs,
} from "./stream.js";

export {
	createAppLogger,
	createConsoleDrain,
	createDrain,
	createEnricher,
	createLogContext,
	createLogStream,
	createPaymentLog,
	createProviderLog,
	createRequestLog,
	createRuntimeEnricher,
	createStream,
	createWorkerLog,
	ensureGlobalRegExp,
	flushRuntimeLogs,
	getDefaultLogStream,
	getRecentLogs,
	initRuntimeLogger,
	RuntimeLogger,
	redactLogValue,
	redactStringValue,
	setDefaultLogStream,
	shouldKeepLog,
	subscribeToLogs,
};
