import { IngestionError } from "./errors";
import { Outbox, type QueueStats } from "./outbox";
import type {
	DueSeries,
	IngestionCustomer,
	IngestionRuntime,
	IngestionStore,
	LeasedIngestionStore,
	IngestionStrategy,
	MeterEvent,
	MeterEventSink,
	StoredCheckpoint,
} from "./types";

export interface IngestionOptions {
	/** Where events go: the Senly instance, or anything with `meterEvents.batch`. */
	billing: MeterEventSink;
	/** Share a persistent store across workers to recover counters, gauges and OpenAI background responses. Defaults to process memory. */
	store?: IngestionStore | LeasedIngestionStore;
	/** Maximum pending events and, separately, concurrent hardware readings. Defaults to 10,000. */
	maxPending?: number;
	/** Milliseconds between batch sends and due-reading checks. Defaults to 1000. */
	flushInterval?: number;
	/** Receives every `IngestionError`. Defaults to `console.error`; sending never throws into the caller. */
	onError?: (error: IngestionError) => void;
}

/** A strategy bound to one event name; `client()` returns the measuring client for one customer. */
export interface IngestionPipeline<Client> {
	readonly eventName: string;
	client(customer: IngestionCustomer): Client;
	report(error: IngestionError): void;
}

export interface Ingestion {
	strategy<Client>(strategy: IngestionStrategy<Client>): {
		ingest(eventName: string): IngestionPipeline<Client>;
	};
	/** Queues one meter event, for events no strategy builds. */
	send(event: MeterEvent): boolean;
	stats(): QueueStats;
	/** Sends every gathered reading and queued event now, without waiting for retry backoff. */
	flush(): Promise<void>;
	/** Waits for active model calls and streams, then flushes the queue. Abort the wait to report unfinished calls and flush immediately. */
	close(options?: { signal?: AbortSignal }): Promise<void>;
}

/** An `IngestionStore` that lives in process memory; checkpoints are lost on restart. */
export const memoryStore = (): IngestionStore => createMemoryStore(new Map());

function createMemoryStore(
	values: Map<string, StoredCheckpoint>,
): IngestionStore {
	return {
		get: async (key) => values.get(key) ?? null,
		compareAndSwap: async (key, expected, next, expectedValue) => {
			const current = values.get(key);
			if (current?.revision === next.revision)
				return current.value === next.value;
			if (
				(current?.revision ?? null) !== expected ||
				current?.value !== expectedValue
			)
				return false;
			values.set(key, Object.freeze({ ...next }));
			return true;
		},
	};
}

const DEFAULT_DEVICE = "default";

export function Ingestion(options: IngestionOptions): Ingestion {
	const report =
		options.onError ??
		((error: IngestionError) => {
			console.error(error);
		});
	const guard = async (work: () => Promise<void>, message: string) => {
		try {
			await work();
		} catch (error) {
			report(new IngestionError("SEND_FAILED", message, { cause: error }));
		}
	};
	const outbox = new Outbox(options.billing, report, options.maxPending);
	const series = new Map<string, DueSeries>();
	const operations = new Set<() => void>();
	const acknowledgments = new Set<Promise<void>>();
	const releases = new Set<() => void>();
	let drained: (() => void) | undefined;
	let closing: Promise<void> | undefined;
	const transient = new Map<string, StoredCheckpoint>();
	const runtime: IngestionRuntime = {
		store: options.store ?? createMemoryStore(transient),
		forgetTransient: options.store ? undefined : (key) => transient.delete(key),
		isClosing: () => closing !== undefined,
		onClose: (release) => releases.add(release),
		beginOperation() {
			if (closing) throw new Error("Ingestion is closed");
			const finish = () => {
				if (operations.delete(finish) && !operations.size) drained?.();
			};
			operations.add(finish);
			return {
				send(event, settled) {
					if (!operations.has(finish) || !outbox.reserveEvents(1)) return false;
					const sent = outbox.sendReserved(event);
					if (settled)
						void sent.then((outcome) => {
							const done = guard(
								() => settled(outcome),
								"Saving the delivery outcome failed",
							);
							acknowledgments.add(done);
							void done.finally(() => acknowledgments.delete(done));
						});
					return true;
				},
				finish,
			};
		},
		send: (event) => (closing ? Promise.resolve("unsent") : outbox.send(event)),
		reserveEvents: (count) => outbox.reserveEvents(count),
		cancelEvents: (reserved) => outbox.cancelEvents(reserved),
		reserveRecovery: (count) => outbox.reserveRecovery(count),
		sendReserved: (event, signal, onSettled) =>
			outbox.sendReserved(event, signal, onSettled),
		reserveReading: () => outbox.reserveReading(),
		releaseReading: () => outbox.releaseReading(),
		report,
		series: <T extends DueSeries>(key: string, create: () => T): T => {
			const existing = series.get(key);
			if (existing) {
				// SAFETY: a key is only ever created by the strategy that names it, so the stored series has that strategy's type.
				return existing as T;
			}
			const created = create();
			series.set(key, created);
			return created;
		},
	};

	const waitForOperations = async (signal?: AbortSignal) => {
		if (!operations.size) return;
		await outbox.flush("due");
		if (operations.size && !signal?.aborted) {
			const { promise, resolve } = Promise.withResolvers<void>();
			drained = () => resolve();
			signal?.addEventListener("abort", drained, { once: true });
			await promise;
			signal?.removeEventListener("abort", drained);
			drained = undefined;
		}
		if (operations.size) {
			const remaining = operations.size;
			operations.clear();
			report(
				new IngestionError(
					"SEND_FAILED",
					`Shutdown interrupted ${remaining} calls before usage arrived.`,
				),
			);
		}
	};

	const emitSeries = async (force: boolean) => {
		const now = Date.now();
		await Promise.all(
			[...series.values()].map((item) => item.emitIfDue(now, force)),
		);
	};

	const drain = async (mode: "now" | "final") => {
		await emitSeries(true);
		for (;;) {
			await outbox.flush(mode);
			await Promise.all(acknowledgments);
			const { pendingEvents, limit, retryAttempt } = outbox.stats();
			if (retryAttempt || pendingEvents >= limit) return;
			const waiting = [...series.values()].filter((item) => item.hasBacklog);
			if (!waiting.length) return;
			await Promise.all(
				waiting.map((item) => item.emitIfDue(Date.now(), true)),
			);
		}
	};

	let emitting = false;
	let sending = false;
	const timer = setInterval(() => {
		if (!closing && !emitting) {
			emitting = true;
			void guard(
				() => emitSeries(false),
				"Gathering due readings failed",
			).finally(() => {
				emitting = false;
			});
		}
		if (!sending) {
			sending = true;
			void guard(
				() => outbox.flush("due"),
				"Sending queued events failed",
			).finally(() => {
				sending = false;
			});
		}
	}, options.flushInterval ?? 1000);
	timer.unref?.();

	return {
		strategy: (strategy) => ({
			ingest: (eventName) => ({
				eventName,
				report,
				client: (customer) => {
					if (closing) throw new Error("Ingestion is closed");
					return strategy.client({
						eventName,
						externalCustomerId: customer.externalCustomerId,
						device: customer.device ?? DEFAULT_DEVICE,
						runtime,
					});
				},
			}),
		}),
		stats: () => outbox.stats(),
		send: (event) => {
			if (closing || !outbox.reserveEvents(1)) return false;
			void outbox.sendReserved(event);
			return true;
		},
		flush: () => closing ?? drain("now"),
		close: ({ signal } = {}) => {
			closing ??= Promise.resolve().then(async () => {
				try {
					await waitForOperations(signal);
					clearInterval(timer);
					await drain("final");
					await Promise.all([...series.values()].map((item) => item.idle()));
				} finally {
					clearInterval(timer);
					await Promise.all(
						[...series.values()].map((item) => item.release?.()),
					);
					for (const release of releases) release();
					releases.clear();
				}
			});
			return closing;
		},
	};
}
