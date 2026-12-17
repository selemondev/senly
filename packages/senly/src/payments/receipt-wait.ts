const RECEIPT_WAIT_WINDOW_SECONDS = 48 * 60 * 60;

export interface ReceiptWait {
	startCheck: boolean;
	expired: boolean;
}

export const receiptWait = (input: {
	paidAt: number;
	keptReceipt: boolean;
	checkStartedAt: number | null;
	now: number;
}): ReceiptWait => {
	const startCheck = input.keptReceipt && input.checkStartedAt === null;
	const waitFrom = startCheck
		? input.now
		: Math.max(input.paidAt, input.checkStartedAt ?? 0);
	return {
		startCheck,
		expired: input.now >= waitFrom + RECEIPT_WAIT_WINDOW_SECONDS,
	};
};
