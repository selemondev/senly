import { randomUUID } from "node:crypto";

import { IngestionError } from "./errors";
import { parseJson } from "./json";
import type {
	DueSeries,
	JsonValue,
	MeterEvent,
	RecordOptions,
	StrategyContext,
} from "./types";

export const MAX_EVENT_VALUE = 2_147_483_647;
export const ROUNDING_SLACK = 1e-6;
/** One emission bills at most 1000 events, so a bad reading cannot flood billing or stall the process. */
export const MAX_EMISSION_UNITS = MAX_EVENT_VALUE * 1000;

export const reportTooLarge = (
	context: StrategyContext,
	value: number,
	at: number,
) =>
	context.runtime.report(
		new IngestionError(
			"INVALID_READING",
			`Reading ${value} at ${at} for ${context.eventName} on device ${context.device} would bill more than ${MAX_EMISSION_UNITS} units at once. The reading was skipped.`,
		),
	);

export type Sample = { value: number; at: number };

export type Accumulate = (
	previous: Sample | undefined,
	current: Sample,
) => number | null;

type Pending = { key: string; value: number; at: number };

type Checkpoint = {
	settings?: string;
	epoch: string;
	seq: number;
	last?: Sample;
	carry: number;
	pending: Pending[];
};

type JsonObject = { [key: string]: JsonValue };

const isString = (value: JsonValue | undefined): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const isJsonObject = (value: JsonValue | undefined): value is JsonObject =>
	value instanceof Object && !Array.isArray(value);

const ownField = (value: JsonObject, key: string): JsonValue | undefined =>
	Object.hasOwn(value, key) ? value[key] : undefined;

const isSample = (value: JsonValue | undefined): value is Sample =>
	isJsonObject(value) &&
	Number.isFinite(ownField(value, "value")) &&
	Number.isFinite(ownField(value, "at"));

const isPending = (value: JsonValue | undefined): value is Pending =>
	isJsonObject(value) &&
	isString(ownField(value, "key")) &&
	Number.isFinite(ownField(value, "value")) &&
	Number.isFinite(ownField(value, "at"));

const isCheckpoint = (value: JsonValue | undefined): value is Checkpoint => {
	if (!isJsonObject(value)) return false;
	const settings = ownField(value, "settings");
	const last = ownField(value, "last");
	const pending = ownField(value, "pending");
	return (
		isString(ownField(value, "epoch")) &&
		Number.isFinite(ownField(value, "seq")) &&
		Number.isFinite(ownField(value, "carry")) &&
		(settings === undefined || isString(settings)) &&
		(last === undefined || isSample(last)) &&
		Array.isArray(pending) &&
		pending.every(isPending)
	);
};

export interface SeriesConfig {
	strategy: string;
	settings: string;
	checkpointSettings: string;
	property: string;
	interval: number;
	accumulate: Accumulate;
	/** A valid reading is below this value, for example the register size of a counter. */
	below?: number;
}

export const timeOf = (options: RecordOptions | undefined) => {
	const at = options?.at;
	if (at === undefined) return Date.now();
	return at instanceof Date ? at.getTime() : at;
};

const MAX_CLOCK_AHEAD_MS = 5 * 60_000;

export const assertReading = (
	context: StrategyContext,
	value: number,
	at: number,
	below = Number.POSITIVE_INFINITY,
) => {
	if (
		Number.isFinite(value) &&
		value >= 0 &&
		value < below &&
		Number.isFinite(at) &&
		at <= Date.now() + MAX_CLOCK_AHEAD_MS
	) {
		return true;
	}
	context.runtime.report(
		new IngestionError(
			"INVALID_READING",
			`Reading ${value} at ${at} for ${context.eventName} on device ${context.device} is not a finite, non-negative number${below === Number.POSITIVE_INFINITY ? "" : ` below ${below}`} taken no later than 5 minutes from now`,
		),
	);
	return false;
};

export const seriesKey = (strategy: string, context: StrategyContext) =>
	`senly:ingestion:${JSON.stringify([strategy, context.eventName, context.externalCustomerId, context.device])}`;

export const meterEvent = (
	context: StrategyContext,
	strategy: string,
	properties: Record<string, JsonValue>,
	idempotencyKey: string,
	at: number,
): MeterEvent => ({
	external_customer_id: context.externalCustomerId,
	event_name: context.eventName,
	properties: { ...properties, device: context.device, strategy },
	idempotency_key: idempotencyKey,
	timestamp: new Date(at),
});

export const splitValue = (total: number) => {
	const parts: number[] = [];
	for (let rest = total; rest > 0; rest -= MAX_EVENT_VALUE) {
		parts.push(Math.min(rest, MAX_EVENT_VALUE));
	}
	return parts;
};

export class AccumulatingSeries implements DueSeries {
	readonly #context: StrategyContext;
	readonly #config: SeriesConfig;
	readonly #key: string;
	#chain: Promise<unknown> = Promise.resolve();
	#checkpoint: Checkpoint | undefined;
	#last: Sample | undefined;
	#unbilled = 0;
	#reserved = 0;
	#lastEmitAt = Date.now();
	readonly #inFlight = new Set<Promise<void>>();
	readonly #unsaved: Pending[] = [];
	#saved = true;
	#settled = new Set<string>();
	#forgetting: Promise<void> | undefined;

	static open(context: StrategyContext, config: SeriesConfig) {
		const key = seriesKey(config.strategy, context);
		const series = context.runtime.series(
			key,
			() => new AccumulatingSeries(context, config, key),
		);
		if (series.#config.settings !== config.settings) {
			throw new RangeError(
				`Conflicting ${config.strategy} settings for ${context.eventName} on device ${context.device}. Use the same settings for this series.`,
			);
		}
		return series;
	}

	private constructor(
		context: StrategyContext,
		config: SeriesConfig,
		key: string,
	) {
		this.#context = context;
		this.#config = config;
		this.#key = key;
	}

	async idle(): Promise<void> {
		while (this.#inFlight.size > 0) await Promise.all(this.#inFlight);
		await this.#chain;
	}

	record(value: number, options?: RecordOptions): Promise<void> {
		const at = timeOf(options);
		if (!assertReading(this.#context, value, at, this.#config.below)) {
			return Promise.resolve();
		}
		const { runtime } = this.#context;
		if (!runtime.reserveReading()) return Promise.resolve();
		return this.#run(async (checkpoint) => {
			if (this.#last && at < this.#last.at) return;
			const sample = { value, at };
			const amount = this.#config.accumulate(this.#last, sample);
			if (amount === null) return;
			if (!(this.#unbilled + amount <= MAX_EMISSION_UNITS)) {
				reportTooLarge(this.#context, value, at);
				return;
			}
			const required = Math.ceil(
				Math.max(0, Math.floor(this.#unbilled + amount + ROUNDING_SLACK)) /
					MAX_EVENT_VALUE,
			);
			if (!runtime.reserveEvents(required - this.#reserved)) return;
			this.#reserved = required;
			this.#last = sample;
			this.#unbilled += amount;
			if (Date.now() - this.#lastEmitAt >= this.#config.interval) {
				await this.#emit(checkpoint);
			}
		}).finally(() => runtime.releaseReading());
	}

	emitIfDue(now: number, force: boolean): Promise<void> {
		if (!force && now - this.#lastEmitAt < this.#config.interval) {
			return Promise.resolve();
		}
		return this.#run((checkpoint) => this.#emit(checkpoint));
	}

	#run(task: (checkpoint: Checkpoint) => Promise<void>): Promise<void> {
		const next = this.#chain.then(async () => {
			const checkpoint = await this.#load();
			if (checkpoint) await task(checkpoint);
		});
		this.#chain = next.catch(() => {});
		return next;
	}

	async #load(): Promise<Checkpoint | undefined> {
		if (this.#checkpoint) return this.#checkpoint;
		let raw: string | null | undefined;
		try {
			raw = await this.#context.runtime.store.get(this.#key);
		} catch (error) {
			this.#context.runtime.report(
				new IngestionError(
					"STORE_FAILED",
					`Could not load the checkpoint for ${this.#key}; the reading was skipped`,
					{ cause: error },
				),
			);
			return undefined;
		}
		let checkpoint: Checkpoint = {
			epoch: randomUUID(),
			seq: 0,
			carry: 0,
			pending: [],
		};
		if (raw) {
			const parsed = parseJson(raw);
			if (!isCheckpoint(parsed)) {
				this.#context.runtime.report(
					new IngestionError(
						"STORE_FAILED",
						`Could not parse the checkpoint for ${this.#key}; the reading was skipped`,
					),
				);
				return undefined;
			}
			checkpoint = parsed;
		}
		if (
			checkpoint.settings !== undefined &&
			checkpoint.settings !== this.#config.checkpointSettings
		) {
			this.#context.runtime.report(
				new IngestionError(
					"STORE_FAILED",
					`The saved settings for ${this.#key} differ from this client. Restore the original settings to resume billing.`,
				),
			);
			return undefined;
		}
		checkpoint.settings = this.#config.checkpointSettings;
		if (!this.#context.runtime.reserveEvents(checkpoint.pending.length))
			return undefined;
		this.#checkpoint = checkpoint;
		this.#last = checkpoint.last;
		this.#unbilled = checkpoint.carry;
		for (const pending of checkpoint.pending) this.#dispatch(pending);
		return checkpoint;
	}

	async #emit(checkpoint: Checkpoint) {
		this.#lastEmitAt = Date.now();
		const last = this.#last;
		if (last && last !== checkpoint.last) {
			const whole = Math.max(0, Math.floor(this.#unbilled + ROUNDING_SLACK));
			// Freeze the billing timestamp before saving so a replay matches the original request.
			const at = Math.min(last.at, this.#lastEmitAt);
			const created = splitValue(whole).map((value) => {
				checkpoint.seq += 1;
				return {
					key: `${checkpoint.epoch}:${checkpoint.seq}`,
					value,
					at,
				};
			});
			this.#reserved = 0;
			this.#unbilled -= whole;
			checkpoint.last = last;
			checkpoint.carry = this.#unbilled;
			checkpoint.pending.push(...created);
			this.#unsaved.push(...created);
		} else if (this.#saved && this.#unsaved.length === 0) {
			return;
		}
		if (!(await this.#save(checkpoint))) return;
		for (const pending of this.#unsaved.splice(0)) this.#dispatch(pending);
	}

	#dispatch(pending: Pending) {
		const event = meterEvent(
			this.#context,
			this.#config.strategy,
			{ [this.#config.property]: pending.value },
			pending.key,
			pending.at,
		);
		const done = this.#context.runtime
			.sendReserved(event)
			.then((outcome) =>
				outcome === "unsent" ? undefined : this.#forget(pending.key),
			)
			.finally(() => this.#inFlight.delete(done));
		this.#inFlight.add(done);
	}

	#forget(key: string): Promise<void> {
		this.#settled.add(key);
		this.#forgetting ??= this.#run(async (checkpoint) => {
			this.#forgetting = undefined;
			const settled = this.#settled;
			this.#settled = new Set();
			checkpoint.pending = checkpoint.pending.filter(
				(item) => !settled.has(item.key),
			);
			await this.#save(checkpoint);
		});
		return this.#forgetting;
	}

	async #save(checkpoint: Checkpoint): Promise<boolean> {
		try {
			await this.#context.runtime.store.set(
				this.#key,
				JSON.stringify(checkpoint),
			);
			this.#saved = true;
			return true;
		} catch (error) {
			this.#saved = false;
			this.#context.runtime.report(
				new IngestionError(
					"STORE_FAILED",
					`Could not save the checkpoint for ${this.#key}; its events wait for the next save`,
					{ cause: error },
				),
			);
			return false;
		}
	}
}
