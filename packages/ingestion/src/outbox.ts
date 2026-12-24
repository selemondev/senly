import { IngestionError } from "./errors";
import type { MeterEvent, MeterEventSink, SendOutcome } from "./types";

export const METER_EVENT_BATCH_LIMIT = 100;
const MAX_BACKOFF_MS = 60_000;

type Entry = {
	event: MeterEvent;
	signal?: AbortSignal;
	settle: (outcome: SendOutcome) => void;
	isolated: boolean;
};

type SendFailure = { statusCode?: number; status?: number };

const RETRYABLE_STATUSES = new Set([408, 425, 429]);

const isRetryable = (failure: SendFailure) => {
	const status = failure.statusCode ?? failure.status;
	return (
		status === undefined ||
		!Number.isInteger(status) ||
		RETRYABLE_STATUSES.has(status) ||
		status >= 500
	);
};

export const queueLimit = (value = 10_000) => {
	if (!Number.isSafeInteger(value) || value < 1)
		throw new RangeError("maxPending must be a positive safe integer");
	return value;
};

export interface QueueStats {
	limit: number;
	pendingEvents: number;
	pendingReadings: number;
	saturated: boolean;
	retryAttempt: number;
	rejected: number;
	dropped: number;
}

export class Outbox {
	readonly #limit: number;
	#pending = 0;
	#readings = 0;
	#rejected = 0;
	#dropped = 0;
	readonly #sink: MeterEventSink;
	readonly #report: (error: IngestionError) => void;
	#queue: Entry[] = [];
	#sending = 0;
	#draining: Promise<void> | undefined;
	#attempt = 0;
	#retryAt = 0;

	constructor(
		sink: MeterEventSink,
		report: (error: IngestionError) => void,
		limit?: number,
	) {
		this.#limit = queueLimit(limit);
		this.#sink = sink;
		this.#report = report;
	}

	stats(): QueueStats {
		return {
			limit: this.#limit,
			pendingEvents: this.#pending,
			pendingReadings: this.#readings,
			saturated: this.#pending >= this.#limit || this.#readings >= this.#limit,
			retryAttempt: this.#attempt,
			rejected: this.#rejected,
			dropped: this.#dropped,
		};
	}

	#refuse(count: number) {
		this.#rejected += count;
		this.#report(
			new IngestionError(
				"QUEUE_FULL",
				count > this.#limit
					? `This operation needs ${count} slots. Increase maxPending to at least ${count} and retry.`
					: "Ingestion capacity exhausted. Pause producers and retry the refused input.",
			),
		);
		return false;
	}

	reserveReading() {
		if (this.#readings >= this.#limit) return this.#refuse(1);
		this.#readings++;
		return true;
	}

	releaseReading() {
		this.#readings--;
	}

	reserveEvents(count: number) {
		if (count > this.#limit - this.#pending) return this.#refuse(count);
		this.#pending += count;
		return true;
	}

	reserveRecovery(count: number) {
		const reserved = Math.min(count, this.#limit - this.#pending);
		this.#pending += reserved;
		return reserved;
	}

	send(event: MeterEvent): Promise<SendOutcome> {
		return this.reserveEvents(1)
			? this.sendReserved(event)
			: Promise.resolve("rejected");
	}

	cancelEvents(reserved: number) {
		this.#pending -= reserved;
		this.#queue = this.#queue.filter((entry, index) => {
			if (index < this.#sending || !entry.signal?.aborted) return true;
			entry.settle("unsent");
			return false;
		});
		if (!this.#queue.length) {
			this.#attempt = 0;
			this.#retryAt = 0;
		}
	}

	sendReserved(
		event: MeterEvent,
		signal?: AbortSignal,
		onSettled?: (outcome: SendOutcome) => void,
	): Promise<SendOutcome> {
		const { promise, resolve } = Promise.withResolvers<SendOutcome>();
		this.#queue.push({
			event,
			signal,
			settle: (outcome) => {
				if (outcome !== "unsent") onSettled?.(outcome);
				this.#pending--;
				if (outcome !== "recorded") this.#dropped++;
				resolve(outcome);
			},
			isolated: false,
		});
		if (this.#queue.length >= METER_EVENT_BATCH_LIMIT && !this.#draining) {
			void this.flush("due");
		}
		return promise;
	}

	async flush(mode: "due" | "now" | "final"): Promise<void> {
		while (this.#draining) await this.#draining;
		this.#draining = this.#drain(mode).finally(() => {
			this.#draining = undefined;
		});
		return this.#draining;
	}

	async #drain(mode: "due" | "now" | "final") {
		const final = mode === "final";
		while (this.#queue.length > 0) {
			if (this.#queue[0]?.signal?.aborted) {
				this.#queue.shift()?.settle("unsent");
				continue;
			}
			if (mode === "due" && Date.now() < this.#retryAt) return;
			const batch = this.#nextBatch();
			const events = batch.map((entry) => entry.event);
			this.#sending = batch.length;
			try {
				await this.#sink.meterEvents.batch({ events });
			} catch (error) {
				// SAFETY: only integer statusCode or status values are trusted; isRetryable checks them.
				const failure = error instanceof Object ? (error as SendFailure) : {};
				if (isRetryable(failure)) {
					this.#sending = 0;
					if (batch.some((entry) => entry.signal?.aborted)) {
						this.cancelEvents(0);
						if (batch.every((entry) => entry.signal?.aborted)) continue;
					}
					this.#attempt += 1;
					this.#retryAt =
						Date.now() +
						Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (this.#attempt - 1));
					const unsent = final ? this.#queue.splice(0) : [];
					this.#report(
						new IngestionError(
							"SEND_FAILED",
							final
								? `Senly did not record ${unsent.length} meter events before close`
								: `Senly did not record ${events.length} meter events; retrying`,
							{
								events: final ? unsent.map((entry) => entry.event) : events,
								cause: error,
							},
						),
					);
					for (const entry of unsent) entry.settle("unsent");
					return;
				}
				if (batch.length > 1) {
					for (const entry of batch) entry.isolated = true;
					continue;
				}
				this.#queue.shift();
				this.#attempt = 0;
				this.#retryAt = 0;
				const entry = batch[0];
				const mismatch =
					entry?.signal && (failure.statusCode ?? failure.status) === 422;
				entry?.settle(mismatch ? "mismatch" : "rejected");
				this.#report(
					new IngestionError("EVENT_REJECTED", "Senly refused a meter event", {
						events,
						cause: error,
					}),
				);
				continue;
			} finally {
				this.#sending = 0;
			}
			this.#queue.splice(0, batch.length);
			this.#attempt = 0;
			this.#retryAt = 0;
			for (const entry of batch) entry.settle("recorded");
		}
	}

	#nextBatch(): Entry[] {
		const [head] = this.#queue;
		if (!head || head.isolated) return head ? [head] : [];
		const batch: Entry[] = [];
		for (const entry of this.#queue) {
			if (
				entry.isolated ||
				entry.signal?.aborted ||
				batch.length === METER_EVENT_BATCH_LIMIT
			)
				break;
			batch.push(entry);
		}
		return batch;
	}
}
