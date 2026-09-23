import type { WideEvent } from "evlog";
import { createStreamDrain } from "evlog/stream";

export type LogStreamFilter = (event: WideEvent) => boolean;
export type LogStreamListener = (event: WideEvent) => void | Promise<void>;

export interface LogStreamOptions {
	buffer?: number;
	filter?: LogStreamFilter;
	perSubscriberQueue?: number;
}

export interface LogStream {
	drain(event: WideEvent): void;
	subscribe(
		listener: LogStreamListener,
		options?: { filter?: LogStreamFilter },
	): () => void;
	recent(filter?: LogStreamFilter): WideEvent[];
	[Symbol.asyncIterator](): AsyncIterator<WideEvent>;
}

/**
 * Adapts evlog streams to WideEvent inputs, subscriber filters, isolated
 * asynchronous listeners, and filterable history.
 */
export const createLogStream = (options: LogStreamOptions = {}): LogStream => {
	const inner = createStreamDrain({
		buffer: Math.max(0, options.buffer ?? 100),
		filter: options.filter,
		perSubscriberQueue: Math.max(1, options.perSubscriberQueue ?? 100),
	});

	return {
		drain(event) {
			void inner.drain({ event });
		},
		subscribe(listener, subscribeOptions) {
			return inner.subscribe((event) => {
				if (subscribeOptions?.filter && !subscribeOptions.filter(event)) {
					return;
				}
				try {
					void Promise.resolve(listener(event)).catch(() => {});
				} catch {}
			});
		},
		recent(filter) {
			const events = inner.recent();
			return filter ? events.filter(filter) : [...events];
		},
		[Symbol.asyncIterator]() {
			return inner.events();
		},
	};
};

export const createStream = createLogStream;

let defaultStream = createLogStream();

export const setDefaultLogStream = (stream: LogStream): void => {
	defaultStream = stream;
};

export const getDefaultLogStream = (): LogStream => defaultStream;

export const subscribeToLogs = (
	listener: LogStreamListener,
	options?: { filter?: LogStreamFilter },
): (() => void) => defaultStream.subscribe(listener, options);

export const getRecentLogs = (filter?: LogStreamFilter): WideEvent[] =>
	defaultStream.recent(filter);

/** The facets a runtime-event record keeps in its event payload. */
const PAYLOAD_FACETS = ["domain", "action", "outcome"] as const;

const objectOf = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

const textOf = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

/**
 * One log record with its summary facets at the top level, where readers
 * filter and render them. A runtime-event record keeps them nested: `domain`,
 * `action` and `outcome` in `event.data`, the message in the last
 * `requestLogs` entry (else `event.type`). Those are lifted here; a field the
 * record already carries at the top level wins, the nested originals stay
 * where they are, anything that is not a string reads as absent, and a record
 * with nothing to lift is returned as is.
 */
export const normalizeLogRecord = (
	record: Record<string, unknown>,
): Record<string, unknown> => {
	const event = objectOf(record.event);
	const data = objectOf(event?.data);
	let lifted: Record<string, unknown> | undefined;
	if (data !== undefined) {
		for (const key of PAYLOAD_FACETS) {
			const value = textOf(data[key]);
			if (value !== undefined && record[key] === undefined) {
				lifted ??= { ...record };
				lifted[key] = value;
			}
		}
	}
	if (record.message === undefined) {
		const requestLogs = record.requestLogs;
		const message =
			(Array.isArray(requestLogs)
				? textOf(objectOf(requestLogs.at(-1))?.message)
				: undefined) ?? textOf(event?.type);
		if (message !== undefined) {
			lifted ??= { ...record };
			lifted.message = message;
		}
	}
	return lifted ?? record;
};
