import type { RefundTransferClock } from "@/core/types/context";

export const REFUND_TRANSFER_NOT_FOUND_AFTER_MS = 24 * 60 * 60 * 1000;
export const TEST_CLOCK_REFUND_TRANSFER_RECHECK_MS = 60 * 60 * 1000;

export const pausedRefundTransferClock = (
	clock: RefundTransferClock | null,
	currentTime: Date,
): RefundTransferClock => {
	if (
		clock === null ||
		clock.not_found_since === null ||
		clock.checked_at === null
	) {
		return { not_found_since: null, checked_at: currentTime };
	}
	const outageMs = Math.max(
		0,
		currentTime.getTime() - clock.checked_at.getTime(),
	);
	return {
		not_found_since: new Date(clock.not_found_since.getTime() + outageMs),
		checked_at: currentTime,
	};
};

export const testClockRefundTransferCheckAt = (
	clock: RefundTransferClock,
	createdAt: Date,
): Date => {
	if (clock.checked_at === null) return createdAt;
	if (clock.not_found_since !== null) {
		return new Date(
			clock.not_found_since.getTime() + REFUND_TRANSFER_NOT_FOUND_AFTER_MS,
		);
	}
	return new Date(
		clock.checked_at.getTime() + TEST_CLOCK_REFUND_TRANSFER_RECHECK_MS,
	);
};
