import type { MeterEvent } from "./types";

export class InvalidCheckpointError extends Error {}

export type IngestionErrorCode =
	| "QUEUE_FULL"
	| "SEND_FAILED"
	| "EVENT_REJECTED"
	| "INVALID_READING"
	| "COUNTER_DECREASED"
	| "INVALID_MESSAGE"
	| "CHECKPOINT_CONFLICT"
	| "SERIES_BUSY"
	| "STORE_FAILED";

/** Every problem ingestion reports to `onError`; `events` holds the meter events it concerns. */
export class IngestionError extends Error {
	readonly code: IngestionErrorCode;
	readonly events: readonly MeterEvent[];

	constructor(
		code: IngestionErrorCode,
		message: string,
		options: { events?: readonly MeterEvent[]; cause?: unknown } = {},
	) {
		super(message, { cause: options.cause });
		this.name = "IngestionError";
		this.code = code;
		this.events = options.events ?? [];
	}
}
