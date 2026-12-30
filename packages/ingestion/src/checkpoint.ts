import { createHash, randomUUID } from "node:crypto";

import { parseJson } from "./json";
import type { JsonValue, SeriesLease, StoredCheckpoint } from "./types";

export const MAX_EVENT_VALUE = 2_147_483_647;
export const ROUNDING_SLACK = 1e-6;
export type Sample = { value: number; at: number };
export type Pending = Sample & { key: string };
export type Checkpoint = {
	version: 2;
	settings: string;
	epoch: string;
	seq: number;
	last?: Sample;
	carry: number;
	pending: Pending[];
};

export const isString = (value: JsonValue | undefined): value is string =>
	Object.prototype.toString.call(value) === "[object String]";
export const isUUID = (value: JsonValue | undefined): value is string =>
	isString(value) &&
	/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(
		value,
	);
const isObject = (
	value: JsonValue | undefined,
): value is Record<string, JsonValue> =>
	value instanceof Object && !Array.isArray(value);
const isNumber = (value: JsonValue | undefined): value is number =>
	Number.isFinite(value);

export const validTime = (at: number) =>
	Number.isFinite(at) &&
	at >= -8_640_000_000_000_000 &&
	at <= Date.now() + 300_000;

const digest = (scope: string, revision: string, value: string) =>
	createHash("sha256")
		.update(JSON.stringify([scope, revision, value]))
		.digest("hex");

export function encodeCheckpoint(
	scope: string,
	revision: string,
	value: string,
): StoredCheckpoint {
	return {
		revision,
		value: JSON.stringify({
			checksum: digest(scope, revision, value),
			payload: value,
		}),
	};
}

export function decodePayload(
	scope: string,
	entry: StoredCheckpoint,
): JsonValue | undefined {
	if (!isUUID(entry.revision) || !isString(entry.value)) return;
	const envelope = parseJson(entry.value);
	if (
		!isObject(envelope) ||
		!isString(envelope.payload) ||
		envelope.checksum !== digest(scope, entry.revision, envelope.payload)
	)
		return;
	return parseJson(envelope.payload);
}

export function decodeCheckpoint(
	scope: string,
	entry: StoredCheckpoint,
	below = Infinity,
): Checkpoint | undefined {
	const parsed = decodePayload(scope, entry);
	if (!isObject(parsed)) return;
	const { version, settings, epoch, seq, carry, last, pending } = parsed;
	if (
		version !== 2 ||
		!isString(settings) ||
		!isUUID(epoch) ||
		!isNumber(seq) ||
		!Number.isSafeInteger(seq) ||
		seq < 0 ||
		!isNumber(carry) ||
		carry < -2 * ROUNDING_SLACK ||
		carry >= 1 ||
		(seq === 0 && carry < 0) ||
		!isObject(last) ||
		!isNumber(last.value) ||
		last.value < 0 ||
		last.value >= below ||
		!isNumber(last.at) ||
		!validTime(last.at) ||
		!Array.isArray(pending)
	)
		return;
	const events: Pending[] = [];
	let previous = 0;
	for (const item of pending) {
		if (!isObject(item)) return;
		const { key, value, at } = item;
		if (
			!isString(key) ||
			!isNumber(value) ||
			!Number.isInteger(value) ||
			value < 1 ||
			value > MAX_EVENT_VALUE ||
			!isNumber(at) ||
			!validTime(at) ||
			at > last.at
		)
			return;
		const index = Number(key.slice(epoch.length + 1));
		if (
			!Number.isSafeInteger(index) ||
			index <= previous ||
			index > seq ||
			key !== `${epoch}:${index}`
		)
			return;
		previous = index;
		events.push({ key, value, at });
	}
	return {
		version,
		settings,
		epoch,
		seq,
		carry,
		last: { value: last.value, at: last.at },
		pending: events,
	};
}

export class CheckpointWriter {
	readonly #swap: SeriesLease["compareAndSwap"];
	readonly #scope: string;
	#expected: StoredCheckpoint | null;
	#uncertain: StoredCheckpoint | undefined;

	constructor(
		scope: string,
		expected: StoredCheckpoint | null,
		swap: SeriesLease["compareAndSwap"],
	) {
		this.#scope = scope;
		this.#expected = expected;
		this.#swap = swap;
	}

	async save(checkpoint: Checkpoint): Promise<boolean> {
		const payload = JSON.stringify(checkpoint);
		const previous = this.#uncertain;
		if (previous) {
			if (!(await this.#commit(previous))) return false;
			if (
				previous.value ===
				encodeCheckpoint(this.#scope, previous.revision, payload).value
			)
				return true;
		}
		return this.#commit(encodeCheckpoint(this.#scope, randomUUID(), payload));
	}

	async #commit(next: StoredCheckpoint) {
		this.#uncertain = next;
		const saved = await this.#swap(this.#expected, next);
		if (saved !== true && saved !== false)
			throw new TypeError("compareAndSwap must return a boolean");
		this.#uncertain = undefined;
		if (saved) this.#expected = next;
		return saved;
	}
}
