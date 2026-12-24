import { randomUUID } from "node:crypto";

import {
	CheckpointWriter,
	decodeCheckpoint,
	validTime,
	MAX_EVENT_VALUE,
	ROUNDING_SLACK,
	type Sample,
	type Pending,
	type Checkpoint,
} from "./checkpoint";
import { IngestionError, InvalidCheckpointError } from "./errors";
import type {
	DueSeries,
	SeriesLease,
	StoredCheckpoint,
	ReadingResult,
	JsonValue,
	MeterEvent,
	RecordOptions,
	StrategyContext,
} from "./types";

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

export type Accumulate = (
	previous: Sample | undefined,
	current: Sample,
) => number | null;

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

export const assertReading = (
	context: StrategyContext,
	value: number,
	at: number,
	below = Number.POSITIVE_INFINITY,
) => {
	if (Number.isFinite(value) && value >= 0 && value < below && validTime(at)) {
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
	#writer: CheckpointWriter | undefined;
	#lease: SeriesLease | undefined;
	#renewal: ReturnType<typeof setTimeout> | undefined;
	#closed = false;
	#lastInput = 0;
	#needsRecovery = true;
	readonly #ownership = new AbortController();
	#last: Sample | undefined;
	#unbilled = 0;
	#reserved = 0;
	#unreserved = 0;
	#lastEmitAt = Date.now();
	readonly #inFlight = new Set<Promise<void>>();
	readonly #unsaved: Pending[] = [];
	#saved = true;
	readonly #settled = new Set<string>();
	#forgetting: Promise<void> | undefined;

	static open(context: StrategyContext, config: SeriesConfig) {
		if (
			!("acquire" in context.runtime.store) &&
			!context.runtime.store.compareAndSwap
		) {
			throw new TypeError(
				"Counter and gauge stores require atomic compareAndSwap. Use redisStore(redis, { storeId }) for ioredis.",
			);
		}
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

	get hasBacklog() {
		return this.#unreserved > 0 && this.#saved;
	}

	async idle(): Promise<void> {
		while (this.#inFlight.size > 0) await Promise.all(this.#inFlight);
		await this.#chain;
	}

	record(value: number, options?: RecordOptions): Promise<ReadingResult> {
		if (this.#context.runtime.isClosing?.())
			return Promise.resolve({ status: "rejected", reason: "CLOSED" });
		const at = timeOf(options);
		if (!assertReading(this.#context, value, at, this.#config.below)) {
			return Promise.resolve({ status: "rejected", reason: "INVALID_READING" });
		}
		const { runtime } = this.#context;
		if (!runtime.reserveReading())
			return Promise.resolve({ status: "retry", reason: "QUEUE_FULL" });
		return this.#run(async (checkpoint) => {
			if (this.#unreserved) {
				runtime.report(
					new IngestionError(
						"QUEUE_FULL",
						"Flush pending checkpoint events before retrying this reading.",
					),
				);
				return { status: "retry", reason: "QUEUE_FULL" };
			}
			if (this.#last && at < this.#last.at)
				return { status: "rejected", reason: "OUT_OF_ORDER" };
			const sample = { value, at };
			const amount = this.#config.accumulate(this.#last, sample);
			if (amount === null)
				return { status: "rejected", reason: "COUNTER_DECREASED" };
			if (!(this.#unbilled + amount <= MAX_EMISSION_UNITS)) {
				reportTooLarge(this.#context, value, at);
				return { status: "rejected", reason: "INVALID_READING" };
			}
			const required = Math.ceil(
				Math.max(0, Math.floor(this.#unbilled + amount + ROUNDING_SLACK)) /
					MAX_EVENT_VALUE,
			);
			if (!Number.isSafeInteger(checkpoint.seq + required)) {
				runtime.report(
					new IngestionError(
						"STORE_FAILED",
						`Checkpoint sequence exhausted for ${this.#key}`,
					),
				);
				return { status: "rejected", reason: "INVALID_CHECKPOINT" };
			}
			if (!runtime.reserveEvents(required - this.#reserved))
				return { status: "retry", reason: "QUEUE_FULL" };
			this.#reserved = required;
			this.#last = sample;
			this.#unbilled += amount;
			if (Date.now() - this.#lastEmitAt >= this.#config.interval) {
				return this.#emit(checkpoint);
			}
			return { status: "buffered", reason: "INTERVAL" };
		}, true).finally(() => runtime.releaseReading());
	}

	async emitIfDue(now: number, force: boolean): Promise<void> {
		if (!force && !this.#checkpoint && !this.#needsRecovery) return;
		if (
			!force &&
			(this.#checkpoint || !("acquire" in this.#context.runtime.store)) &&
			now - this.#lastEmitAt < this.#config.interval
		) {
			return Promise.resolve();
		}
		await this.#run((checkpoint) => this.#emit(checkpoint));
	}

	#run(
		task: (checkpoint: Checkpoint) => Promise<ReadingResult>,
		reading = false,
	): Promise<ReadingResult> {
		const next = this.#chain.then(async (): Promise<ReadingResult> => {
			if (this.#closed || this.#ownership.signal.aborted) {
				if (this.#ownership.signal.reason instanceof InvalidCheckpointError)
					return { status: "rejected", reason: "INVALID_CHECKPOINT" };
				if (reading) this.#reportConflict();
				return { status: "conflict" };
			}
			const newlyLoaded = !this.#checkpoint;
			const loaded = this.#checkpoint ?? (await this.#load(reading));
			if ("status" in loaded) return loaded;
			if (reading) this.#lastInput = Date.now();
			if (newlyLoaded && this.#lease && !reading && !loaded.pending.length) {
				this.#checkpoint = undefined;
				this.#writer = undefined;
				await this.#releaseLease();
				return this.#accepted();
			}
			return task(loaded);
		});
		this.#chain = next.catch(() => {});
		return next;
	}

	async release() {
		this.#closed = true;
		await this.#releaseLease();
	}

	async #releaseLease() {
		clearTimeout(this.#renewal);
		const lease = this.#lease;
		this.#lease = undefined;
		if (!lease) return;
		try {
			await lease.release();
		} catch (cause) {
			this.#context.runtime.report(
				new IngestionError(
					"STORE_FAILED",
					"Could not release the series lease. It will expire.",
					{ cause },
				),
			);
		}
	}

	#scheduleRenewal(lease: SeriesLease) {
		this.#renewal = setTimeout(() => {
			this.#chain = this.#chain
				.then(async () => {
					if (this.#lease !== lease || this.#ownership.signal.aborted) return;
					try {
						if (
							this.#saved &&
							!this.#unsaved.length &&
							!this.#checkpoint?.pending.length &&
							this.#last === this.#checkpoint?.last &&
							Date.now() - this.#lastInput >= lease.renewEveryMs * 3
						) {
							this.#checkpoint = undefined;
							this.#writer = undefined;
							await this.#releaseLease();
							return;
						}
						if (await lease.renew()) {
							if (this.#lease === lease) this.#scheduleRenewal(lease);
							return;
						}
					} catch (cause) {
						if (cause instanceof InvalidCheckpointError) {
							this.#stop(cause);
							this.#rejectCheckpoint(cause);
							return;
						}
						this.#stop();
						this.#context.runtime.report(
							new IngestionError(
								"STORE_FAILED",
								"Could not verify the series lease.",
								{ cause },
							),
						);
						return;
					}
					this.#stop();
					this.#reportConflict();
				})
				.catch(() => {});
		}, lease.renewEveryMs);
		this.#renewal.unref?.();
	}

	async #load(reading: boolean): Promise<Checkpoint | ReadingResult> {
		const { runtime } = this.#context;
		const { store } = runtime;
		let entry: StoredCheckpoint | null;
		let scope = this.#key;
		let swap: SeriesLease["compareAndSwap"];
		try {
			if ("acquire" in store) {
				const lease = await store.acquire(this.#key);
				if (!lease) {
					this.#needsRecovery = true;
					if (reading)
						runtime.report(
							new IngestionError(
								"SERIES_BUSY",
								"Another writer holds the series lease. Retry this reading in order.",
							),
						);
					return { status: "retry", reason: "SERIES_BUSY" };
				}
				this.#lease = lease;
				scope = JSON.stringify([store.storeId, this.#key]);
				entry = lease.checkpoint;
				swap = (expected, next) => lease.compareAndSwap(expected, next);
			} else {
				entry = await store.get(this.#key);
				if (
					entry === null &&
					store.durable &&
					(await store.confirmNew?.(this.#key)) !== true
				) {
					throw new InvalidCheckpointError(
						"Missing durable checkpoint without a confirmed new series",
					);
				}
				swap = (expected, next) =>
					store.compareAndSwap(
						this.#key,
						expected?.revision ?? null,
						next,
						expected?.value,
					);
			}
		} catch (error) {
			if (error instanceof InvalidCheckpointError)
				return this.#rejectCheckpoint(error);
			runtime.report(
				new IngestionError(
					"STORE_FAILED",
					`Could not load the checkpoint for ${this.#key}. Retry the reading.`,
					{ cause: error },
				),
			);
			return { status: "retry", reason: "STORE_FAILED" };
		}
		const settings = this.#config.checkpointSettings;
		const checkpoint: Checkpoint | undefined =
			entry === null
				? {
						version: 2,
						settings,
						epoch: randomUUID(),
						seq: 0,
						carry: 0,
						pending: [],
					}
				: entry && decodeCheckpoint(scope, entry, this.#config.below);
		if (!checkpoint || checkpoint.settings !== settings) {
			await this.#releaseLease();
			runtime.report(
				new IngestionError(
					"STORE_FAILED",
					checkpoint
						? `The saved settings for ${this.#key} differ from this client. Restore the original settings to resume billing.`
						: `Invalid checkpoint for ${this.#key}. Restore a valid checkpoint before recording usage.`,
				),
			);
			return { status: "rejected", reason: "INVALID_CHECKPOINT" };
		}
		this.#needsRecovery = false;
		if (this.#lease) this.#scheduleRenewal(this.#lease);
		this.#writer = new CheckpointWriter(scope, entry, swap);
		this.#checkpoint = checkpoint;
		this.#last = checkpoint.last;
		this.#unbilled = checkpoint.carry;
		this.#unreserved = checkpoint.pending.length;
		this.#stageRecovery(checkpoint);
		return checkpoint;
	}

	#stageRecovery(checkpoint: Checkpoint) {
		if (!this.#unreserved) return;
		const count = this.#context.runtime.reserveRecovery(this.#unreserved);
		const first = checkpoint.pending.length - this.#unreserved;
		for (const pending of checkpoint.pending.slice(first, first + count))
			this.#unsaved.push(pending);
		this.#unreserved -= count;
	}

	#accepted(): ReadingResult {
		return this.#context.runtime.store.durable === true
			? { status: "persisted" }
			: { status: "buffered", reason: "MEMORY" };
	}

	async #emit(checkpoint: Checkpoint): Promise<ReadingResult> {
		this.#lastEmitAt = Date.now();
		this.#stageRecovery(checkpoint);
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
			return this.#accepted();
		}
		const result = await this.#save(checkpoint);
		if (this.#saved)
			for (const pending of this.#unsaved.splice(0)) this.#dispatch(pending);
		return result;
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
			.sendReserved(event, this.#ownership.signal, (outcome) => {
				if (outcome === "mismatch") {
					this.#stop(
						new InvalidCheckpointError(
							"Billing already recorded a different event for this key",
						),
					);
				} else this.#settled.add(pending.key);
			})
			.then((outcome) => (outcome === "unsent" ? undefined : this.#forget()))
			.finally(() => this.#inFlight.delete(done));
		this.#inFlight.add(done);
	}

	#forget(): Promise<void> {
		if (!this.#settled.size) return Promise.resolve();
		this.#forgetting ??= this.#run(async (checkpoint) => {
			this.#forgetting = undefined;
			return this.#settled.size ? this.#save(checkpoint) : this.#accepted();
		}).then(() => undefined);
		return this.#forgetting;
	}

	#reportConflict() {
		this.#context.runtime.report(
			new IngestionError(
				"CHECKPOINT_CONFLICT",
				`Another writer changed the checkpoint for ${this.#key}. Stop this writer and replay unsaved readings on the active writer.`,
			),
		);
	}

	#stop(reason?: InvalidCheckpointError) {
		this.#ownership.abort(reason);
		clearTimeout(this.#renewal);
		this.#context.runtime.cancelEvents(this.#reserved + this.#unsaved.length);
		this.#reserved = 0;
		this.#unreserved = 0;
		this.#unsaved.length = 0;
		this.#checkpoint = undefined;
		this.#writer = undefined;
	}

	#rejectCheckpoint(error: InvalidCheckpointError): ReadingResult {
		this.#context.runtime.report(
			new IngestionError(
				"STORE_FAILED",
				`Invalid checkpoint for ${this.#key}. Restore a valid checkpoint before recording usage.`,
				{ cause: error },
			),
		);
		return { status: "rejected", reason: "INVALID_CHECKPOINT" };
	}

	async #save(checkpoint: Checkpoint): Promise<ReadingResult> {
		if (this.#settled.size) {
			checkpoint.pending = checkpoint.pending.filter(
				({ key }) => !this.#settled.has(key),
			);
			this.#settled.clear();
		}
		try {
			if (!this.#writer) throw new Error("Checkpoint has not been loaded");
			this.#saved = await this.#writer.save(checkpoint);
			if (this.#ownership.signal.aborted) {
				this.#saved = false;
				return { status: "rejected", reason: "INVALID_CHECKPOINT" };
			}
		} catch (error) {
			this.#saved = false;
			if (error instanceof InvalidCheckpointError) {
				this.#stop(error);
				return this.#rejectCheckpoint(error);
			}
			this.#context.runtime.report(
				new IngestionError(
					"STORE_FAILED",
					`Could not save the checkpoint for ${this.#key}. Keep the source readings until the checkpoint is saved.`,
					{ cause: error },
				),
			);
			return { status: "buffered", reason: "STORE_FAILED" };
		}
		if (!this.#saved) {
			this.#stop();
			this.#reportConflict();
			return { status: "conflict" };
		}
		return this.#accepted();
	}
}
