import type { IngestionError } from "./errors";

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

/** One `POST /meter_events` body, as `billing.meterEvents.batch` accepts it. */
export interface MeterEvent {
	external_customer_id: string;
	event_name: string;
	properties: Record<string, JsonValue>;
	idempotency_key: string;
	timestamp: Date;
}

/** Anything with Senly's `meterEvents.batch`, usually the instance `createSenly()` returns. */
export interface MeterEventSink {
	meterEvents: {
		batch(input: { events: MeterEvent[] }): Promise<object>;
	};
}

export interface StoredCheckpoint {
	readonly revision: string;
	readonly value: string;
}

export interface IngestionStore {
	readonly durable?: boolean;
	/** Confirm first use against an independent registry when a durable store returns null. */
	confirmNew?(key: string): Promise<boolean>;
	get(key: string): Promise<StoredCheckpoint | null>;
	/** Accept an exact replay or atomically match both revision and value. For first use, expect null and undefined. */
	compareAndSwap(
		key: string,
		expectedRevision: string | null,
		next: StoredCheckpoint,
		expectedValue: string | undefined,
	): Promise<boolean>;
}

/** Exclusive lease for one series checkpoint with methods to compare-and-swap, renew, and release ownership. */
export interface SeriesLease {
	readonly checkpoint: StoredCheckpoint | null;
	readonly renewEveryMs: number;
	renew(): Promise<boolean>;
	release(): Promise<void>;
	compareAndSwap(
		expected: StoredCheckpoint | null,
		next: StoredCheckpoint,
	): Promise<boolean>;
}

export interface LeasedIngestionStore {
	readonly durable: boolean;
	readonly storeId: string;
	/** Claims the exclusive `SeriesLease` for `key`, or returns `null` when another writer holds it. */
	acquire(key: string): Promise<SeriesLease | null>;
}

/** The customer, and for hardware the device, a client measures. */
export interface IngestionCustomer {
	externalCustomerId: string;
	device?: string;
}

export type SendOutcome = "recorded" | "rejected" | "unsent" | "mismatch";

export interface IngestionRuntime {
	readonly store: IngestionStore | LeasedIngestionStore;
	forgetTransient?(key: string): void;
	isClosing?(): boolean;
	onClose?(release: () => void): void;
	beginOperation?(): {
		send(
			event: MeterEvent,
			settled?: (outcome: SendOutcome) => Promise<void>,
		): boolean;
		finish(): void;
	};
	reserveEvents(count: number): boolean;
	reserveRecovery(count: number): number;
	cancelEvents(reserved: number): void;
	sendReserved(
		event: MeterEvent,
		signal?: AbortSignal,
		onSettled?: (outcome: SendOutcome) => void,
	): Promise<SendOutcome>;
	reserveReading(): boolean;
	releaseReading(): void;
	send(event: MeterEvent): Promise<SendOutcome>;
	report(error: IngestionError): void;
	series<T extends DueSeries>(key: string, create: () => T): T;
}

export interface DueSeries {
	readonly hasBacklog: boolean;
	emitIfDue(now: number, force: boolean): Promise<void>;
	idle(): Promise<void>;
	release?(): Promise<void>;
}

export interface StrategyContext {
	eventName: string;
	externalCustomerId: string;
	device: string;
	runtime: IngestionRuntime;
}

/** Measures one kind of work and returns the client that sends its events. */
export interface IngestionStrategy<Client> {
	readonly name: string;
	client(context: StrategyContext): Client;
}

export interface RecordOptions {
	/** When the reading was taken, in milliseconds or as a Date. Defaults to now. */
	at?: Date | number;
	/** Unique reading id; `DeltaStrategy` uses it so a resent reading is billed once. */
	id?: string;
}

/** Outcome of a `record()` call, with status `persisted`, `buffered`, `retry`, `rejected`, or `conflict`. */
export type ReadingResult =
	| { status: "persisted" }
	| { status: "buffered"; reason: "INTERVAL" | "MEMORY" | "STORE_FAILED" }
	| { status: "retry"; reason: "QUEUE_FULL" | "STORE_FAILED" | "SERIES_BUSY" }
	| {
			status: "rejected";
			reason:
				| "INVALID_READING"
				| "CLOSED"
				| "OUT_OF_ORDER"
				| "COUNTER_DECREASED"
				| "INVALID_CHECKPOINT";
	  }
	| { status: "conflict" };

export interface ReadingClient {
	record(value: number, options?: RecordOptions): Promise<ReadingResult>;
}
