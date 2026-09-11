import { logger as ttyLogger } from "@senly/std-env";
import type { DrainContext, RequestLogger, WideEvent } from "evlog";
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

/** One redacted runtime log record as delivered to external drains. */
export interface LogDrainRecord {
	event: WideEvent;
}

/**
 * External drain. Batched records use the same shape as evlog drain contexts.
 * `raw` rejects delivery errors so the logger pipeline can retry them.
 */
export interface LogDrain {
	(records: LogDrainRecord[]): void | Promise<void>;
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
	/**
	 * Warn on both channels at once: the operator console (always visible,
	 * even when structured output is silent in production) and the structured
	 * stream/drains. Use for bootstrap- and correctness-critical warnings an
	 * operator must see; routine warnings belong on `warn`.
	 */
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
	/** Sampling applies to external drains. The internal stream receives all events. */
	sampling?: SamplingConfig;
	/** Batched external drain. */
	drain?: LogDrain;
	/** Event-at-a-time drains, wrapped with the same delivery pipeline. */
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

// STRUCTURAL: a thrown or rejected value is `unknown` by language rule — it can
// be any value at all, which is the case this normalises.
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
			environment: config.environment ?? process.env.NODE_ENV ?? "development",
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

const drainFlushOf = (drain: LogDrain): (() => Promise<void>) | undefined => {
	const flush = drain.flush;
	if (typeof flush !== "function") return undefined;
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
	value !== null &&
	typeof value === "object" &&
	!Array.isArray(value) &&
	"timestamp" in value &&
	typeof value.timestamp === "string" &&
	"level" in value &&
	(value.level === "debug" ||
		value.level === "info" ||
		value.level === "warn" ||
		value.level === "error") &&
	"service" in value &&
	typeof value.service === "string" &&
	"environment" in value &&
	typeof value.environment === "string";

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

	let normalized =
		typeof event.id === "string"
			? event
			: { ...event, id: crypto.randomUUID() };

	for (const enricher of config.enrichers) {
		try {
			const enriched = await enricher(normalized);
			if (enriched) normalized = enriched;
		} catch {}
	}

	if (typeof normalized.id !== "string") {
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

/**
 * Deliver every buffered runtime log record to configured drains. Call this
 * during graceful shutdown; it is also invoked on `process` `beforeExit`.
 */
export const flushRuntimeLogs = async () => {
	await Promise.allSettled(pendingEmits);
	await Promise.allSettled(config.wrappedDrains.map((drain) => drain.flush()));
};

let exitFlushRegistered = false;

const SIGNAL_FLUSH_TIMEOUT_MS = 2000;

const flushWithTimeout = () =>
	Promise.race([
		flushRuntimeLogs(),
		new Promise<void>((resolve) => {
			setTimeout(resolve, SIGNAL_FLUSH_TIMEOUT_MS);
		}),
	]);

const registerExitFlush = () => {
	if (exitFlushRegistered) return;
	if (typeof process === "undefined" || typeof process.once !== "function") {
		return;
	}
	exitFlushRegistered = true;
	process.once("beforeExit", () => {
		void flushRuntimeLogs();
	});

	// beforeExit never fires on signals. Take ownership of SIGTERM/SIGINT only
	// when the host has no handler of its own: flush (bounded), then re-raise
	// so default termination still happens. Hosts with their own graceful
	// shutdown keep full control and must await senly.logger.flush() there.
	for (const signal of ["SIGTERM", "SIGINT"] as const) {
		if (process.listenerCount(signal) > 0) continue;
		process.once(signal, () => {
			void flushWithTimeout().finally(() => {
				if (process.listenerCount(signal) === 0) {
					process.kill(process.pid, signal);
				}
			});
		});
	}
};

const redactFields = (fields: LogFieldInput): LogFieldInput => {
	const redacted = redactLogValue(fields, config.redact);
	if (
		redacted === null ||
		typeof redacted !== "object" ||
		Array.isArray(redacted)
	) {
		return {};
	}
	return Object.fromEntries(Object.entries(redacted));
};

const redactRuntimeError = (error: Error | string): Error | string => {
	if (typeof error === "string") return redactStringValue(error, config.redact);

	const redacted = redactLogValue(error, config.redact);
	if (!isRecordLike(redacted) || Array.isArray(redacted)) {
		return redactStringValue(error.message, config.redact);
	}
	const message =
		"message" in redacted && typeof redacted.message === "string"
			? redacted.message
			: redactStringValue(error.message, config.redact);
	const safeError = new Error(message, {
		cause: "cause" in redacted ? redacted.cause : undefined,
	});
	if ("name" in redacted && typeof redacted.name === "string") {
		safeError.name = redacted.name;
	}
	if ("stack" in redacted && typeof redacted.stack === "string") {
		safeError.stack = redacted.stack;
	}
	for (const key of [
		"code",
		"status",
		"statusText",
		"statusCode",
		"data",
	] as const) {
		if (key in redacted) Reflect.set(safeError, key, redacted[key]);
	}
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

	constructor(logger: RequestLogger<T>) {
		this.logger = logger;
	}

	set(fields: LogFieldInput) {
		this.rolloverAfterEmit();
		// evlog's generic field type cannot express this runtime-validated boundary.
		this.logger.set(redactFields(fields) as never);
	}

	info(message: string, fields?: LogFieldInput) {
		this.rolloverAfterEmit();
		this.logger.info(
			redactStringValue(message, config.redact),
			redactFields(fields ?? {}) as never,
		);
		void this.flush();
	}

	warn(message: string, fields?: LogFieldInput) {
		this.rolloverAfterEmit();
		this.logger.warn(
			redactStringValue(message, config.redact),
			redactFields(fields ?? {}) as never,
		);
		void this.flush();
	}

	error(error: Error | string, fields?: LogFieldInput) {
		this.rolloverAfterEmit();
		this.logger.error(
			redactRuntimeError(error),
			redactFields(fields ?? {}) as never,
		);
		void this.flush();
	}

	/**
	 * Each terminal call emits one event. Later calls retain stable context but
	 * remove message, error, and timing fields from the prior event.
	 */
	private rolloverAfterEmit() {
		if (!this.emitted) return;
		const context = this.logger.getContext();
		for (const key of TERMINAL_CONTEXT_FIELDS) delete context[key];
		this.logger = createLogger(context, {
			_deferDrain: true,
		}) as unknown as RequestLogger<T>;
		this.emitted = false;
	}

	private async flush(fields?: LogFieldInput) {
		if (this.emitted) return null;
		this.emitted = true;
		try {
			const event = this.logger.emit(
				fields ? (redactFields(fields) as never) : undefined,
			);
			return await trackEmit(processEvent(event));
		} catch {
			return null;
		}
	}

	getContext() {
		return this.logger.getContext();
	}
}

/** Flushes the prior configuration, then initializes process-wide logging. */
export const initRuntimeLogger = async (
	service: string,
	options?: LoggerOptions,
): Promise<void> => {
	await flushRuntimeLogs();
	config = applyConfig(options);
	drainDropTotal = 0;
	lastDrainDropReportAt = 0;

	setDefaultLogStream(
		createLogStream(
			typeof options?.stream === "object" ? options.stream : undefined,
		),
	);

	initLogger({
		enabled: true,
		env: {
			service: config.service ?? service,
			environment: config.environment ?? process.env.NODE_ENV ?? "development",
		},
		pretty: config.pretty,
		silent: config.silent ?? true,
		drain: (ctx: DrainContext) => {
			void trackEmit(processEvent(ctx.event));
		},
	});

	registerExitFlush();
};

export const createLogContext = (fields?: LogFieldInput) =>
	new RuntimeLogger(
		createLogger(redactFields(fields ?? {}), { _deferDrain: true }),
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

export const createAppLogger = (fields: LogFieldInput = {}): PublicLogger => {
	let context: LogFieldInput = {
		domain: "app",
		...fields,
	};

	const emit = (
		level: "info" | "warn" | "error",
		messageOrError: string | Error,
		fields?: LogFieldInput,
	) => {
		const logger = createLogContext(context);
		if (level === "error") {
			logger.error(messageOrError, fields);
		} else if (level === "warn") {
			logger.warn(String(messageOrError), fields);
		} else {
			logger.info(String(messageOrError), fields);
		}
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
			ttyLogger.warn(redactStringValue(message, config.redact));
			emit("warn", message, fields);
		},
		error(error, fields) {
			emit("error", error, fields);
		},
		flush() {
			return flushRuntimeLogs();
		},
	};
};

export const getLoggingConfigForTests = () => config;

export const getDrainDropTotalForTests = () => drainDropTotal;
