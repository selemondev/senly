import { IngestionError } from "./errors";
import type { MeterEvent, MeterEventSink, SendOutcome } from "./types";

export const METER_EVENT_BATCH_LIMIT = 100;
const MAX_BACKOFF_MS = 60_000;

type Entry = {
	event: MeterEvent;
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

export class Outbox {
	readonly #sink: MeterEventSink;
	readonly #report: (error: IngestionError) => void;
	#queue: Entry[] = [];
	#draining: Promise<void> | undefined;
	#attempt = 0;
	#retryAt = 0;

	constructor(sink: MeterEventSink, report: (error: IngestionError) => void) {
		this.#sink = sink;
		this.#report = report;
	}

	get size() {
		return this.#queue.length;
	}

	send(event: MeterEvent): Promise<SendOutcome> {
		const { promise, resolve } = Promise.withResolvers<SendOutcome>();
		this.#queue.push({ event, settle: resolve, isolated: false });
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
			if (mode === "due" && Date.now() < this.#retryAt) return;
			const batch = this.#nextBatch();
			const events = batch.map((entry) => entry.event);
			try {
				await this.#sink.meterEvents.batch({ events });
			} catch (error) {
				// SAFETY: only integer statusCode or status values are trusted; isRetryable checks them.
				const failure = error instanceof Object ? (error as SendFailure) : {};
				if (isRetryable(failure)) {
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
				batch[0]?.settle("rejected");
				this.#report(
					new IngestionError("EVENT_REJECTED", "Senly refused a meter event", {
						events,
						cause: error,
					}),
				);
				continue;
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
			if (entry.isolated || batch.length === METER_EVENT_BATCH_LIMIT) break;
			batch.push(entry);
		}
		return batch;
	}
}
