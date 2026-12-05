import { randomUUID } from "node:crypto";

import { meterEvent, splitValue } from "../series";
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
	for (const [index, part] of splitValue(total).entries()) {
		void context.runtime.send(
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

/** Measures elapsed time with the clock you pass; `delta_time` is in that clock's unit, rounded to a whole number. */
export class DeltaTimeStrategy implements IngestionStrategy<StartTimer> {
	readonly name = "delta_time";
	readonly #now: () => number;

	constructor(now: () => number) {
		this.#now = now;
	}

	client(context: StrategyContext): StartTimer {
		return () => {
			const started = this.#now();
			return () => {
				const delta = this.#now() - started;
				sendSplit(
					context,
					this.name,
					"delta_time",
					Math.max(0, Math.round(delta)),
				);
				return delta;
			};
		};
	}
}
