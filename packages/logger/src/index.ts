export type LogContext = Readonly<Record<string, unknown>>;

/** Provider-neutral structured logging surface used by Senly. */
export interface Logger {
	debug(message: string, context?: LogContext): void;
	info(message: string, context?: LogContext): void;
	warn(message: string, context?: LogContext): void;
	error(message: string, context?: LogContext): void;
}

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
