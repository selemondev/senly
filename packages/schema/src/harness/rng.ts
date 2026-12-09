// Every harness choice is a pure function of a 32-bit seed, so failures replay from the seed alone; never use `Math.random`.

/** Mulberry32: small, fast, and passes gjrand at these sizes. */
export class Rng {
	private state: number;
	readonly seed: number;

	constructor(seed: number) {
		this.seed = seed >>> 0;
		this.state = this.seed;
	}

	/** A generator on seed + offset; offset 0 replays this one. */
	fork(offset = 0): Rng {
		return new Rng((this.seed + offset * 0x9e3779b9) >>> 0);
	}

	/** Uniform in [0, 1). */
	next(): number {
		this.state = (this.state + 0x6d2b79f5) >>> 0;
		let t = this.state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}

	/** Uniform integer in [min, max]. */
	int(min: number, max: number): number {
		if (max < min) return min;
		return min + Math.floor(this.next() * (max - min + 1));
	}

	bool(probabilityTrue = 0.5): boolean {
		return this.next() < probabilityTrue;
	}

	pick<T>(items: readonly T[]): T {
		if (items.length === 0) {
			throw new Error("Rng.pick called with an empty list");
		}
		// SAFETY: `items` is non-empty and `int(0, items.length - 1)` is strictly in bounds.
		return items[this.int(0, items.length - 1)] as T;
	}

	/** `count` picks without replacement (capped at `items.length`). */
	sample<T>(items: readonly T[], count: number): T[] {
		const pool = [...items];
		const taken: T[] = [];
		const wanted = Math.min(count, pool.length);
		for (let index = 0; index < wanted; index += 1) {
			const position = this.int(0, pool.length - 1);
			taken.push(...pool.splice(position, 1));
		}
		return taken;
	}

	shuffle<T>(items: readonly T[]): T[] {
		const out = [...items];
		for (let index = out.length - 1; index > 0; index -= 1) {
			const swap = this.int(0, index);
			// SAFETY: loop bounds guarantee `0 <= swap <= index < out.length`.
			const a = out[index] as T;
			// SAFETY: `swap` is in `[0, index]`, so `out[swap]` is strictly in bounds.
			out[index] = out[swap] as T;
			out[swap] = a;
		}
		return out;
	}

	/** Weighted choice. Weights need not sum to 1. */
	weighted<T>(entries: readonly (readonly [T, number])[]): T {
		const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
		let cursor = this.next() * total;
		for (const [value, weight] of entries) {
			cursor -= weight;
			if (cursor <= 0) return value;
		}
		const fallback = entries[entries.length - 1];
		if (!fallback) {
			throw new Error("Rng.weighted called with an empty list");
		}
		return fallback[0];
	}
}

/** A fixed default base so local and CI runs explore the same space; override with `SENLY_SCHEMA_SEED`. */
export const baseSeed = (): number => {
	const fromEnv = process.env.SENLY_SCHEMA_SEED;
	if (fromEnv && /^\d+$/.test(fromEnv)) return Number(fromEnv) >>> 0;
	return 0x5e_71_00_01;
};

/** `count` deterministic seeds derived from `baseSeed()`. */
export const seeds = (count: number, base = baseSeed()): number[] =>
	Array.from(
		{ length: count },
		(_, index) => (base + index * 0x01000193) >>> 0,
	);
