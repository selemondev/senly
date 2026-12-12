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

/** Key-value storage that keeps reading checkpoints across restarts, such as Redis. */
export interface IngestionStore {
	get(key: string): Promise<string | null | undefined>;
	set(key: string, value: string): Promise<object | string | null | undefined>;
}

/** The customer, and for hardware the device, a client measures. */
export interface IngestionCustomer {
	externalCustomerId: string;
	device?: string;
}

export type SendOutcome = "recorded" | "rejected" | "unsent";

export interface IngestionRuntime {
	readonly store: IngestionStore;
	reserveEvents(count: number): boolean;
	sendReserved(event: MeterEvent): Promise<SendOutcome>;
	reserveReading(): boolean;
	releaseReading(): void;
	send(event: MeterEvent): Promise<SendOutcome>;
	report(error: IngestionError): void;
	series<T extends DueSeries>(key: string, create: () => T): T;
}

export interface DueSeries {
	emitIfDue(now: number, force: boolean): Promise<void>;
	idle(): Promise<void>;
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

/** The client every hardware strategy returns. */
export interface ReadingClient {
	record(value: number, options?: RecordOptions): Promise<void>;
}
