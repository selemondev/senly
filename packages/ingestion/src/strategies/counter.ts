import { IngestionError } from "../errors";
import { AccumulatingSeries } from "../series";
import type {
	IngestionStrategy,
	ReadingClient,
	StrategyContext,
} from "../types";

export interface CounterStrategyOptions {
	/** Meter event property that carries the usage, matching the meter's `aggregation_property`. */
	property: string;
	/** Multiplier from the register's unit to the billed whole unit, such as 1000 for kWh billed in Wh. Defaults to 1. */
	scale?: number;
	/** Milliseconds a device's usage is gathered into one event. Defaults to 60000. */
	interval?: number;
	/** Register size for counters that roll over to 0, such as 2 ** 32 for 32-bit byte counters. A drop of at most half the register is a rollover. A reading at or above this value is invalid. */
	wrap?: number;
	/** What a lower reading means: `skip` drops it, `reset` bills it as usage since the counter restarted at 0. Defaults to `skip`. */
	onDecrease?: "skip" | "reset";
}

/** Bills the growth of a cumulative register, such as an energy meter's kWh total or a router's byte counter. */
export class CounterStrategy implements IngestionStrategy<ReadingClient> {
	readonly name = "counter";
	readonly #options: {
		property: string;
		scale: number;
		interval: number;
		wrap: number | undefined;
		onDecrease: "skip" | "reset";
	};

	/** Throws a `RangeError` if `scale` is not a finite number above 0, `interval` is not a finite number of 0 or more, or `wrap` is set and is not a finite number above 0. */
	constructor(options: CounterStrategyOptions) {
		const {
			property,
			scale = 1,
			interval = 60_000,
			wrap,
			onDecrease = "skip",
		} = options;
		if (!(Number.isFinite(scale) && scale > 0)) {
			throw new RangeError(
				`CounterStrategy scale must be a finite number above 0. The value is ${scale}.`,
			);
		}
		if (!(Number.isFinite(interval) && interval >= 0)) {
			throw new RangeError(
				`CounterStrategy interval must be a finite number of 0 or more. The value is ${interval}.`,
			);
		}
		if (wrap !== undefined && !(Number.isFinite(wrap) && wrap > 0)) {
			throw new RangeError(
				`CounterStrategy wrap must be a finite number above 0. The value is ${wrap}.`,
			);
		}
		this.#options = { property, scale, interval, wrap, onDecrease };
	}

	client(context: StrategyContext): ReadingClient {
		const { property, scale, interval, wrap, onDecrease } = this.#options;
		return AccumulatingSeries.open(context, {
			settings: JSON.stringify({ property, scale, interval, wrap, onDecrease }),
			checkpointSettings: JSON.stringify({ property, scale, wrap, onDecrease }),
			strategy: this.name,
			property,
			interval,
			below: wrap,
			accumulate: (previous, current) => {
				if (!previous) return 0;
				const growth = current.value - previous.value;
				if (growth >= 0) return growth * scale;
				if (current.at > previous.at) {
					if (wrap !== undefined && wrap + growth <= wrap / 2)
						return (wrap + growth) * scale;
					if (onDecrease === "reset") return current.value * scale;
				}
				context.runtime.report(
					new IngestionError(
						"COUNTER_DECREASED",
						`Counter for ${context.eventName} on device ${context.device} went from ${previous.value} to ${current.value}; the reading was skipped`,
					),
				);
				return null;
			},
		});
	}
}
