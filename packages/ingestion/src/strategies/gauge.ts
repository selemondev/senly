import { AccumulatingSeries, seriesKey } from "../series";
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
	readonly #options: GaugeStrategyOptions;

	constructor(options: GaugeStrategyOptions) {
		this.#options = options;
	}

	client(context: StrategyContext): ReadingClient {
		const {
			property,
			per = "hour",
			scale = 1,
			interval = 60_000,
			maxGap = 300_000,
		} = this.#options;
		const perMs = PER_MS[per];
		return context.runtime.series(
			seriesKey(this.name, context),
			() =>
				new AccumulatingSeries(context, {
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
				}),
		);
	}
}
