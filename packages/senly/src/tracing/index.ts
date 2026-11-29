import { AsyncLocalStorage } from "node:async_hooks";

import type * as OpenTelemetry from "@opentelemetry/api";
import { redactStringValue } from "@senly/logger";

import { importPeer } from "@/core/utils/optional-package";

export type SpanAttributeValue = string | number | boolean;

/** The parts of an OpenTelemetry `Span` that Senly calls. */
export interface SenlySpan {
	setAttribute(key: string, value: SpanAttributeValue): unknown;
	setStatus(status: { code: number; message?: string }): unknown;
	recordException(exception: Error | string): unknown;
	updateName(name: string): unknown;
	end(): void;
}

export interface SenlySpanOptions {
	kind?: number;
	attributes?: Record<string, SpanAttributeValue>;
}

/** The parts of an OpenTelemetry `Tracer` that Senly calls; any OpenTelemetry tracer fits. */
export interface SenlyTracer {
	startActiveSpan<F extends (span: SenlySpan) => unknown>(
		name: string,
		options: SenlySpanOptions,
		fn: F,
	): ReturnType<F>;
}

/** Tracing options for `createSenly`. */
export interface SenlyTracingOptions {
	/** Tracer for Senly's spans; defaults to the global `@opentelemetry/api` tracer when that package is installed. */
	tracer?: SenlyTracer | undefined;
	/** Set to `false` to create no spans. */
	enabled?: boolean | undefined;
}

export const SPAN_KIND = {
	INTERNAL: 0,
	SERVER: 1,
	CLIENT: 2,
	PRODUCER: 3,
	CONSUMER: 4,
} as const;

const SPAN_STATUS_ERROR = 2;

export interface TraceOptions {
	kind?: number;
	attributes?: Record<string, SpanAttributeValue | undefined>;
}

export interface Tracing {
	run<T>(
		name: string,
		options: TraceOptions,
		fn: (span: SenlySpan) => Promise<T>,
	): Promise<T>;
}

const noopSpan: SenlySpan = {
	setAttribute: () => noopSpan,
	setStatus: () => noopSpan,
	recordException: () => {},
	updateName: () => noopSpan,
	end: () => {},
};

export const noopTracing: Tracing = {
	run: (_name, _options, fn) => fn(noopSpan),
};

const definedAttributes = (
	attributes: TraceOptions["attributes"],
): Record<string, SpanAttributeValue> => {
	const defined: Record<string, SpanAttributeValue> = {};
	for (const [key, value] of Object.entries(attributes ?? {})) {
		if (value !== undefined) defined[key] = value;
	}
	return defined;
};

const REDACTION = { redactPhoneNumbers: true } as const;

const redactedException = (error: unknown): Error | string => {
	if (!(error instanceof Error))
		return redactStringValue(String(error), REDACTION);
	const redacted = new Error(redactStringValue(error.message, REDACTION));
	redacted.name = error.name;
	const { code } = error as Error & { code?: unknown };
	if (code !== undefined) Object.assign(redacted, { code });
	redacted.stack = error.stack
		? redactStringValue(error.stack, REDACTION)
		: undefined;
	return redacted;
};

export const markSpanError = (span: SenlySpan, error: unknown): void => {
	const exception = redactedException(error);
	span.recordException(exception);
	span.setStatus({
		code: SPAN_STATUS_ERROR,
		message: typeof exception === "string" ? exception : exception.message,
	});
};

const tracingFor = (tracer: SenlyTracer): Tracing => ({
	run: (name, options, fn) =>
		tracer.startActiveSpan(
			name,
			{ kind: options.kind, attributes: definedAttributes(options.attributes) },
			async (span) => {
				try {
					return await fn(span);
				} catch (error) {
					markSpanError(span, error);
					throw error;
				} finally {
					span.end();
				}
			},
		),
});

const detectTracer = async (): Promise<SenlyTracer | undefined> => {
	try {
		const { trace } =
			await importPeer<typeof OpenTelemetry>("@opentelemetry/api");
		return trace.getTracer("@senly/core");
	} catch {
		return undefined;
	}
};

export const createTracing = async (
	options: SenlyTracingOptions | undefined,
): Promise<Tracing> => {
	if (options?.enabled === false) return noopTracing;
	const tracer = options?.tracer ?? (await detectTracer());
	return tracer ? tracingFor(tracer) : noopTracing;
};

interface RouteRecord {
	route?: string;
	paymentIntentId?: string;
}

const routeStore = new AsyncLocalStorage<RouteRecord>();

export const recordRoute = (route: string, params: unknown): void => {
	const record = routeStore.getStore();
	if (!record || record.route !== undefined) return;
	record.route = route;
	const id =
		typeof params === "object" && params !== null && "id" in params
			? params.id
			: undefined;
	if (route.startsWith("/payment_intents/:id") && typeof id === "string")
		record.paymentIntentId = id;
};

export const traceRequest = (
	tracing: Tracing,
	request: Request,
	handle: () => Promise<Response>,
): Promise<Response> =>
	tracing.run(
		request.method,
		{
			kind: SPAN_KIND.SERVER,
			attributes: { "http.request.method": request.method },
		},
		async (span) => {
			const record: RouteRecord = {};
			const response = await routeStore.run(record, handle);
			if (record.route !== undefined) {
				span.updateName(`${request.method} ${record.route}`);
				span.setAttribute("http.route", record.route);
			}
			span.setAttribute("http.response.status_code", response.status);
			const requestId = response.headers.get("X-Request-Id");
			if (requestId) span.setAttribute("senly.request_id", requestId);
			if (record.paymentIntentId !== undefined)
				span.setAttribute("senly.payment_intent.id", record.paymentIntentId);
			if (response.status >= 500)
				span.setStatus({
					code: SPAN_STATUS_ERROR,
					message: `HTTP ${response.status}`,
				});
			return response;
		},
	);

export interface TracedJob {
	id?: string | undefined;
	name: string;
	attemptsMade: number;
	data: object;
}

const JOB_FIELDS: Record<string, string> = {
	payment_intent_id: "senly.payment_intent.id",
	invoice_id: "senly.invoice.id",
	subscription_id: "senly.subscription.id",
	result_code: "senly.daraja.result_code",
	event_type: "senly.webhook.event_type",
};

const jobAttributes = (
	data: Readonly<Record<string, unknown>>,
): Record<string, SpanAttributeValue> => {
	const attributes: Record<string, SpanAttributeValue> = {};
	const nested = data.data;
	const sources =
		typeof nested === "object" && nested !== null
			? [data, nested as Readonly<Record<string, unknown>>]
			: [data];
	for (const source of sources) {
		for (const [field, attribute] of Object.entries(JOB_FIELDS)) {
			const value = source[field];
			if (typeof value === "string" || typeof value === "number")
				attributes[attribute] = field === "result_code" ? String(value) : value;
		}
	}
	return attributes;
};

export const traceJob =
	<J extends TracedJob, A extends unknown[], R>(
		tracing: Tracing,
		queue: string,
		processor: (job: J, ...rest: A) => Promise<R>,
	) =>
	(job: J, ...rest: A): Promise<R> => {
		// SAFETY: queue job data is always a plain object written by Senly's enqueue helpers.
		const data = job.data as Readonly<Record<string, unknown>>;
		const type = typeof data.type === "string" ? data.type : job.name;
		return tracing.run(
			`${queue} ${type}`,
			{
				kind: SPAN_KIND.CONSUMER,
				attributes: {
					"messaging.system": "bullmq",
					"messaging.destination.name": queue,
					"messaging.message.id": job.id,
					"senly.job.type": type,
					"senly.job.attempt": job.attemptsMade + 1,
					...jobAttributes(data),
				},
			},
			() => processor(job, ...rest),
		);
	};
