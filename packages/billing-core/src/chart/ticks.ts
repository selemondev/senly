// Port of recharts' getNiceTickValues ("adaptive" mode, the YAxis default) so
// Vue and Svelte label the value axis exactly like the React chart. Recharts
// does the arithmetic with decimal.js; trimming to 12 significant digits after
// each step removes the binary-float noise (1.1 / 0.1 = 11.000000000000002)
// that would otherwise push a ceil() one step too far.
const clean = (value: number) => Number(value.toPrecision(12));

function digitCount(value: number) {
	return value === 0 ? 1 : Math.floor(Math.log10(Math.abs(value))) + 1;
}

function adaptiveStep(roughStep: number, correction: number) {
	if (roughStep <= 0) return 0;
	const digits = digitCount(roughStep);
	const magnitude = 10 ** digits;
	const ratioScale = digits !== 1 ? 0.05 : 0.1;
	const ratio = clean(clean(roughStep / magnitude) / ratioScale);
	return clean(clean((Math.ceil(ratio) + correction) * ratioScale) * magnitude);
}

function singleValueTicks(value: number, tickCount: number) {
	let step = 1;
	let middle = value;
	if (!Number.isInteger(value)) {
		const abs = Math.abs(value);
		if (abs < 1) {
			step = 10 ** (digitCount(value) - 1);
			middle = clean(Math.floor(clean(value / step)) * step);
		} else if (abs > 1) {
			middle = Math.floor(value);
		}
	} else if (value === 0) {
		middle = Math.floor((tickCount - 1) / 2);
	}
	const middleIndex = Math.floor((tickCount - 1) / 2);
	return Array.from({ length: tickCount }, (_, i) =>
		clean(middle + (i - middleIndex) * step),
	);
}

interface NiceStep {
	step: number;
	tickMin: number;
	tickMax: number;
}

function calculateStep(
	min: number,
	max: number,
	tickCount: number,
	correction: number,
): NiceStep {
	const step = adaptiveStep(clean((max - min) / (tickCount - 1)), correction);
	if (step === 0) return { step: 0, tickMin: 0, tickMax: 0 };
	let middle = 0;
	if (min > 0 || max < 0) {
		middle = clean((min + max) / 2);
		middle = clean(middle - (middle % step));
	}
	let below = Math.ceil(clean((middle - min) / step));
	let up = Math.ceil(clean((max - middle) / step));
	const count = below + up + 1;
	if (count > tickCount)
		return calculateStep(min, max, tickCount, correction + 1);
	if (count < tickCount) {
		if (max > 0) up += tickCount - count;
		else below += tickCount - count;
	}
	return {
		step,
		tickMin: clean(middle - below * step),
		tickMax: clean(middle + up * step),
	};
}

/** Rounded ticks covering `[min, max]`; the outer ticks may extend past the data. */
export function niceTicks(min: number, max: number, tickCount = 5): number[] {
	const count = Math.max(tickCount, 2);
	const low = Math.min(min, max);
	const high = Math.max(min, max);
	if (!Number.isFinite(low) || !Number.isFinite(high)) return [];
	if (low === high) return singleValueTicks(low, count);
	const { step, tickMin, tickMax } = calculateStep(low, high, count, 0);
	if (step === 0) return [tickMin];
	const ticks: number[] = [];
	for (let i = 0; ; i++) {
		const value = clean(tickMin + i * step);
		if (value >= clean(tickMax + 0.1 * step)) break;
		ticks.push(value);
	}
	return ticks;
}

export interface TickCandidate {
	coordinate: number;
}

export interface VisibleTick<T extends TickCandidate> {
	tick: T;
	/** Where the label is drawn; differs from `coordinate` when the last label is pulled inside. */
	labelCoordinate: number;
}

/**
 * Recharts' default `preserveEnd` interval: walk from the last tick, keep it
 * (pulled inside `[start, end]` if it overflows), then keep each earlier tick
 * whose label fits with `minTickGap` to the one kept after it.
 */
export function preserveEndTicks<T extends TickCandidate>(
	ticks: readonly T[],
	options: {
		start: number;
		end: number;
		minTickGap: number;
		size: (tick: T, index: number) => number;
	},
): VisibleTick<T>[] {
	const first = ticks[0];
	const second = ticks[1];
	const sign = first && second && second.coordinate < first.coordinate ? -1 : 1;
	const start = sign === 1 ? options.start : options.end;
	let end = sign === 1 ? options.end : options.start;
	const kept: VisibleTick<T>[] = [];
	for (let i = ticks.length - 1; i >= 0; i--) {
		const tick = ticks[i];
		if (!tick) continue;
		const size = options.size(tick, i);
		let position = tick.coordinate;
		if (i === ticks.length - 1) {
			const overflow = sign * (position + (sign * size) / 2 - end);
			if (overflow > 0) position -= overflow * sign;
		}
		const inBounds =
			sign * position >= sign * start &&
			sign * position <= sign * end &&
			sign * (position - (sign * size) / 2 - start) >= 0 &&
			sign * (position + (sign * size) / 2 - end) <= 0;
		if (inBounds) {
			end = position - sign * (size / 2 + options.minTickGap);
			kept.push({ tick, labelCoordinate: position });
		}
	}
	return kept.reverse();
}
