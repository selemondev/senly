import { createHash, randomUUID } from "node:crypto";

import {
	assertReading,
	MAX_EMISSION_UNITS,
	meterEvent,
	ROUNDING_SLACK,
	reportTooLarge,
	splitValue,
	timeOf,
} from "../series";
import type {
	IngestionStrategy,
	ReadingClient,
	StrategyContext,
} from "../types";

const MAX_KEY_LENGTH = 255;

export interface DeltaStrategyOptions {
	/** Meter event property that carries the usage, matching the meter's `aggregation_property`. */
	property: string;
	/** Multiplier from the reading's unit to the billed whole unit. Defaults to 1. */
	scale?: number;
}

export const idempotencyKey = (parts: readonly string[]) => {
	const key = parts.join(":");
	return key.length > MAX_KEY_LENGTH
		? createHash("sha256").update(key).digest("hex")
		: key;
};

/** Bills each reading as the usage since the last one, such as a Wi-Fi session's bytes sent at logout. */
export class DeltaStrategy implements IngestionStrategy<ReadingClient> {
	readonly name = "delta";
	readonly #options: DeltaStrategyOptions;
	readonly #carry = new Map<string, number>();

	constructor(options: DeltaStrategyOptions) {
		this.#options = options;
	}

	client(context: StrategyContext): ReadingClient {
		const { property, scale = 1 } = this.#options;
		const carryKey = JSON.stringify([
			context.eventName,
			context.externalCustomerId,
			context.device,
		]);
		return {
			record: async (value, options) => {
				const at = timeOf(options);
				if (!assertReading(context, value, at)) return;
				const id = options?.id;
				let whole: number;
				if (id === undefined) {
					const amount = value * scale + (this.#carry.get(carryKey) ?? 0);
					if (!(amount <= MAX_EMISSION_UNITS)) {
						reportTooLarge(context, value, at);
						return;
					}
					whole = Math.floor(amount + ROUNDING_SLACK);
					this.#carry.set(carryKey, amount - whole);
				} else {
					if (!(value * scale <= MAX_EMISSION_UNITS)) {
						reportTooLarge(context, value, at);
						return;
					}
					whole = Math.floor(value * scale + ROUNDING_SLACK);
				}
				const key =
					id === undefined
						? randomUUID()
						: idempotencyKey([context.device, id]);
				for (const [index, part] of splitValue(whole).entries()) {
					void context.runtime.send(
						meterEvent(
							context,
							this.name,
							{ [property]: part },
							index === 0 ? key : idempotencyKey([key, String(index)]),
							at,
						),
					);
				}
			},
		};
	}
}
