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

export interface NormalizedLogFacets {
	domain?: string;
	action?: string;
	outcome?: string;
	message?: string;
}

const isPlainObject = (value: unknown): value is object =>
	Object(value) === value &&
	!(value instanceof Function) &&
	!Array.isArray(value);

const isStringValue = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]" &&
	Object(value) !== value;

export const normalizeLogRecord = <T extends object>(
	record: T,
): T & NormalizedLogFacets => {
	const rawEvent = "event" in record ? record.event : undefined;
	const event = isPlainObject(rawEvent) ? rawEvent : undefined;
	const rawData =
		event !== undefined && "data" in event ? event.data : undefined;
	const data = isPlainObject(rawData) ? rawData : undefined;

	const lifted: NormalizedLogFacets = {};
	let hasLifted = false;
	if (data !== undefined) {
		if (
			"domain" in data &&
			isStringValue(data.domain) &&
			(!("domain" in record) || record.domain === undefined)
		) {
			lifted.domain = data.domain;
			hasLifted = true;
		}
		if (
			"action" in data &&
			isStringValue(data.action) &&
			(!("action" in record) || record.action === undefined)
		) {
			lifted.action = data.action;
			hasLifted = true;
		}
		if (
			"outcome" in data &&
			isStringValue(data.outcome) &&
			(!("outcome" in record) || record.outcome === undefined)
		) {
			lifted.outcome = data.outcome;
			hasLifted = true;
		}
	}
	if (!("message" in record) || record.message === undefined) {
		const requestLogs =
			"requestLogs" in record ? record.requestLogs : undefined;
		const lastLog: unknown = Array.isArray(requestLogs)
			? requestLogs.at(-1)
			: undefined;
		const lastMessage =
			isPlainObject(lastLog) &&
			"message" in lastLog &&
			isStringValue(lastLog.message)
				? lastLog.message
				: undefined;
		const eventType =
			event !== undefined && "type" in event && isStringValue(event.type)
				? event.type
				: undefined;
		const message = lastMessage ?? eventType;
		if (message !== undefined) {
			lifted.message = message;
			hasLifted = true;
		}
	}
	if (!hasLifted) {
		// SAFETY: no facets were lifted, so returning `record` preserves identity and all existing fields.
		return record as T & NormalizedLogFacets;
	}
	return { ...record, ...lifted };
};
