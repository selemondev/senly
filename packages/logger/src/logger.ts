import { logger as ttyLogger } from "@senly/std-env";
import type {
	DrainContext,
	FieldContext,
	RequestLogger,
	WideEvent,
} from "evlog";
import { createLogger, createRequestLogger, initLogger } from "evlog";
import { createDrainPipeline } from "evlog/pipeline";

import type { LogFieldInput, LogFields } from "./fields.js";
import type { RedactionConfig } from "./redact.js";
import {
	ensureGlobalRegExp,
	isRecordLike,
	redactLogValue,
	redactStringValue,
} from "./redact.js";
import type { SamplingConfig } from "./sampling.js";
import { shouldKeepLog } from "./sampling.js";
import {
	createLogStream,
	getDefaultLogStream,
	setDefaultLogStream,
} from "./stream.js";

export interface LogDrainRecord {
	event: WideEvent;
}

export interface LogDrain {
	(records: LogDrainRecord[]): void | Promise<void>;
	/** Replaces the drain call when set; rejects on failure to trigger a retry. */
	raw?: (records: LogDrainRecord[]) => void | Promise<void>;
	flush?: () => void | Promise<void>;
}

export type LogEnricher = (
	event: WideEvent,
) => WideEvent | void | Promise<WideEvent | void>;
export type LogDrainErrorHandler = (
	error: Error | undefined,
	droppedCount: number,
) => void;

export interface PublicLogger {
	set(fields: LogFieldInput): void;
	info(message: string, fields?: LogFieldInput): void;
	warn(message: string, fields?: LogFieldInput): void;
	/** Writes the warning to the operator console as well as the structured log. */
	logWarning(message: string, fields?: LogFieldInput): void;
	error(error: Error | string, fields?: LogFieldInput): void;
	flush(): Promise<void>;
}

export interface DrainPipelineOptions {
	batch?: { size?: number; intervalMs?: number };
	retry?: {
		maxAttempts?: number;
		backoff?: "exponential" | "linear" | "fixed";
		initialDelayMs?: number;
		maxDelayMs?: number;
	};
	maxBufferSize?: number;
}

export interface LoggerOptions {
	/** Sampling for external drains; the internal stream keeps every event. */
	sampling?: SamplingConfig;
	drain?: LogDrain;
	drains?: Array<(event: WideEvent) => void | Promise<void>>;
	pretty?: boolean;
	silent?: boolean;
	service?: string;
	environment?: string;
	includeRawPayloads?: boolean;
	redact?: RedactionConfig;
	enrichers?: LogEnricher[];
	stream?: boolean | { buffer?: number; perSubscriberQueue?: number };
	pipeline?: DrainPipelineOptions | false;
	onDrainError?: LogDrainErrorHandler;
}

interface WrappedDrain {
	write(event: WideEvent): void;
	flush(): Promise<void>;
}

type InternalConfig = Omit<LoggerOptions, "drain" | "drains"> & {
	wrappedDrains: WrappedDrain[];
	enrichers: LogEnricher[];
	redact: RedactionConfig;
};

const DEFAULT_PIPELINE: DrainPipelineOptions = {
	batch: { size: 20, intervalMs: 2000 },
	retry: { maxAttempts: 3, backoff: "exponential" },
	maxBufferSize: 1000,
};

let drainDropTotal = 0;
let lastDrainDropReportAt = 0;

// STRUCTURAL: a thrown or rejected value can be any value at all.
const toError = (value: unknown): Error =>
	value instanceof Error ? value : new Error(String(value));

const reportDrainFailure = (droppedCount: number, error?: Error): void => {
	drainDropTotal += droppedCount;
	try {
		config.onDrainError?.(error, droppedCount);
	} catch {}

	const now = Date.now();
	if (now - lastDrainDropReportAt < 30_000) return;
	lastDrainDropReportAt = now;
	const errorMessage = error
		? redactStringValue(error.message, config.redact)
		: undefined;
	ttyLogger.warn(
		`Runtime log drain dropped records (total ${drainDropTotal}${
			errorMessage ? `, last error: ${errorMessage}` : ""
		}). External log delivery is degraded.`,
	);
	if (config.stream !== false) {
		getDefaultLogStream().drain({
			id: crypto.randomUUID(),
			timestamp: new Date().toISOString(),
			level: "warn",
			service: config.service ?? "senly",
			environment: config.environment ?? process.env.NODE_ENV ?? "production",
			message: "Runtime log drain dropped records",
			domain: "logger",
			outcome: "degraded",
			drain: {
				droppedTotal: drainDropTotal,
				lastError: errorMessage ?? null,
			},
		});
	}
};

const isStringValue = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]" &&
	Object(value) !== value;

const drainFlushOf = (drain: LogDrain): (() => Promise<void>) | undefined => {
	const flush = drain.flush;
	if (!(flush instanceof Function)) return undefined;
	return async () => {
		try {
			await flush.call(drain);
		} catch (error) {
			reportDrainFailure(0, toError(error));
		}
	};
};

const wrapDrain = (
	drain: LogDrain,
	pipelineOptions: DrainPipelineOptions | false | undefined,
): WrappedDrain => {
	const flushDrain = drainFlushOf(drain);
	const send = drain.raw ?? drain;

	if (pipelineOptions === false) {
		const pendingWrites = new Set<Promise<void>>();
		return {
			write(event) {
				try {
					const pending = Promise.resolve(send.call(drain, [{ event }]));
					pendingWrites.add(pending);
					void pending
						.catch((error) => reportDrainFailure(1, toError(error)))
						.finally(() => pendingWrites.delete(pending));
				} catch (error) {
					reportDrainFailure(1, toError(error));
				}
			},
			flush: async () => {
				await Promise.allSettled(pendingWrites);
				await flushDrain?.();
			},
		};
	}

	const options = pipelineOptions ?? {};
	const pipeline = createDrainPipeline<WideEvent>({
		batch: { ...DEFAULT_PIPELINE.batch, ...options.batch },
		retry: { ...DEFAULT_PIPELINE.retry, ...options.retry },
		maxBufferSize: options.maxBufferSize ?? DEFAULT_PIPELINE.maxBufferSize,
		onDropped: (events, error) => reportDrainFailure(events.length, error),
	});
	const piped = pipeline(async (batch) => {
		await send.call(
			drain,
			batch.map((event) => ({ event })),
		);
	});

	return {
		write: (event) => piped(event),
		flush: async () => {
			try {
				await piped.flush();
			} catch (error) {
				reportDrainFailure(0, toError(error));
			}
			await flushDrain?.();
		},
	};
};

let config: InternalConfig = {
	includeRawPayloads: false,
	wrappedDrains: [],
	enrichers: [],
	redact: {
		enabled: true,
		includeRawPayloads: false,
		redactPhoneNumbers: true,
		redactEmails: false,
	},
};

const applyConfig = (options?: LoggerOptions): InternalConfig => {
	const wrappedDrains: WrappedDrain[] = [];
	if (options?.drain) {
		wrappedDrains.push(wrapDrain(options.drain, options.pipeline));
	}
	const singleEventPipeline =
		options?.pipeline === false
			? false
			: {
					...options?.pipeline,
					batch: { ...options?.pipeline?.batch, size: 1 },
				};
	for (const drain of options?.drains ?? []) {
		wrappedDrains.push(
			wrapDrain(async (records) => {
				const record = records[0];
				if (record) await drain(record.event);
			}, singleEventPipeline),
		);
	}

	return {
		pretty: options?.pretty,
		silent: options?.silent,
		service: options?.service,
		environment: options?.environment,
		includeRawPayloads: options?.includeRawPayloads ?? false,
		sampling: options?.sampling,
		wrappedDrains,
		enrichers: options?.enrichers ?? [],
		onDrainError: options?.onDrainError,
		redact: {
			enabled: options?.redact?.enabled ?? true,
			includeRawPayloads:
				options?.redact?.includeRawPayloads ??
				options?.includeRawPayloads ??
				false,
			redactPhoneNumbers: options?.redact?.redactPhoneNumbers ?? true,
			redactEmails: options?.redact?.redactEmails ?? false,
			redactValuePatterns: options?.redact?.redactValuePatterns ?? true,
			keys: options?.redact?.keys,
			patterns: options?.redact?.patterns?.map(ensureGlobalRegExp),
			phonePatterns: options?.redact?.phonePatterns?.map(ensureGlobalRegExp),
			maxDepth: options?.redact?.maxDepth,
		},
		stream: options?.stream,
	};
};

const pendingEmits = new Set<Promise<unknown>>();

const trackEmit = <T>(promise: Promise<T>): Promise<T> => {
	pendingEmits.add(promise);
	promise
		.catch(() => {})
		.finally(() => {
			pendingEmits.delete(promise);
		});
	return promise;
};

const isWideEvent = (value: unknown): value is WideEvent =>
	isRecordLike(value) &&
	!Array.isArray(value) &&
	"timestamp" in value &&
	isStringValue(value.timestamp) &&
	"level" in value &&
	(value.level === "debug" ||
		value.level === "info" ||
		value.level === "warn" ||
		value.level === "error") &&
	"service" in value &&
	isStringValue(value.service) &&
	"environment" in value &&
	isStringValue(value.environment);

const cloneForStream = (event: WideEvent): WideEvent | null => {
	try {
		const cloned = structuredClone(event);
		return isWideEvent(cloned) ? cloned : null;
	} catch {
		return null;
	}
};

const processEvent = async (
	event: WideEvent | null,
): Promise<WideEvent | null> => {
	if (!event) return null;

	let normalized = isStringValue(event.id)
		? event
		: { ...event, id: crypto.randomUUID() };

	for (const enricher of config.enrichers) {
		try {
			const enriched = await enricher(normalized);
			if (enriched) normalized = enriched;
		} catch {}
	}

	if (!isStringValue(normalized.id)) {
		normalized = { ...normalized, id: crypto.randomUUID() };
	}
	const redacted = redactLogValue(normalized, config.redact);
	if (!isWideEvent(redacted)) return null;
	normalized = redacted;

	const keepForExternalDrains = shouldKeepLog(normalized, config.sampling);
	if (config.stream !== false) {
		const streamEvent = cloneForStream(normalized);
		if (streamEvent) {
			try {
				getDefaultLogStream().drain(streamEvent);
			} catch {}
		}
	}

	if (!keepForExternalDrains) return normalized;

	for (const drain of config.wrappedDrains) {
		drain.write(normalized);
	}
	return normalized;
};

/** Delivers buffered log records to drains; call it during graceful shutdown. */
export const flushRuntimeLogs = async () => {
	await Promise.allSettled(pendingEmits);
	await Promise.allSettled(config.wrappedDrains.map((drain) => drain.flush()));
};

const EXIT_FLUSH = Symbol.for("senly.logger.exitFlush");

const SIGNAL_FLUSH_TIMEOUT_MS = 2000;

// One set of exit handlers per process: `bun --hot` re-evaluates this module, and each copy must not add its own.
const registerExitFlush = () => {
	if (typeof process === "undefined" || !(process.once instanceof Function)) {
		return;
	}
	// SAFETY: only this module writes the symbol key, always with a flush holder.
	const scope = globalThis as typeof globalThis & {
		[EXIT_FLUSH]?: { flush: () => Promise<void> };
	};
	if (scope[EXIT_FLUSH]) {
		scope[EXIT_FLUSH].flush = flushRuntimeLogs;
		return;
	}
	const exitFlush = { flush: flushRuntimeLogs };
	scope[EXIT_FLUSH] = exitFlush;
	process.once("beforeExit", () => {
		void exitFlush.flush();
	});

	for (const signal of ["SIGTERM", "SIGINT"] as const) {
		if (process.listenerCount(signal) > 0) continue;
		process.once(signal, () => {
			void Promise.race([
				exitFlush.flush(),
				new Promise<void>((resolve) => {
					setTimeout(resolve, SIGNAL_FLUSH_TIMEOUT_MS);
				}),
			]).finally(() => {
				if (process.listenerCount(signal) === 0) {
					process.kill(process.pid, signal);
				}
			});
		});
	}
};

const redactFields = (fields: LogFieldInput): LogFieldInput => {
	const redacted = redactLogValue(fields, config.redact);
	if (!isRecordLike(redacted) || Array.isArray(redacted)) {
		return {};
	}
	return Object.fromEntries(Object.entries(redacted));
};

const redactRuntimeError = (error: Error | string): Error | string => {
	if (!(error instanceof Error)) return redactStringValue(error, config.redact);

	const redacted = redactLogValue(error, config.redact);
	if (!isRecordLike(redacted) || Array.isArray(redacted)) {
		return redactStringValue(error.message, config.redact);
	}
	const message =
		"message" in redacted && isStringValue(redacted.message)
			? redacted.message
			: redactStringValue(error.message, config.redact);
	const safeError = new Error(message, {
		cause: "cause" in redacted ? redacted.cause : undefined,
	});
	if ("name" in redacted && isStringValue(redacted.name)) {
		safeError.name = redacted.name;
	}
	if ("stack" in redacted && isStringValue(redacted.stack)) {
		safeError.stack = redacted.stack;
	}
	if ("code" in redacted) Reflect.set(safeError, "code", redacted.code);
	if ("status" in redacted) Reflect.set(safeError, "status", redacted.status);
	if ("statusText" in redacted)
		Reflect.set(safeError, "statusText", redacted.statusText);
	if ("statusCode" in redacted)
		Reflect.set(safeError, "statusCode", redacted.statusCode);
	if ("data" in redacted) Reflect.set(safeError, "data", redacted.data);
	return safeError;
};

const TERMINAL_CONTEXT_FIELDS = [
	"requestLogs",
	"error",
	"duration",
	"durationMs",
] as const;

export class RuntimeLogger<T extends object = LogFields> {
	private emitted = false;
	private logger: RequestLogger<T>;
	private timestamp: string | undefined;

	constructor(logger: RequestLogger<T>, timestamp?: string) {
		this.logger = logger;
		this.timestamp = timestamp;
	}

	private redactContext(fields: LogFieldInput): FieldContext<T> {
		// SAFETY: RuntimeLogger accepts LogFieldInput at its public API; evlog merges arbitrary redacted context fields at runtime regardless of T.
		return redactFields(fields) as never;
	}

	set(fields: LogFieldInput) {
		this.rolloverAfterEmit();
		this.logger.set(this.redactContext(fields));
	}

	info(message: string, fields?: LogFieldInput) {
		this.rolloverAfterEmit();
		this.logger.info(
			redactStringValue(message, config.redact),
			this.redactContext(fields ?? {}),
		);
		void this.flush();
	}

	warn(message: string, fields?: LogFieldInput) {
		this.rolloverAfterEmit();
		this.logger.warn(
			redactStringValue(message, config.redact),
			this.redactContext(fields ?? {}),
		);
		void this.flush();
	}

	error(error: Error | string, fields?: LogFieldInput) {
		this.rolloverAfterEmit();
		this.logger.error(
			redactRuntimeError(error),
			this.redactContext(fields ?? {}),
		);
		void this.flush();
	}

	private rolloverAfterEmit() {
		if (!this.emitted) return;
		const context = this.logger.getContext();
		for (const key of TERMINAL_CONTEXT_FIELDS) delete context[key];
		this.logger = createLogger<T>(context, {
			_deferDrain: true,
		});
		this.emitted = false;
	}

	private async flush(fields?: LogFieldInput) {
		if (this.emitted) return null;
		this.emitted = true;
		try {
			const event = this.logger.emit(
				fields ? this.redactContext(fields) : undefined,
			);
			if (event && this.timestamp) event.timestamp = this.timestamp;
			this.timestamp = undefined;
			return await trackEmit(processEvent(event));
		} catch {
			return null;
		}
	}

	getContext() {
		return this.logger.getContext();
	}
}

export const initRuntimeLogger = async (
	service: string,
	options?: LoggerOptions,
): Promise<void> => {
	await flushRuntimeLogs();
	config = applyConfig(options);
	drainDropTotal = 0;
	lastDrainDropReportAt = 0;

	const streamOptions =
		options?.stream !== undefined &&
		options.stream !== true &&
		options.stream !== false
			? options.stream
			: undefined;
	setDefaultLogStream(createLogStream(streamOptions));

	initLogger({
		enabled: true,
		env: {
			service: config.service ?? service,
			environment: config.environment ?? process.env.NODE_ENV ?? "production",
		},
		pretty: config.pretty,
		silent: config.silent ?? true,
		drain: (ctx: DrainContext) => {
			void trackEmit(processEvent(ctx.event));
		},
	});

	registerExitFlush();
};

export const createLogContext = (fields?: LogFieldInput, timestamp?: string) =>
	new RuntimeLogger(
		createLogger(redactFields(fields ?? {}), { _deferDrain: true }),
		timestamp,
	);

export const createRequestLog = (input: {
	requestId?: string | null;
	method?: string | null;
	route?: string | null;
	statusCode?: number | null;
	durationMs?: number | null;
	userAgent?: string | null;
}) => {
	const logger = new RuntimeLogger(
		createRequestLogger(
			{
				method:
					input.method === null || input.method === undefined
						? undefined
						: redactStringValue(input.method, config.redact),
				path:
					input.route === null || input.route === undefined
						? undefined
						: redactStringValue(input.route, config.redact),
				requestId:
					input.requestId === null || input.requestId === undefined
						? undefined
						: redactStringValue(input.requestId, config.redact),
			},
			{ _deferDrain: true },
		),
	);
	logger.set({ request: input });
	return logger;
};

export const createProviderLog = (fields: LogFieldInput) =>
	createLogContext({ domain: "provider", ...fields });

export const createPaymentLog = (fields: LogFieldInput) =>
	createLogContext({ domain: "payment", ...fields });

export const createWorkerLog = (fields: LogFieldInput) =>
	createLogContext({ domain: "queue", ...fields });

export interface AppLoggerOptions {
	until?: Promise<unknown> | undefined;
}

export const createAppLogger = (
	fields: LogFieldInput = {},
	options: AppLoggerOptions = {},
): PublicLogger => {
	let context: LogFieldInput = {
		domain: "app",
		...fields,
	};
	let queued: Array<() => void> | null = options.until ? [] : null;
	const release = () => {
		const runs = queued ?? [];
		queued = null;
		for (const run of runs) run();
	};
	const released = options.until?.then(release, release);

	const emit = (
		level: "info" | "warn" | "error",
		messageOrError: string | Error,
		recordFields?: LogFieldInput,
		onEmit?: () => void,
	) => {
		const recordContext = { ...context };
		const snapshot = recordFields && { ...recordFields };
		const timestamp = new Date().toISOString();
		const run = () => {
			onEmit?.();
			const logger = createLogContext(recordContext, timestamp);
			if (level === "error") {
				logger.error(messageOrError, snapshot);
			} else if (level === "warn") {
				logger.warn(String(messageOrError), snapshot);
			} else {
				logger.info(String(messageOrError), snapshot);
			}
		};
		if (queued) queued.push(run);
		else run();
	};

	return {
		set(fields) {
			context = {
				...context,
				...fields,
			};
		},
		info(message, fields) {
			emit("info", message, fields);
		},
		warn(message, fields) {
			emit("warn", message, fields);
		},
		logWarning(message, fields) {
			emit("warn", message, fields, () =>
				ttyLogger.warn(redactStringValue(message, config.redact)),
			);
		},
		error(error, fields) {
			emit("error", error, fields);
		},
		async flush() {
			await released;
			await flushRuntimeLogs();
		},
	};
};

export const getLoggingConfigForTests = () => config;

export const getDrainDropTotalForTests = () => drainDropTotal;
