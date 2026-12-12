import { randomUUID } from "node:crypto";

import { IngestionError } from "../errors";
import { MAX_EMISSION_UNITS, meterEvent, splitValue } from "../series";
import type { IngestionStrategy, JsonValue, StrategyContext } from "../types";
import { idempotencyKey } from "./delta";

export type StopTimer = () => number;
export type StartTimer = () => StopTimer;

export const sendSplit = (
	context: StrategyContext,
	strategy: string,
	property: string,
	total: number,
	extra: Record<string, JsonValue> = {},
) => {
	const key = randomUUID();
	const at = Date.now();
	const parts = splitValue(total);
	if (!context.runtime.reserveEvents(parts.length)) return;
	for (const [index, part] of parts.entries()) {
		void context.runtime.sendReserved(
			meterEvent(
				context,
				strategy,
				{ ...extra, [property]: part },
				index === 0 ? key : idempotencyKey([key, String(index)]),
				at,
			),
		);
	}
};

/** Measures elapsed time with the clock you pass; `delta_time` is in that clock's unit, rounded to a whole number. Each timer bills once: a second `stop()` returns the same delta and sends nothing. */
export class DeltaTimeStrategy implements IngestionStrategy<StartTimer> {
	readonly name = "delta_time";
	readonly #now: () => number;

	constructor(now: () => number) {
		this.#now = now;
	}

	client(context: StrategyContext): StartTimer {
		return () => {
			const started = this.#now();
			let measured: number | undefined;
			return () => {
				if (measured !== undefined) return measured;
				const delta = this.#now() - started;
				measured = delta;
				const whole = Math.max(0, Math.round(delta));
				if (!(whole <= MAX_EMISSION_UNITS)) {
					context.runtime.report(
						new IngestionError(
							"INVALID_READING",
							`Timer for ${context.eventName} on device ${context.device} measured ${delta}, which is not a finite number of at most ${MAX_EMISSION_UNITS} units. Nothing was billed.`,
						),
					);
					return delta;
				}
				sendSplit(context, this.name, "delta_time", whole);
				return delta;
			};
		};
	}
}
