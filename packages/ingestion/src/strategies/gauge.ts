import { AccumulatingSeries } from "../series";
import type {
	IngestionStrategy,
	ReadingClient,
	StrategyContext,
} from "../types";

const PER_MS = { second: 1000, minute: 60_000, hour: 3_600_000 } as const;

export interface GaugeStrategyOptions {
	/** Meter event property that carries the usage, matching the meter's `aggregation_property`. */
	property: string;
	/** Time unit of the rate: watts read `per: "hour"` bill watt-hours. Defaults to `hour`. */
	per?: keyof typeof PER_MS;
	/** Multiplier from the integrated unit to the billed whole unit. Defaults to 1. */
	scale?: number;
	/** Milliseconds a device's usage is gathered into one event. Defaults to 60000. */
	interval?: number;
	/** Longest gap in milliseconds between two readings that still counts as usage. Defaults to 300000. */
	maxGap?: number;
}

/** Bills the time integral of a rate, such as an inverter's live watts or a link's bits per second. */
export class GaugeStrategy implements IngestionStrategy<ReadingClient> {
	readonly name = "gauge";
	readonly #options: {
		property: string;
		per: keyof typeof PER_MS;
		scale: number;
		interval: number;
		maxGap: number;
	};

	/** Throws a `RangeError` if `scale` or `maxGap` is not a finite number above 0, `interval` is not a finite number of 0 or more, or `per` is not "second", "minute", or "hour". */
	constructor(options: GaugeStrategyOptions) {
		const {
			property,
			scale = 1,
			interval = 60_000,
			maxGap = 300_000,
			per = "hour",
		} = options;
		if (!(Number.isFinite(scale) && scale > 0)) {
			throw new RangeError(
				`GaugeStrategy scale must be a finite number above 0. The value is ${scale}.`,
			);
		}
		if (!(Number.isFinite(interval) && interval >= 0)) {
			throw new RangeError(
				`GaugeStrategy interval must be a finite number of 0 or more. The value is ${interval}.`,
			);
		}
		if (!(Number.isFinite(maxGap) && maxGap > 0)) {
			throw new RangeError(
				`GaugeStrategy maxGap must be a finite number above 0. The value is ${maxGap}.`,
			);
		}
		if (!Object.hasOwn(PER_MS, per)) {
			throw new RangeError(
				`GaugeStrategy per must be "second", "minute", or "hour". The value is ${String(per)}.`,
			);
		}
		this.#options = { property, per, scale, interval, maxGap };
	}

	client(context: StrategyContext): ReadingClient {
		const { property, per, scale, interval, maxGap } = this.#options;
		const perMs = PER_MS[per];
		return AccumulatingSeries.open(context, {
			settings: JSON.stringify({ property, per, scale, interval, maxGap }),
			checkpointSettings: JSON.stringify({ property, per, scale, maxGap }),
			strategy: this.name,
			property,
			interval,
			accumulate: (previous, current) => {
				if (!previous) return 0;
				const elapsed = current.at - previous.at;
				if (elapsed <= 0 || elapsed > maxGap) return 0;
				return (
					(((previous.value + current.value) / 2) * elapsed * scale) / perMs
				);
			},
		});
	}
}
