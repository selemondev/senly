import type { Ingestion } from "./ingestion";
import type { JsonValue } from "./types";

type HrTime = [number, number];

/** The part of an OpenTelemetry `ReadableSpan` the exporter reads. */
export interface ReadableSpanLike {
	readonly name: string;
	readonly attributes: object;
	readonly startTime: HrTime;
	readonly endTime: HrTime;
	readonly parentSpanContext?: { spanId: string } | undefined;
	spanContext(): { traceId: string; spanId: string };
}

export interface ExportResult {
	code: 0 | 1;
	error?: Error;
}

export interface SenlyTraceExporterOptions {
	/** The `Ingestion` that sends the events. */
	ingestion: Ingestion;
	/** Span attribute that holds the Senly `external_customer_id`. Defaults to `externalCustomerId`. */
	customerAttribute?: string;
}

const millisecondsOf = ([seconds, nanoseconds]: HrTime) =>
	seconds * 1000 + nanoseconds / 1_000_000;

/** An OpenTelemetry span exporter that sends each span with a customer attribute as one meter event named after the span. */
export class SenlyTraceExporter {
	readonly #ingestion: Ingestion;
	readonly #customerAttribute: string;

	constructor(options: SenlyTraceExporterOptions) {
		this.#ingestion = options.ingestion;
		this.#customerAttribute = options.customerAttribute ?? "externalCustomerId";
	}

	export(
		spans: readonly ReadableSpanLike[],
		resultCallback: (result: ExportResult) => void,
	): void {
		try {
			for (const span of spans) this.#send(span);
			resultCallback({ code: 0 });
		} catch (error) {
			resultCallback({
				code: 1,
				error: error instanceof Error ? error : new Error(String(error)),
			});
		}
	}

	forceFlush(): Promise<void> {
		return this.#ingestion.flush();
	}

	shutdown(): Promise<void> {
		return this.#ingestion.flush();
	}

	#send(span: ReadableSpanLike) {
		const properties: Record<string, JsonValue> = JSON.parse(
			JSON.stringify(span.attributes),
		);
		const customer = properties[this.#customerAttribute];
		if (
			customer === undefined ||
			customer === null ||
			customer === "" ||
			customer instanceof Object
		) {
			return;
		}
		delete properties[this.#customerAttribute];
		const { traceId, spanId } = span.spanContext();
		properties.trace_id = traceId;
		properties.span_id = spanId;
		const parentSpanId = span.parentSpanContext?.spanId;
		if (parentSpanId) properties.parent_span_id = parentSpanId;
		properties.duration_ms = Math.max(
			0,
			Math.round(millisecondsOf(span.endTime) - millisecondsOf(span.startTime)),
		);
		properties.strategy = "opentelemetry";
		const accepted = this.#ingestion.send({
			external_customer_id: String(customer),
			event_name: span.name,
			properties,
			idempotency_key: `${traceId}:${spanId}`,
			timestamp: new Date(Math.min(millisecondsOf(span.endTime), Date.now())),
		});
		if (!accepted) throw new Error("Ingestion queue full");
	}
}
