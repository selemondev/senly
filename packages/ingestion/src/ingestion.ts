import { IngestionError } from "./errors";
import { Outbox, type QueueStats } from "./outbox";
import type {
	DueSeries,
	IngestionCustomer,
	IngestionRuntime,
	IngestionStore,
	IngestionStrategy,
	MeterEvent,
	MeterEventSink,
} from "./types";

export interface IngestionOptions {
	/** Where events go: the Senly instance, or anything with `meterEvents.batch`. */
	billing: MeterEventSink;
	/** Keeps counter and gauge checkpoints across restarts. Defaults to process memory. */
	store?: IngestionStore;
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
	/** Sends every pending reading and queued event once, then stops the timer. */
	close(): Promise<void>;
}

/** An `IngestionStore` that lives in process memory; checkpoints are lost on restart. */
export const memoryStore = (): IngestionStore => {
	const values = new Map<string, string>();
	return {
		get: async (key) => values.get(key),
		set: async (key, value) => values.set(key, value),
	};
};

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
	const runtime: IngestionRuntime = {
		store: options.store ?? memoryStore(),
		send: (event) => outbox.send(event),
		reserveEvents: (count) => outbox.reserveEvents(count),
		sendReserved: (event) => outbox.sendReserved(event),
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

	const emitSeries = async (force: boolean) => {
		const now = Date.now();
		await Promise.all(
			[...series.values()].map((item) => item.emitIfDue(now, force)),
		);
	};

	let emitting = false;
	let sending = false;
	const timer = setInterval(() => {
		if (!emitting) {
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
				client: (customer) =>
					strategy.client({
						eventName,
						externalCustomerId: customer.externalCustomerId,
						device: customer.device ?? DEFAULT_DEVICE,
						runtime,
					}),
			}),
		}),
		stats: () => outbox.stats(),
		send: (event) => {
			if (!outbox.reserveEvents(1)) return false;
			void outbox.sendReserved(event);
			return true;
		},
		flush: async () => {
			await emitSeries(true);
			await outbox.flush("now");
		},
		close: async () => {
			clearInterval(timer);
			await emitSeries(true);
			await outbox.flush("final");
			await Promise.all([...series.values()].map((item) => item.idle()));
		},
	};
}
