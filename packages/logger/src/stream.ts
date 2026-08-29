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
