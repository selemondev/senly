import { randomInt as cryptoRandomInt } from "node:crypto";

import type {
	PaymentAttemptMatchKeyRecord,
	PaymentAttemptRecord,
} from "@/core/types/context";

export const remainingStepAmount = (
	attempt: Pick<
		PaymentAttemptRecord,
		"asset_amount" | "asset_offset" | "asset_amount_received"
	>,
	step: bigint,
	received = attempt.asset_amount_received,
): bigint =>
	attempt.asset_amount - attempt.asset_offset - (received / step) * step;

export const isValidReservationOffset = (
	offset: bigint,
	step: bigint,
): boolean => offset >= 1n && offset < step && offset % 10n !== 0n;

export const validReservationOffsetCount = (step: bigint): number => {
	if (step <= 1n) return 0;
	const upper = step - 1n;
	return Number(upper - upper / 10n);
};

export const isReservationGroupCrowded = (
	reservedCount: number,
	step: bigint,
): boolean => {
	const capacity = validReservationOffsetCount(step);
	return capacity > 0 && reservedCount * 2 > capacity;
};

export interface GroupOffsetSummary {
	readonly reservedOffsets: ReadonlySet<bigint>;
	readonly lastReleasedAtByOffset: ReadonlyMap<bigint, number>;
}

export const summarizeGroupOffsets = (
	rows: readonly Pick<
		PaymentAttemptMatchKeyRecord,
		"offset" | "reserved" | "released_at"
	>[],
): GroupOffsetSummary => {
	const reservedOffsets = new Set<bigint>();
	const lastReleasedAtByOffset = new Map<bigint, number>();
	for (const row of rows) {
		if (row.offset === null) continue;
		if (row.reserved) {
			reservedOffsets.add(row.offset);
			continue;
		}
		const releasedMs = row.released_at ? row.released_at.getTime() : 0;
		const previous = lastReleasedAtByOffset.get(row.offset);
		if (previous === undefined || releasedMs > previous) {
			lastReleasedAtByOffset.set(row.offset, releasedMs);
		}
	}
	return { reservedOffsets, lastReleasedAtByOffset };
};

export interface AllocateReservationOffsetInput {
	readonly step: bigint;
	readonly reservedOffsets: ReadonlySet<bigint>;
	readonly lastReleasedAtByOffset?: ReadonlyMap<bigint, number>;
	readonly randomInt?: (maxExclusive: number) => number;
}

export const allocateReservationOffset = (
	input: AllocateReservationOffsetInput,
): bigint | null => {
	const { step, reservedOffsets, lastReleasedAtByOffset } = input;
	if (step <= 1n) return null;
	const pick = input.randomInt ?? ((max: number) => cryptoRandomInt(0, max));
	if (step <= BigInt(Number.MAX_SAFE_INTEGER)) {
		const limit = Number(step);
		const reservedNums = new Set<number>();
		for (const offset of reservedOffsets) {
			if (offset >= 1n && offset < step) reservedNums.add(Number(offset));
		}
		const releasedNums =
			lastReleasedAtByOffset && lastReleasedAtByOffset.size > 0
				? new Map<number, number>()
				: null;
		if (releasedNums && lastReleasedAtByOffset) {
			for (const [offset, releasedAt] of lastReleasedAtByOffset) {
				if (offset >= 1n && offset < step) {
					releasedNums.set(Number(offset), releasedAt);
				}
			}
		}
		const candidates: number[] = [];
		if (releasedNums === null) {
			for (let candidate = 1; candidate < limit; candidate += 1) {
				if (candidate % 10 === 0 || reservedNums.has(candidate)) continue;
				candidates.push(candidate);
			}
		} else {
			let oldestReleasedMs = Number.POSITIVE_INFINITY;
			for (let candidate = 1; candidate < limit; candidate += 1) {
				if (candidate % 10 === 0 || reservedNums.has(candidate)) continue;
				const releasedMs =
					releasedNums.get(candidate) ?? Number.NEGATIVE_INFINITY;
				if (releasedMs < oldestReleasedMs) {
					oldestReleasedMs = releasedMs;
					candidates.length = 0;
					candidates.push(candidate);
				} else if (releasedMs === oldestReleasedMs) {
					candidates.push(candidate);
				}
			}
		}
		if (candidates.length === 0) return null;
		const index =
			candidates.length === 1
				? 0
				: Math.max(0, Math.min(candidates.length - 1, pick(candidates.length)));
		const chosen = candidates[index];
		return chosen === undefined ? null : BigInt(chosen);
	}
	let oldestReleasedMs = Number.POSITIVE_INFINITY;
	let candidates: bigint[] = [];
	for (let candidate = 1n; candidate < step; candidate += 1n) {
		if (candidate % 10n === 0n || reservedOffsets.has(candidate)) continue;
		const releasedMs =
			lastReleasedAtByOffset?.get(candidate) ?? Number.NEGATIVE_INFINITY;
		if (releasedMs < oldestReleasedMs) {
			oldestReleasedMs = releasedMs;
			candidates = [candidate];
		} else if (releasedMs === oldestReleasedMs) {
			candidates.push(candidate);
		}
	}
	if (candidates.length === 0) return null;
	const index =
		candidates.length === 1
			? 0
			: Math.max(0, Math.min(candidates.length - 1, pick(candidates.length)));
	return candidates[index] ?? null;
};
