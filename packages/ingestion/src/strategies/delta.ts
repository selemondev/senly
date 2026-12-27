import { createHash, randomUUID } from "node:crypto";

import { ROUNDING_SLACK } from "../checkpoint";
import {
	assertReading,
	MAX_EMISSION_UNITS,
	meterEvent,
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

const readingKeys = (device: string, id?: string) => {
	if (id !== undefined) {
		const resemblesSplit =
			/^[a-f0-9]{64}$/.test(device) && /^[1-9]\d*$/.test(id);
		if (device.includes(":") || id.includes(":") || resemblesSplit) {
			const digest = createHash("sha256")
				.update(JSON.stringify([device, id]))
				.digest("hex");
			return (index: number) => `delta_${digest}_${index}`;
		}
	}
	const key = id === undefined ? randomUUID() : idempotencyKey([device, id]);
	return (index: number) =>
		index === 0 ? key : idempotencyKey([key, String(index)]);
};

/** Bills each reading as the usage since the last one, such as a Wi-Fi session's bytes sent at logout. */
export class DeltaStrategy implements IngestionStrategy<ReadingClient> {
	readonly name = "delta";
	readonly #options: { property: string; scale: number };
	readonly #carry = new Map<string, number>();

	/** Throws a `RangeError` if `scale` is not a finite number above 0. */
	constructor(options: DeltaStrategyOptions) {
		const { property, scale = 1 } = options;
		if (!(Number.isFinite(scale) && scale > 0)) {
			throw new RangeError(
				`DeltaStrategy scale must be a finite number above 0. The value is ${scale}.`,
			);
		}
		this.#options = { property, scale };
	}

	client(context: StrategyContext): ReadingClient {
		const { property, scale } = this.#options;
		const carryKey = JSON.stringify([
			context.eventName,
			context.externalCustomerId,
			context.device,
		]);
		return {
			record: async (value, options) => {
				if (context.runtime.isClosing?.())
					return { status: "rejected", reason: "CLOSED" };
				const at = timeOf(options);
				if (!assertReading(context, value, at))
					return { status: "rejected", reason: "INVALID_READING" };
				const id = options?.id;
				const amount =
					value * scale +
					(id === undefined ? (this.#carry.get(carryKey) ?? 0) : 0);
				if (!(amount <= MAX_EMISSION_UNITS)) {
					reportTooLarge(context, value, at);
					return { status: "rejected", reason: "INVALID_READING" };
				}
				const whole = Math.max(0, Math.floor(amount + ROUNDING_SLACK));
				const parts = splitValue(whole);
				if (!context.runtime.reserveEvents(parts.length))
					return { status: "retry", reason: "QUEUE_FULL" };
				if (id === undefined) this.#carry.set(carryKey, amount - whole);
				const timestamp = id === undefined ? Math.min(at, Date.now()) : at;
				const keyFor = readingKeys(context.device, id);
				for (const [index, part] of parts.entries()) {
					void context.runtime.sendReserved(
						meterEvent(
							context,
							this.name,
							{ [property]: part },
							keyFor(index),
							timestamp,
						),
					);
				}
				return { status: "buffered", reason: "MEMORY" };
			},
		};
	}
}
