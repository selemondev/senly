import { AsyncLocalStorage } from "node:async_hooks";

import type * as OpenTelemetry from "@opentelemetry/api";
import { redactStringValue } from "@senly/logger";
import * as z from "zod";

import { importPeer } from "@/core/utils/optional-package";

export type SpanAttributeValue = string | number | boolean;

/** The parts of an OpenTelemetry `Span` that Senly calls. */
export interface SenlySpan {
	setAttribute(key: string, value: SpanAttributeValue): void;
	setStatus(status: { code: number; message?: string }): void;
	recordException(exception: Error | string): void;
	updateName(name: string): void;
	end(): void;
}

export interface SenlySpanOptions {
	kind?: number;
	attributes?: Record<string, SpanAttributeValue>;
}

/** The parts of an OpenTelemetry `Tracer` that Senly calls; any OpenTelemetry tracer fits. */
export interface SenlyTracer {
	// STRUCTURAL: mirrors `@opentelemetry/api` `Tracer.startActiveSpan` generic callback constraint.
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
	setAttribute: () => {},
	setStatus: () => {},
	recordException: () => {},
	updateName: () => {},
	end: () => {},
};

export const noopTracing: Tracing = {
	run: (_name, _options, fn) => fn(noopSpan),
};

const definedAttributes = (
	attributes: TraceOptions["attributes"],
): Record<string, SpanAttributeValue> =>
	Object.fromEntries(
		Object.entries(attributes ?? {}).flatMap(
			([key, value]): [string, SpanAttributeValue][] =>
				value === undefined ? [] : [[key, value]],
		),
	);

const REDACTION = { redactPhoneNumbers: true } as const;

// STRUCTURAL: redacts arbitrary thrown values from catch blocks before span export.
const redactedException = (error: unknown): Error | string => {
	if (!(error instanceof Error))
		return redactStringValue(String(error), REDACTION);
	const redacted = new Error(redactStringValue(error.message, REDACTION));
	redacted.name = error.name;
	if ("code" in error && error.code !== undefined)
		Object.assign(redacted, { code: error.code });
	redacted.stack = error.stack
		? redactStringValue(error.stack, REDACTION)
		: undefined;
	return redacted;
};

// STRUCTURAL: records arbitrary thrown values from catch blocks onto an active span.
export const markSpanError = (span: SenlySpan, error: unknown): void => {
	const exception = redactedException(error);
	span.recordException(exception);
	span.setStatus({
		code: SPAN_STATUS_ERROR,
		message: exception instanceof Error ? exception.message : exception,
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

const routeIdParamsSchema = z.object({ id: z.string() });

export const recordRoute = (route: string, params: unknown): void => {
	const record = routeStore.getStore();
	if (!record || record.route !== undefined) return;
	record.route = route;
	if (route.startsWith("/payment_intents/:id")) {
		const parsed = routeIdParamsSchema.safeParse(params);
		if (parsed.success) record.paymentIntentId = parsed.data.id;
	}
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

const JOB_FIELDS = [
	["payment_intent_id", "senly.payment_intent.id"],
	["invoice_id", "senly.invoice.id"],
	["subscription_id", "senly.subscription.id"],
	["result_code", "senly.provider.result_code"],
	["event_type", "senly.webhook.event_type"],
] as const;

const optionalJobScalarSchema = z
	.union([z.string(), z.number()])
	.optional()
	.catch(undefined);

const jobFieldsSchema = z.object({
	payment_intent_id: optionalJobScalarSchema,
	invoice_id: optionalJobScalarSchema,
	subscription_id: optionalJobScalarSchema,
	result_code: optionalJobScalarSchema,
	event_type: optionalJobScalarSchema,
});

const jobEnvelopeSchema = jobFieldsSchema.extend({
	type: z.string().optional().catch(undefined),
	data: jobFieldsSchema.optional().catch(undefined),
});

type JobEnvelope = z.infer<typeof jobEnvelopeSchema>;

const jobAttributes = (
	envelope: JobEnvelope | undefined,
): Record<string, SpanAttributeValue> => {
	if (!envelope) return {};
	const sources = envelope.data ? [envelope, envelope.data] : [envelope];
	const entries: [string, SpanAttributeValue][] = [];
	for (const source of sources) {
		for (const [field, attribute] of JOB_FIELDS) {
			const value = source[field];
			if (value !== undefined) {
				entries.push([
					attribute,
					field === "result_code" ? String(value) : value,
				]);
			}
		}
	}
	return Object.fromEntries(entries);
};

export const traceJob =
	<J extends TracedJob, A extends unknown[], R>(
		tracing: Tracing,
		queue: string,
		processor: (job: J, ...rest: A) => Promise<R>,
	) =>
	(job: J, ...rest: A): Promise<R> => {
		const parsed = jobEnvelopeSchema.safeParse(job.data);
		const envelope = parsed.success ? parsed.data : undefined;
		const type = envelope?.type ?? job.name;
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
					...jobAttributes(envelope),
				},
			},
			() => processor(job, ...rest),
		);
	};
